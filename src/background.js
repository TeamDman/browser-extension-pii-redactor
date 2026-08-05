(function () {
  "use strict";

  const ZAP_CONTEXT_MENU_ID = "pii-redactor-zap-element";

  function createContextMenu() {
    chrome.contextMenus.create({
      id: ZAP_CONTEXT_MENU_ID,
      title: "PII Redactor: target this area",
      contexts: ["all"],
      documentUrlPatterns: [
        "https://chatgpt.com/*",
        "https://*.chatgpt.com/*",
        "https://portal.azure.com/*",
        "https://*.portal.azure.com/*",
        "https://dev.azure.com/*",
        "https://*.dev.azure.com/*"
      ]
    }, () => {
      chrome.runtime.lastError;
    });
  }

  function installContextMenu() {
    chrome.contextMenus.remove(ZAP_CONTEXT_MENU_ID, () => {
      chrome.runtime.lastError;
      createContextMenu();
    });
  }

  installContextMenu();
  chrome.runtime.onInstalled.addListener(installContextMenu);

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== ZAP_CONTEXT_MENU_ID || !tab?.id) {
      return;
    }

    chrome.tabs.sendMessage(tab.id, { type: "PII_REDACTOR_ZAP_LAST_CONTEXT_TARGET" });
  });
})();
