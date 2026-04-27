# CPI Support Buddy — Design & State Reference

_Last updated: 2026-04-21_

---

## Overview

Chrome MV3 extension. Opens a popup sidebar (`sidebar.html`) from the Chrome toolbar.
The "Assistant" tab lets the user fetch all deployed iFlows from an open SAP CPI tenant tab
and view them in a live-streaming results page (`results.html`).

---

## File Map

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest. Permissions: `tabs`, `windows`, `storage`, `scripting`. Host permissions: `*.hana.ondemand.com`, `*.apps.platform.sapcloud.cn` |
| `background.js` | Service worker. Manages single popup window; cleans up results tab on close; cancels in-progress fetch when results tab or popup window is closed |
| `sidebar.html` | Popup UI. Three tabs: Assistant, Links, Tools |
| `popup.css` | Styles for sidebar.html |
| `popup.js` | Tab switching and init |
| `storage.js` | Shared storage helpers |
| `converter-ui.js` | Shared `ConverterUI` util (includes `flashBtn`) |
| `assistant-ui.js` | `AssistantUI` object: tab selector, tenant URL parsing, "Get All Deployed iFlows" button logic |
| `iflows.js` | `iflowsFetchList`, `iflowsFetchDetail` (injected into CPI tab via `executeScript`), and `IFlowsFetcher` orchestrator |
| `results.html` | Results page: toolbar + live table |
| `results.js` | Results page logic: message listener, `appendRow`, `filterRows` |
| `links-ui.js` | Useful Links tab logic |
| `tools-ui.js` | Tools tab logic (Logstash JSON Viewer button) |
| `logviewer.html` | Logstash JSON Viewer page (opens in new tab) |
| `logviewer.js` | Logstash JSON Viewer logic |
| `logviewer.css` | Logstash JSON Viewer styles |

---

## Architecture: Why executeScript?

The extension cannot directly `fetch()` CPI APIs — they require same-origin credentials.
Solution: inject self-contained async functions into the already-open CPI browser tab via
`chrome.scripting.executeScript`. Those functions run in the CPI page's origin context and
return plain serialisable objects. Neither function can close over extension variables.

---

## Data Flow

```
User clicks "Get All Deployed iFlows" (assistant-ui.js)
  │
  ├─ Lock check: chrome.storage.session iFlowsFetchInProgress (epoch deadline)
  ├─ _cancelSignal = { cancelled: false, paused: false }
  ├─ Open/focus results tab (results.html)
  ├─ Ping results.js until ready (max 3s)
  │
  └─ IFlowsFetcher.run(internalUrl, resultsTabId, signal)
       │
       ├─ executeScript → iflowsFetchList(internalUrl)
       │    └─ GET IntegrationComponentsListCommand
       │         Returns { items: [{id, packageName}], totalArtifacts }
       │         items = only type==INTEGRATION_FLOW entries
       │         totalArtifacts = all artifactInformations count (unfiltered)
       │
       ├─ sendMessage → iflows-start { total: items.length, totalArtifacts }
       │
       └─ for each item:
            ├─ check signal.cancelled → throw if true
            ├─ while signal.paused → poll 200ms (check cancelled inside)
            ├─ executeScript → iflowsFetchDetail(internalUrl, artifactId)
            │    └─ GET IntegrationComponentDetailCommand?artifactId=...
            │         Returns { name, id (symName), logLevel, endpoints }
            ├─ attach row.packageName from list data
            └─ sendMessage → iflow-row { data: row }

  On completion: sendMessage → done
  On error:      sendMessage → error { message }
  On cancel:     throws { cancelled: true } → caught quietly in assistant-ui.js
```

---

## Cancel / Pause / Resume

- `_cancelSignal` is a plain object `{ cancelled, paused }` shared by reference between
  the message listener and the fetch loop.
- **Pause**: results page sends `iflows-pause` → `assistant-ui.js` sets `signal.paused = true`
  → fetch loop enters `while (paused)` polling at 200ms intervals.
- **Resume**: results page sends `iflows-resume` → `signal.paused = false` → loop exits.
- **Cancel** (from results page Cancel button): results page sends `iflows-cancel` →
  `signal.cancelled = true` → loop throws. Results tab stays open.
- **Cancel** (results tab closed): `background.js tabs.onRemoved` sends `iflows-cancel` to
  sidebar → same signal path. Results tab is already gone.
- **Cancel** (popup window closed): `background.js windows.onRemoved` clears lock and closes
  results tab directly.
- `finally` block in `assistant-ui.js` always resets signal, lock, and button state.

