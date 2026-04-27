# CPI Support Buddy

A Chrome extension for SAP Cloud Integration (CPI) support engineers. Provides quick access to tenant diagnostics, message logs, LJS traces, Kibana, operational resources, and CAM profiles — all from the browser toolbar.

---

## Features

### Assistant Tab

**Tenant detection** — Select any open CPI or Integration Suite tab from a dropdown. The extension automatically detects tenant type (CPI / iSuite), environment (CF / NEO), and datacenter.

**Get All Deployed iFlows** — Fetches every deployed Integration Flow from the selected tenant, streaming results live into a results page. Shows iFlow name, ID, package, endpoints, and log level. Supports pause/resume and cancel. Exports to TSV or CSV.

**Get Message Logs** — Enter a Message GUID to fetch the full MPL (Message Processing Log): status, sender/receiver, correlation ID, start/stop time, worker node, and raw trace text. Automatically follows up with a targeted LJS trace for the exact message time window. On completion, the background tab navigates to the message monitor page.

**Get LJS Trace** — Fetch local Java system trace logs for a user-specified time window. The time input defaults to local time; toggle **UTC** to enter times in UTC (the hint shows your local offset). Downloads and decompresses `.gz` log files directly from the tenant, filters by timestamp and worker node, and streams matching lines to the results page. Files exceeding the inline display threshold are shown as direct download links.

For **NEO tenants** with multiple rotated log files, the fetcher uses each file's `LastModified` timestamp to narrow the download to only the files whose content overlaps the requested time window — avoiding unnecessary downloads of older rotated files.

The results page shows a status notice with the time window in both UTC and local time, and a file progress bar when multiple files are being processed. On completion, monitoring shortcut buttons appear in the toolbar:
- **CF tenants**: **Kibana CF** and **Cloud Logging** (if available), pre-filtered to the tenant and the exact trace time window.
- **NEO tenants**: **Kibana NEO**, pre-filtered to the tenant and the exact trace time window.

All buttons handle SSO and auth flows automatically (same as the main Kibana / Cloud Logging buttons).

**Kibana** — Opens Kibana pre-filtered to the tenant's subdomain with 401 and outbound HTTP request filters applied. Supports both CF (Application Logging Service) and NEO (logsearch) environments, with automated SSO login flow.

**Cloud Logging** — Opens SAP Cloud Logging pre-filtered to the tenant. Available for CF tenants where Inspect data returns a Cloud Logging URL. Handles Microsoft 2FA (user-only) and the "Select your tenant" confirmation modal automatically.

**Expert GET** — Fire an arbitrary authenticated GET request against the selected CPI tenant and view the raw response (Expert Mode only).

**Necessary CAM Profiles** — Collapsible section listing the CAM profiles required for CPI support access, including EU-specific profiles.

### Links Tab

Curated, collapsible sections of KBAs, wiki pages, and tools relevant to CPI support. Sections include operation, certificate, connectivity, provisioning, resource shortage, Metabase queries, and test tenants.

In **Expert Mode**, sections and entries are fully customisable: add, remove, reorder (drag and drop), and backup/restore as JSON.

### Tools Tab

A collection of external tools and utilities grouped by category, each opening in a new tab.

**Log Analysis**
- **Logstash (JSON) Viewer** — built-in viewer for Elasticsearch/Logstash JSON exports. Upload a file, browse paginated rows, filter per column, show/hide and reorder columns.

**TLS / Network**
- **SSL Labs** — test server TLS configuration and certificate chain
- **OpenSSL command: Copy** — copies `openssl s_client -connect <hostname>:<port> -showcerts` to clipboard
- **Subnet Mask** — subnet calculator
- **IP Location** — IP geolocation lookup
- **SAP Cert Signing - SAP Global Root CA** — request SAP-signed certificates from the internal CA

**HTTP**
- **Request Catcher** — capture and inspect incoming HTTP requests
- **HTTP Bin** — mock HTTP response codes for testing

