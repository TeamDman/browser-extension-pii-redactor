const DEFAULT_CONFIG = Object.freeze({
  listMode: "allowlist",
  sites: ["chatgpt.com"],
  zapMatchThreshold: 1,
  zapSelectors: [],
  rules: [
    {
      needle: "",
      replacement: "first.last@example.com",
      enabled: true
    }
  ]
});

const TEXT_ATTRIBUTE_NAMES = ["aria-label", "alt", "placeholder", "title", "value"];
const redactedTextNodes = new WeakMap();
const redactedAttributes = new WeakMap();
const redactedTextNodeRefs = new Set();
const redactedElementRefs = new Set();
let observer;
let refreshTimer;
let activeRules = [];
let activeConfig = DEFAULT_CONFIG;
let lastContextTarget;
let zapNextClickArmed = false;

init();

function init() {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "PII_REDACTOR_REFRESH") {
      if (message?.type === "PII_REDACTOR_ZAP_LAST_CONTEXT_TARGET") {
        addZapSelectorFromLastContextTarget().then((result) => sendResponse(result));
        return true;
      }

      if (message?.type === "PII_REDACTOR_ARM_ZAP_NEXT_CLICK") {
        armZapNextClick();
        sendResponse({ ok: true });
        return false;
      }

      return false;
    }

    refresh().then((result) => sendResponse(result));
    return true;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync" || !changes.piiRedactorConfig) {
      return;
    }

    scheduleRefresh();
  });

  document.addEventListener("contextmenu", (event) => {
    lastContextTarget = event.target;
  }, true);

  document.addEventListener("click", (event) => {
    if (!zapNextClickArmed) {
      return;
    }

    zapNextClickArmed = false;
    lastContextTarget = event.target;
    event.preventDefault();
    event.stopImmediatePropagation();
    addZapSelectorFromLastContextTarget();
  }, true);

  refresh();
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 100);
}

async function refresh() {
  disconnectObserver();
  restoreOriginals();

  const config = await loadConfig();
  const normalizedRules = normalizeRules(config.rules);
  const shouldRun = isHostEnabled(location.hostname, config);
  activeConfig = config;
  activeRules = normalizedRules;

  if (!shouldRun || normalizedRules.length === 0) {
    return { ok: true, active: false, redactions: 0 };
  }

  const redactions = redactActiveRoots(normalizedRules, config);
  connectObserver(normalizedRules);

  return { ok: true, active: true, redactions };
}

function loadConfig() {
  return new Promise((resolve) => {
    chrome.storage.sync.get({ piiRedactorConfig: DEFAULT_CONFIG }, ({ piiRedactorConfig }) => {
      resolve({
        ...DEFAULT_CONFIG,
        ...piiRedactorConfig,
        zapSelectors: Array.isArray(piiRedactorConfig?.zapSelectors) ? piiRedactorConfig.zapSelectors : [],
        zapMatchThreshold: clampZapMatchThreshold(piiRedactorConfig?.zapMatchThreshold)
      });
    });
  });
}

function saveConfig(config) {
  return chrome.storage.sync.set({ piiRedactorConfig: config });
}

function clampZapMatchThreshold(value) {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue)) {
    return DEFAULT_CONFIG.zapMatchThreshold;
  }

  return Math.max(1, Math.min(50, Math.round(numericValue)));
}

function normalizeRules(rules) {
  if (!Array.isArray(rules)) {
    return [];
  }

  return rules
    .filter((rule) => rule?.enabled !== false && typeof rule?.needle === "string" && rule.needle.length > 0)
    .map((rule) => ({
      needle: rule.needle,
      replacement: typeof rule.replacement === "string" ? rule.replacement : ""
    }));
}

function isHostEnabled(hostname, config) {
  const sites = Array.isArray(config.sites) ? config.sites : [];
  const matches = sites.some((site) => hostMatchesSite(hostname, site));
  return config.listMode === "denylist" ? !matches : matches;
}