---

## Re-click Protection

Lock stored as epoch deadline: `iFlowsFetchInProgress = Date.now() + 120_000`.
On click, if `deadline > Date.now()`, flash button red and return (no text change).
Auto-expires after 2 minutes in case of crash/hang.

---

## Results Page (`results.html` / `results.js`)

### Toolbar (left → right)
- **Pause** button (amber → green when paused) — hidden until fetch starts
- **Cancel** button (red) — hidden until fetch starts
- **Filter input** — live text filter, always visible
- **Count label** — `x / y iFlow(s), z artifacts`
- **Tenant label** — hostname, right-aligned

### Table columns (order)
`#` | iFlow Name | Endpoints | iFlow ID | Package Name | Log Level

### Count label format
`rowCount / totalCount iFlow(s), totalArtifacts artifacts`
- `rowCount`: rows received so far
- `totalCount`: `items.length` (INTEGRATION_FLOW only)
- `totalArtifacts`: all `artifactInformations` nodes (unfiltered)

### Live filter
`filterRows()` — on every `input` event and after every `appendRow()`.
Matches case-insensitively against text of cells 1–5 (all except the `#` column).
Non-matching rows: `display = 'none'`.

### State reset on `iflows-start`
Clears: `rowCount`, `totalCount`, `totalArtifacts`, `isPaused`, `tbody.innerHTML`,
`searchInput.value`, button states.

---

## LJS Trace & Message Log Gates

### LJS file size gate (`ljs.js` — `SIZE_THRESHOLD`)

When fetching LJS trace files, each file's `Size` field is compared against a threshold before
downloading and decompressing:

| Environment | Unit | Threshold | Behaviour if exceeded |
|---|---|---|---|
| CF | Log entries | 50,000 | Shown as `ljs-oversized-batch` download link |
| NEO | Bytes | 10,000,000 (10 MB) | Shown as `ljs-oversized-batch` download link |

Files below the threshold are downloaded (`.gz`), decompressed via pako, and filtered line-by-line
by timestamp and worker node before being streamed to the results page.

Oversized files are reported as a batch at the top of the results page with a direct `.gz`
download link and a message of the form:
> ⚠ **filename.log** is too large (37,469 entries > 50,000 entries) to display inline.

### Message log 1-hour gate (`msglog.js`)

When "Get Message Logs" auto-fetches the LJS trace for a message, it skips the LJS fetch if:
- The message's start-to-stop duration exceeds **1 hour** (to avoid pulling excessive data), or
- No worker node is available in the message log data (cannot filter by node)

---

## API Endpoints Used

Both called from inside the CPI tab via `executeScript` (same-origin, `credentials: 'include'`):

### List
```
GET /itspaces/Operations/com.sap.it.op.tmn.commands.dashboard.webui.IntegrationComponentsListCommand
```
XML response: `<artifactInformations>` nodes, each with:
- `<id>` — artifact ID
- `<type>` — e.g. `INTEGRATION_FLOW`, `MESSAGE_MAPPING`, etc.
- `<tags name="artifact.package.name" value="..."/>` — package name (may be double-quoted, strip them)

### Detail
```
GET /itspaces/Operations/com.sap.it.op.tmn.commands.dashboard.webui.IntegrationComponentDetailCommand?artifactId=<id>
```
XML response:
- `artifactInformation > name` — display name
- `artifactInformation > symbolicName` — iFlow ID
- `logConfiguration > logLevel` — INFO / DEBUG / WARN / ERROR / OFF
- `componentInformations adapterPollInfos endpointUri` — poll endpoints
- `endpoints` — push endpoints

---

## Session Storage Keys

| Key | Value | Set by | Cleared by |
|---|---|---|---|
| `iFlowsFetchInProgress` | epoch deadline (number) | `assistant-ui.js` on start | `assistant-ui.js` finally; `background.js` on window close |
| `iFlowsResultTabId` | tab ID (number) | `assistant-ui.js` on tab create | `background.js` on tab close |
| `assistantTenantUrl` | full URL string | `assistant-ui.js` before fetch | never (overwritten next run) |
| `assistantResult` | JSON string of full result | `assistant-ui.js` on done | never (overwritten next run) |

---

## manifest.json Key Fields

```json
"permissions": ["tabs", "windows", "storage", "scripting"],
"host_permissions": [
  "https://*.hana.ondemand.com/*",
  "https://*.apps.platform.sapcloud.cn/*"
]
```

CSP (both manifest and results.html meta tag):
```
script-src 'self'; object-src 'self'
```
