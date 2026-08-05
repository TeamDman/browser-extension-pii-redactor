# PII Redactor

A Manifest V3 browser extension that redacts user-configured text snippets on selected sites.

## Defaults

- Site behavior: allowlist mode, so redaction only runs on listed sites.
- Default site: `chatgpt.com`.
- Default replacement example: `first.last@example.com`.
- No private needle values are stored in the source. Add your own rules from the popup after loading the extension.

## Rule Format

Enter one rule per line in the popup:

```text
needle text => replacement text
```

For example:

```text
private-value => first.last@example.com
```

Lines without `=>` redact the needle to an empty string.

## Load In Chrome Or Edge

1. Open `chrome://extensions` or `edge://extensions`.
2. Enable developer mode.
3. Choose **Load unpacked**.
4. Select this repository folder.

Use **Refresh** in the popup after changing rules or when the current page needs a fresh pass.

The popup warns when a site in the Sites list is not covered by the extension's `content_scripts.matches` entries in `manifest.json`. Add the domain there, reload the extension, and reload affected tabs.

## Targeted Redaction

Reload this repository as the unpacked extension after changing `manifest.json`.

To reduce flashing and improve performance, target the relevant ChatGPT area:

- Right-click the area and choose **PII Redactor: target this area**.
- If the context-menu item is unavailable, open the extension popup, choose **Zap next click**, then click the area.
- The popup's zaplist match threshold controls when the extension uses targeted redaction instead of falling back to the whole page.

## License

This project is licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE).