**Converters**
- **JWT Decoder (SAP)** — decode JWT tokens (SAP internal tool)
- **JWT Decoder (Public)** — decode JWT tokens (jwt.io)
- **Base64 Codec** — encode/decode Base64
- **Epoch Time** — convert Unix timestamps

---

## Installation

This extension is not published to the Chrome Web Store. Load it manually as an unpacked extension.

1. Clone or download this repository.
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the repository folder.
5. The CPI Support Buddy icon appears in the Chrome toolbar.

> If the icon is not visible, click the puzzle piece icon and pin it.

---

## Usage

### Getting Started

1. Open your SAP CPI or Integration Suite tenant in a Chrome tab and log in.
2. Click the CPI Support Buddy toolbar icon to open the sidebar.
3. In the **Assistant** tab, select your tenant tab from the dropdown.
4. The detected tenant URL is shown below the dropdown. Action buttons appear automatically.

### Get All Deployed iFlows

1. Click **Get All Deployed iFlows**.
2. A results tab opens and rows stream in as each iFlow is fetched.
3. Use the **Filter** box to search across iFlow name, ID, package, or endpoint.
4. Use **Pause** / **Cancel** to control the fetch.
5. Use **Copy TSV** or **Export CSV** to export the results.

### Get Message Logs

1. Enter a **Message GUID** in the Message Logs field.
2. Click **Get Message Logs**.
3. The results page shows three sections: **Overall Status** (summary, sender/receiver, timestamps), **Message Processing Log** (raw MPL trace), and **LJS Trace** (log lines for the exact message time window, ±10 s).
4. Once the LJS trace completes, shortcut buttons appear in the LJS Trace section header:
   - **CF tenants**: **Kibana CF** and **Cloud Logging** (if available), pre-filtered to the tenant and the message time window.
   - **NEO tenants**: **Kibana NEO**, pre-filtered to the tenant and the message time window.
5. On completion, the background CPI tab navigates to the message monitor page for quick inspection.

### Get LJS Trace

1. Set the **date**, **time**, and **window** (duration in minutes) for the trace. Times are in local timezone by default; check **UTC** to enter UTC times instead.
2. Click **Get LJS Trace**.
3. The results page shows a status notice with the time window in both UTC and local time, a file progress indicator (when multiple files are being fetched), and matching log lines streamed in as each file is processed.
4. On completion, **Kibana CF** / **Cloud Logging** (CF) or **Kibana NEO** (NEO) buttons appear in the toolbar, pre-filtered to the exact time window.

### Kibana

