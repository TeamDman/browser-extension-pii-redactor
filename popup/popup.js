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

const elements = {
  form: document.querySelector("#config-form"),
  mode: document.querySelector("#list-mode"),
  sites: document.querySelector("#sites"),
  rules: document.querySelector("#rules"),
  zapThreshold: document.querySelector("#zap-threshold"),
  refresh: document.querySelector("#refresh"),
  zapNextClick: document.querySelector("#zap-next-click"),
  clearZaplist: document.querySelector("#clear-zaplist"),
  status: document.querySelector("#status"),
  sitesWarning: document.querySelector("#sites-warning")
};

const manifestMatchPatterns = getManifestMatchPatterns();

hydrate();

elements.sites.addEventListener("input", updateSitesWarning);

elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveConfig(await readMergedFormConfig());
  setStatus("Saved.");
});

elements.refresh.addEventListener("click", async () => {
  await saveConfig(await readMergedFormConfig());
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id) {
    setStatus("No active tab found.");
    return;
  }

  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: "PII_REDACTOR_REFRESH" });
    if (result?.active) {
      setStatus(`Refreshed. ${result.redactions} item${result.redactions === 1 ? "" : "s"} redacted.`);
      return;
    }

    setStatus("Refreshed. Redactor is inactive on this site.");
  } catch (_error) {
    setStatus("Refresh unavailable on this page. Try reloading the tab.");
  }
});

elements.zapNextClick.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id) {
    setStatus("No active tab found.");
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "PII_REDACTOR_ARM_ZAP_NEXT_CLICK" });
    window.close();
  } catch (_error) {
    setStatus("Zap unavailable on this page. Try reloading the tab.");
  }
});

elements.clearZaplist.addEventListener("click", async () => {
  const config = await loadConfig();
  await saveConfig({ ...config, zapSelectors: [] });
  setStatus("Cleared targeted areas.");
});

async function hydrate() {
  const config = await loadConfig();
  elements.mode.value = config.listMode;
  elements.sites.value = (Array.isArray(config.sites) ? config.sites : []).join("\n");
  elements.rules.value = stringifyRules(config.rules);
  elements.zapThreshold.value = String(clampZapMatchThreshold(config.zapMatchThreshold));
  updateSitesWarning();
  setStatus("Ready.");
}

function getManifestMatchPatterns() {
  const manifest = chrome.runtime.getManifest();

  return (manifest.content_scripts || []).flatMap((contentScript) => (
    Array.isArray(contentScript.matches) ? contentScript.matches : []
  ));
}

function updateSitesWarning() {
  const unsupportedSites = parseLines(elements.sites.value)
    .filter((site) => !isSiteCoveredByManifest(site));

  if (unsupportedSites.length === 0) {
    elements.sitesWarning.hidden = true;
    elements.sitesWarning.textContent = "";
    return;
  }

  elements.sitesWarning.textContent = [
    `Not covered by manifest.json content-script matches: ${unsupportedSites.join(", ")}.`,
    "Edit manifest.json, reload the extension, and reload the affected tabs."
  ].join(" ");
  elements.sitesWarning.hidden = false;
}

function isSiteCoveredByManifest(site) {
  const normalizedSite = normalizeSiteHost(site);

  if (!normalizedSite) {
    return true;
  }

  return manifestMatchPatterns.some((pattern) => matchPatternCoversHost(pattern, normalizedSite));
}

function normalizeSiteHost(site) {
  return String(site || "")
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

function matchPatternCoversHost(pattern, site) {
  if (pattern === "<all_urls>") {
    return true;
  }

  const match = String(pattern).match(/^[a-z][a-z0-9+.-]*:\/\/(\*\.)?([^/*]+)(?:\/|$)/i);
  if (!match) {
    return false;
  }

  const patternHost = match[2].toLowerCase();
  const includesSubdomains = Boolean(match[1]);

  return site === patternHost || (includesSubdomains && site.endsWith(`.${patternHost}`));
}

function loadConfig() {
  return new Promise((resolve) => {
    chrome.storage.sync.get({ piiRedactorConfig: DEFAULT_CONFIG }, ({ piiRedactorConfig }) => {
      resolve({ ...DEFAULT_CONFIG, ...piiRedactorConfig });
    });
  });
}

function saveConfig(config) {
  return chrome.storage.sync.set({ piiRedactorConfig: config });
}

function readFormConfig() {
  return {
    listMode: elements.mode.value,
    sites: parseLines(elements.sites.value),
    rules: parseRules(elements.rules.value),
    zapMatchThreshold: clampZapMatchThreshold(elements.zapThreshold.value)
  };
}

async function readMergedFormConfig() {
  const existingConfig = await loadConfig();

  return {
    ...existingConfig,
    ...readFormConfig(),
    zapSelectors: Array.isArray(existingConfig.zapSelectors) ? existingConfig.zapSelectors : []
  };
}

function parseLines(value) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseRules(value) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separatorIndex = line.indexOf("=>");
      if (separatorIndex === -1) {
        return { needle: line, replacement: "", enabled: true };
      }

      return {
        needle: line.slice(0, separatorIndex).trim(),
        replacement: line.slice(separatorIndex + 2).trim(),
        enabled: true
      };
    })
    .filter((rule) => rule.needle.length > 0);
}

function stringifyRules(rules) {
  if (!Array.isArray(rules)) {
    return "";
  }

  return rules.map((rule) => `${rule.needle || ""} => ${rule.replacement || ""}`).join("\n");
}

function clampZapMatchThreshold(value) {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue)) {
    return DEFAULT_CONFIG.zapMatchThreshold;
  }

  return Math.max(1, Math.min(50, Math.round(numericValue)));
}

function setStatus(message) {
  elements.status.textContent = message;
}