function hostMatchesSite(hostname, site) {
  const normalizedHost = hostname.toLowerCase();
  const normalizedSite = String(site || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();

  if (!normalizedSite) {
    return false;
  }

  return normalizedHost === normalizedSite || normalizedHost.endsWith(`.${normalizedSite}`);
}

function redactDocument(rules) {
  return redactRoot(document.documentElement, rules);
}

function redactActiveRoots(rules, config) {
  const roots = getActiveRedactionRoots(config);
  return roots.reduce((redactions, root) => redactions + redactRoot(root, rules), 0);
}

function redactRoot(root, rules) {
  let redactions = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue?.trim()) {
        return NodeFilter.FILTER_REJECT;
      }

      const parent = node.parentElement;
      if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"].includes(parent.tagName)) {
        return NodeFilter.FILTER_REJECT;
      }

      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const textNodes = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode);
  }

  for (const node of textNodes) {
    const nextText = applyRules(node.nodeValue, rules);
    if (nextText !== node.nodeValue) {
      redactedTextNodes.set(node, node.nodeValue);
      redactedTextNodeRefs.add(node);
      node.nodeValue = nextText;
      redactions += 1;
    }
  }

  const attributeElements = root.nodeType === Node.ELEMENT_NODE && root.matches("input, textarea, [aria-label], [alt], [placeholder], [title]")
    ? [root, ...root.querySelectorAll("input, textarea, [aria-label], [alt], [placeholder], [title]")]
    : root.querySelectorAll("input, textarea, [aria-label], [alt], [placeholder], [title]");

  for (const element of attributeElements) {
    redactions += redactElementAttributes(element, rules);
  }

  return redactions;
}

function getZapRoots(config) {
  const selectors = Array.isArray(config.zapSelectors) ? config.zapSelectors : [];
  const roots = [];

  for (const selector of selectors) {
    try {
      roots.push(...document.querySelectorAll(selector));
    } catch {
      // Ignore hand-edited or stale selectors.
    }
  }

  return [...new Set(roots)].filter((root) => root.isConnected);
}

function getActiveRedactionRoots(config) {
  const roots = getZapRoots(config);
  const threshold = clampZapMatchThreshold(config.zapMatchThreshold);

  if (roots.length >= threshold) {
    return roots;
  }

  return [document.documentElement];
}

function redactElementAttributes(element, rules) {
  let redactions = 0;
  const originals = redactedAttributes.get(element) || {};

  for (const attributeName of TEXT_ATTRIBUTE_NAMES) {
    const originalValue = getElementTextValue(element, attributeName);
    if (!originalValue) {
      continue;
    }

    const nextValue = applyRules(originalValue, rules);
    if (nextValue === originalValue) {
      continue;
    }

    originals[attributeName] = originalValue;
    setElementTextValue(element, attributeName, nextValue);
    redactions += 1;
  }

  if (Object.keys(originals).length > 0) {
    redactedAttributes.set(element, originals);
    redactedElementRefs.add(element);
  }

  return redactions;
}

function getElementTextValue(element, name) {
  if (name === "value") {
    return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : "";
  }

  return element.getAttribute(name) || "";
}

function setElementTextValue(element, name, value) {
  if (name === "value") {
    element.value = value;
    return;
  }

  element.setAttribute(name, value);
}

function applyRules(value, rules) {
  return rules.reduce((currentValue, rule) => currentValue.split(rule.needle).join(rule.replacement), value);
}

function restoreOriginals() {
  for (const textNode of redactedTextNodeRefs) {
    const original = redactedTextNodes.get(textNode);
    if (original !== undefined) {
      textNode.nodeValue = original;
      redactedTextNodes.delete(textNode);
    }
  }
  redactedTextNodeRefs.clear();

  for (const element of redactedElementRefs) {
    const originals = redactedAttributes.get(element);
    if (!originals) {
      continue;
    }

    for (const [attributeName, originalValue] of Object.entries(originals)) {
      setElementTextValue(element, attributeName, originalValue);
    }
    redactedAttributes.delete(element);
  }
  redactedElementRefs.clear();
}