Click **Kibana CF** or **Kibana NEO** (shown based on the tenant's environment). The extension handles SSO automatically and opens Kibana pre-filtered for the tenant.

### Cloud Logging

Click **Cloud Logging** (CF tenants only, requires Inspect data). The extension handles Microsoft 2FA (user action required) and the tenant selection modal automatically, then navigates to the pre-filtered view.

---

## Permissions

| Permission | Reason |
|---|---|
| `tabs` | Detect open CPI/iSuite tabs; open results and Kibana tabs |
| `windows` | Manage the sidebar popup window lifecycle |
| `storage` | Persist links, section order, and fetch state |
| `scripting` | Inject fetch calls into the CPI tab (required for same-origin API access) |
| `https://*.hana.ondemand.com/*` | Access SAP BTP tenants (CPI, iSuite, NEO, CF) |
| `https://*.platform.sapcloud.cn/*` | Access SAP China region tenants |
| `https://*.cloud.sap/*` | Access SAP Cloud Logging tenants (AP/newer regions) |
| `https://*.cls.sapcloud.cn/*` | Access SAP Cloud Logging tenants (China region) |
| `https://rcc.mo.sap.corp/*` | Fetch component release calendar data |
| `https://github.wdf.sap.corp/*` | Check for extension updates |
| `https://inspect.ci.only.sap/*` | Fetch tenant inspection data |

The extension only injects scripts into tabs you explicitly select. No data is sent to any external service. Session cookies are used solely for same-origin API requests to the selected CPI tenant.

---

## Supported Environments

| Environment | Example hostname |
|---|---|
| CPI CF | `*.hci.us10.hana.ondemand.com` |
| CPI NEO | `*-tmn.hci.int.sap.eu2.hana.ondemand.com` |
| Integration Suite CF | `*.integrationsuite-*.cfapps.*.hana.ondemand.com` |
| China (CN40) | `*.cn40.apps.platform.sapcloud.cn` |
| China (CN1 NEO) | `*.cn1.platform.sapcloud.cn` |

---

## Expert Mode

Toggle **Expert Mode** in the top-right of the sidebar to unlock:

- Add, remove, and rename sections in the Links tab
- Add and remove individual link entries
- Drag and drop sections to reorder
- Debug panel showing parsed tenant properties (type, env, DC, subdomain) and current extension version
- **Check for Update** — manually checks for a newer version via a lightweight public CF service. Shows "New version available: X.X.X" inline if an update exists, or "Up to date" if already current.
- Expert GET request tool — fire an arbitrary authenticated GET request against the CPI tenant and view the raw response

Customisations are persisted in `chrome.storage.local`. Use the **Backup / Restore** controls to export and import your configuration as JSON.

The extension also performs an automatic silent version check on each popup open (at most once per 24 hours). If a newer version is found, an update banner appears at the top of the sidebar with a link to the GitHub repository.

---

## Architecture Notes

CPI APIs require same-origin session credentials. The extension cannot call them directly from the extension context. Instead, it injects self-contained async functions into the open CPI tab via `chrome.scripting.executeScript`. Those functions run in the CPI page's origin, make the fetch with `credentials: 'include'`, and return plain serialisable results back to the extension.

**Session handling:** If no CPI tab is open, the extension opens a background tab that rides the SAP SSO redirect chain automatically. The tab is reused across all fetch steps for the same operation and navigated to the relevant monitoring page on completion. If a pre-existing tab's session has expired mid-operation, the extension opens a lightweight cure tab to renew the session and retries.

**Streaming results:** iFlow details, LJS trace lines, and MPL data are streamed incrementally to the results page via `chrome.tabs.sendMessage` as each fetch completes, so results appear immediately without waiting for the full dataset.

---

## Files

| File | Purpose |
|---|---|
| `manifest.json` | MV3 extension manifest |
| `background.js` | Service worker — window/tab lifecycle, cancel on close |
| `sidebar.html` | Popup UI |
| `popup.css` | Styles |
| `popup.js` | Initialisation and event wiring |
| `assistant-ui.js` | Assistant tab — tenant detection, button logic, Kibana/Cloud Logging auth |
| `iflows.js` | iFlows list and detail fetcher (injected into CPI tab) |
| `msglog.js` | Message Processing Log fetcher |
| `ljs.js` | LJS trace fetcher, SSO self-cure helpers, `_ensureCpiTab` |
| `links-ui.js` | Links tab — render, drag-drop, expert mode |
| `tools-ui.js` | Tools tab — button wiring |
| `converter-ui.js` | Shared UI utilities (`flashBtn`, `openURL`, `makeLinkRow`) |
| `storage.js` | Storage key constants and helpers |
| `results.html` | Live streaming results page |
| `results.js` | Results page — message handler, table, filter, export, ZIP, LJS monitoring buttons |
| `logviewer.html` | Logstash JSON Viewer page |
| `logviewer.js` | Logstash JSON Viewer logic |
| `logviewer.css` | Logstash JSON Viewer styles |
| `linksData.json` | Built-in links dataset |
| `pako.min.js` | gzip decompression (for LJS `.gz` log files) |

---

## Contact

tom.xing@sap.com