function connectObserver(rules) {
  observer = new MutationObserver((mutations) => {
    const zapRoots = getZapRoots(activeConfig);
    const usesZapRoots = zapRoots.length >= clampZapMatchThreshold(activeConfig.zapMatchThreshold);

    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (usesZapRoots && !nodeIsInsideZapRoots(node, zapRoots)) {
          continue;
        }

        redactAddedNode(node, rules);
      }
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
}

function nodeIsInsideZapRoots(node, zapRoots) {
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;

  if (!element) {
    return false;
  }

  return zapRoots.some((root) => root === element || root.contains(element));
}

function disconnectObserver() {
  if (observer) {
    observer.disconnect();
    observer = undefined;
  }
}

function redactAddedNode(node, rules) {
  if (node.nodeType === Node.TEXT_NODE) {
    const nextText = applyRules(node.nodeValue || "", rules);
    if (nextText !== node.nodeValue) {
      redactedTextNodes.set(node, node.nodeValue);
      redactedTextNodeRefs.add(node);
      node.nodeValue = nextText;
    }
    return;
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return;
  }

  const element = node;
  redactElementAttributes(element, rules);

  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(textNode) {
      const parent = textNode.parentElement;
      if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA"].includes(parent.tagName)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  while (walker.nextNode()) {
    const textNode = walker.currentNode;
    const nextText = applyRules(textNode.nodeValue || "", rules);
    if (nextText !== textNode.nodeValue) {
      redactedTextNodes.set(textNode, textNode.nodeValue);
      redactedTextNodeRefs.add(textNode);
      textNode.nodeValue = nextText;
    }
  }

  for (const descendant of element.querySelectorAll("input, textarea, [aria-label], [alt], [placeholder], [title]")) {
    redactElementAttributes(descendant, rules);
  }
}

function cssEscape(value) {
  if (globalThis.CSS?.escape) {
    return globalThis.CSS.escape(value);
  }

  return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function selectorForElement(element) {
  const testId = element.getAttribute("data-testid");

  if (testId) {
    return `[data-testid="${cssEscape(testId)}"]`;
  }

  const stableClasses = [...element.classList].filter((className) => (
    className.length > 2 &&
    !/^(h|w|p|m|px|py|pt|pb|pl|pr|mx|my|mt|mb|ml|mr|gap|top|left|right|bottom|z|text|bg|border|rounded|shadow|flex|grid|items|justify)-/.test(className)
  ));

  if (stableClasses.length > 0) {
    return `${element.tagName.toLowerCase()}.${stableClasses.slice(0, 3).map(cssEscape).join(".")}`;
  }

  return element.tagName.toLowerCase();
}

function buildSelector(element) {
  const parts = [];
  let current = element;

  while (
    current &&
    current.nodeType === Node.ELEMENT_NODE &&
    current !== document.documentElement &&
    parts.length < 4
  ) {
    const testId = current.getAttribute("data-testid");
    parts.unshift(selectorForElement(current));

    if (testId) {
      break;
    }

    current = current.parentElement;
  }

  return parts.join(" > ");
}

function chooseZapElement(target) {
  let current = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
  let best = current;

  while (current && current !== document.body && current !== document.documentElement) {
    const textLength = current.textContent?.trim().length ?? 0;

    if (textLength > 20) {
      best = current;
    }

    if (textLength > 400) {
      break;
    }

    current = current.parentElement;
  }

  return best;
}

function armZapNextClick() {
  zapNextClickArmed = true;
  showNotice("PII Redactor: click the area to target.");
}

async function addZapSelectorFromLastContextTarget() {
  if (!lastContextTarget || !lastContextTarget.isConnected) {
    showNotice("PII Redactor: right-click the area to target, then choose the menu item again.");
    return { ok: false };
  }

  const element = chooseZapElement(lastContextTarget);
  const selector = buildSelector(element);
  const config = await loadConfig();
  const zapSelectors = [...new Set([...(config.zapSelectors || []), selector])];
  const nextConfig = { ...config, zapSelectors };

  await saveConfig(nextConfig);
  activeConfig = nextConfig;
  redactRoot(element, activeRules);
  showNotice(`PII Redactor: targeting ${selector}`);

  return { ok: true, selector };
}

function showNotice(message) {
  let notice = document.getElementById("pii-redactor-notice");

  if (!notice) {
    notice = document.createElement("div");
    notice.id = "pii-redactor-notice";
    notice.style.cssText = [
      "position:fixed",
      "right:16px",
      "bottom:16px",
      "z-index:2147483647",
      "max-width:320px",
      "padding:12px 14px",
      "border:1px solid #2563eb",
      "border-radius:8px",
      "box-shadow:0 12px 30px rgba(0,0,0,.18)",
      "background:#eff6ff",
      "color:#111827",
      "font:13px/1.4 system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif"
    ].join(";");
    document.documentElement.append(notice);
  }

  notice.textContent = message;
  notice.hidden = false;

  setTimeout(() => {
    notice.hidden = true;
  }, 6000);
}
