// ─── LJS Trace fetch module ───────────────────────────────────────────────────
//
// Two self-contained functions injected into the CPI tab via executeScript.
// Neither can close over extension variables — they receive all data via args.

// ─── Shared SSO injectable functions ─────────────────────────────────────────
//
// These are top-level named functions so they can be passed directly as `func`
// to chrome.scripting.executeScript (which serialises the function by reference).
// They run inside the target tab — no extension globals are accessible.

// WebUI SSO Click — injected into a cure tab during background SSO recovery.
// Detects the IDP selection page ("Welcome to …") and clicks the correct link
// based on the datacenter: EU12 / EU10-003 use "Default Identity Provider",
// all others use "opscurity.accounts.ondemand.com".
// Returns: 'clicked-default-idp' | 'clicked-opscurity' | 'no-idp-page' | 'link-not-found'
function webUiSsoClick(dc) {
  const bodyText = document.body?.innerText ?? '';
  if (!/welcome to /i.test(bodyText)) return 'no-idp-page';
  const useDefault = dc === 'EU12' || dc === 'EU10-003';
  if (useDefault) {
    const link = [...document.querySelectorAll('a')]
      .find(a => /default identity provider/i.test(a.textContent));
    if (!link) return 'link-not-found';
    link.click();
    return 'clicked-default-idp';
  } else {
    const link = [...document.querySelectorAll('a')]
      .find(a => a.textContent.includes('opscurity.accounts.ondemand.com'));
    if (link) { link.click(); return 'clicked-opscurity'; }
    // Fallback: opscurity link not present — try Default Identity Provider
    const fallback = [...document.querySelectorAll('a')]
      .find(a => /default identity provider/i.test(a.textContent));
    if (!fallback) return 'link-not-found';
    fallback.click();
    return 'clicked-default-idp';
  }
}

// Kibana SSO Click — injected into the foreground Kibana tab during auth flow.
// Detects the current auth page state and performs the appropriate auto-click.
// Returns: 'authenticated' | '2fa' | 'clicked-default-idp' | 'clicked-sap-ids' | 'unknown'
function kibanaAuthStep() {
  const text = document.body?.innerText ?? '';
  if (text.includes('SAP Application Logging Service')) return 'authenticated';
  if (text.includes('Two-Factor Authentication')) return '2fa';
  // IDP selector page: "Choose your identity provider"
  const defaultIdpBtn = [...document.querySelectorAll('input[type="submit"],button,a')]
    .find(el => (el.value || el.textContent).trim().toLowerCase()
      .includes('sign in with default identity provider'));
  if (defaultIdpBtn) { defaultIdpBtn.click(); return 'clicked-default-idp'; }
  // Service login page: "Sign in to continue to Application Logging Service"
  if (text.includes('Sign in to continue to Application Logging Service')) {
    const idsSpan = [...document.querySelectorAll('span,button,a')]
      .find(el => el.textContent.includes('(origin: sap.ids)'));
    if (idsSpan) { idsSpan.click(); return 'clicked-sap-ids'; }
  }
  return 'unknown';
}

// ─── Shared session-recovery helpers (used by LjsFetcher and MsgLogFetcher) ───

// Waits for a tab to finish loading, with a timeout fallback.
// If expectedOrigin is provided, keeps waiting until the tab is complete AND on that origin.
function waitForTabLoad(tabId, timeoutMs = 25000, expectedOrigin = null) {
  return new Promise(resolve => {
    let resolved = false;
    function done() {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    const timer = setTimeout(done, timeoutMs);
    function listener(id, info, tab) {
      if (id !== tabId || info.status !== 'complete') return;
      if (expectedOrigin && !tab.url?.startsWith(expectedOrigin)) return;
      done();
    }
    chrome.tabs.onUpdated.addListener(listener);
    // Check current state — tab may already be complete before listener was registered
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === 'complete' && (!expectedOrigin || tab.url?.startsWith(expectedOrigin))) done();
    }).catch(done); // tab gone — resolve immediately
  });
}

// Resolves when the tab's URL contains urlSubstring, or after timeout.
function waitForTabUrl(tabId, urlSubstring, timeoutMs = 60000) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);
    function listener(id, info) {
      if (id === tabId && info.url && info.url.includes(urlSubstring)) {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// Lightweight SSO self-cure: opens /itspaces/Operations (empty body, same auth flow),
// waits for the cure tab to return to the CPI origin, then reloads the CPI tab.
// dc: datacenter string used to pick the correct IDP link if an IDP selection page appears.
// Returns { success: boolean, tabId: number|null }.
// Returns true if an executeScript error indicates the tab navigated to an SSO/auth page.
// Covers: opscurity redirect (Cannot access contents) and mid-navigation frame removal.
function _isSessionError(err) {
  const msg = err.message ?? String(err);
  return (msg.includes('Cannot access contents of url') && msg.includes('opscurity.accounts.ondemand.com'))
      || msg.includes('Frame with ID 0 was removed');
}

// Opens a cure tab to authenticate via SSO.
// If cpiTabId is non-null: closes it before opening cure tab (removes the SSO-stuck tab from view),
//   keeps the cure tab open on success and returns its id.
// If cpiTabId is null: just opens the cure tab; keeps it open on success and returns its id.
// On failure: closes the cure tab and returns { success: false }.
async function _ssoSelfCure(origin, cpiTabId, resultsTabId, statusMsgType, dc = '') {
  function sendStatus(msg) {
    if (resultsTabId != null)
      chrome.tabs.sendMessage(resultsTabId, { type: statusMsgType, message: msg }).catch(() => {});
  }
  sendStatus('Session expired — renewing via SSO...');
  // Note: callers are responsible for closing any SSO-stuck tab before calling here.
  let cureTab;
  let success = false;
  let idpClicked = false;
  try {
    cureTab = await chrome.tabs.create({ url: origin + '/itspaces/Operations', active: false });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 1_500));
      try {
        const tab = await chrome.tabs.get(cureTab.id);
        if (tab.status === 'complete' && tab.url?.startsWith(origin)) {
          success = true;
          break;
        }
        // Once loaded on an external page, try IDP click (once only)
        if (!idpClicked && tab.status === 'complete' && tab.url && !tab.url.startsWith(origin)) {
          const res = await chrome.scripting.executeScript({
            target: { tabId: cureTab.id },
            func: webUiSsoClick,
            args: [dc]
          }).catch(() => null);
          const clickResult = res?.[0]?.result;
          if (clickResult && clickResult !== 'no-idp-page') {
            idpClicked = true;
            if (clickResult === 'link-not-found') {
              // IDP page detected but link not found — complex auth required
              await chrome.tabs.update(cureTab.id, { active: true }).catch(() => {});
              sendStatus('Authentication required — please complete sign-in in the opened tab.');
              // Extend deadline for human interaction (up to 3 minutes)
              const humanDeadline = Date.now() + 180_000;
              while (Date.now() < humanDeadline) {
                await new Promise(r => setTimeout(r, 2_000));
                try {
                  const t = await chrome.tabs.get(cureTab.id);
                  if (t.status === 'complete' && t.url?.startsWith(origin)) {
                    success = true;
                    break;
                  }
                } catch { break; }
              }
              break;
            }
            // IDP link clicked — wait for navigation to complete (continue polling)
          }
        }
      } catch { /* SSO redirect domain — keep waiting */ }
    }
    if (success) sendStatus('SSO renewed — continuing...');
  } finally {
    if (!success && cureTab) chrome.tabs.remove(cureTab.id).catch(() => {});
  }
  return { success, tabId: success ? cureTab.id : null };
}

// Ensures a CPI tab for the given origin exists.
// If no tab is open, opens one at /itspaces/Operations and waits for it to land on the CPI origin
// (riding the SSO redirect chain if needed — no separate cure tab required).
// Returns { tabId, owned } — owned:true means we created the tab and the caller should close it when done.
async function _ensureCpiTab(origin, resultsTabId, statusMsgType, dc) {
  const tabs = await chrome.tabs.query({ url: origin + '/*' });
  if (tabs.length) return { tabId: tabs[0].id, owned: false };

  function sendStatus(msg) {
    if (resultsTabId != null)
      chrome.tabs.sendMessage(resultsTabId, { type: statusMsgType, message: msg }).catch(() => {});
  }

  const newTab = await chrome.tabs.create({ url: origin + '/itspaces/Operations', active: false });
  sendStatus('Opening CPI tab…');

  // Poll until tab is stably on CPI origin — poll loop avoids false-positive from
  // transient touches of the CPI origin mid-SSO-redirect-chain.
  let idpClicked = false;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1_500));
    try {
      const tab = await chrome.tabs.get(newTab.id);
      if (tab.status === 'complete' && tab.url?.startsWith(origin)) break; // stably on CPI
      // IDP page — try auto-click once
      if (!idpClicked && tab.status === 'complete' && tab.url && !tab.url.startsWith(origin)) {
        const res = await chrome.scripting.executeScript({
          target: { tabId: newTab.id }, func: webUiSsoClick, args: [dc]
        }).catch(() => null);
        const r = res?.[0]?.result;
        if (r && r !== 'no-idp-page') idpClicked = true;
      }
    } catch { break; } // tab closed
  }

  // Check if we landed; if not, make tab visible for manual login
  const check = await chrome.tabs.get(newTab.id).catch(() => null);
  if (!check?.url?.startsWith(origin)) {
    chrome.tabs.update(newTab.id, { active: true }).catch(() => {});
    sendStatus('Authentication required — please complete sign-in in the opened tab.');
    const manualDeadline = Date.now() + 180_000;
    while (Date.now() < manualDeadline) {
      await new Promise(r => setTimeout(r, 2_000));
      const t = await chrome.tabs.get(newTab.id).catch(() => null);
      if (!t) break; // tab closed by user
      if (t.status === 'complete' && t.url?.startsWith(origin)) break;
    }
  }

  return { tabId: newTab.id, owned: true };
}

// Fetches the list of worker-scoped log files from the OData API.
// Returns { files: [{Name, Application, LogFileType}] } or { error: string }.
async function ljsFetchFileList(internalUrl, tenantType) {
  try {
    const prefix = tenantType === 'iSuite' ? '' : '/itspaces';
    const url = new URL(internalUrl).origin +
      prefix + '/odata/api/v1/LogFiles?$format=json&$filter=NodeScope%20eq%20%27worker%27';
    const resp = await fetch(url, { credentials: 'include', headers: { 'Accept': 'application/json' } });
    const text = await resp.text();
    if (!resp.ok) return { error: 'HTTP ' + resp.status + ': ' + text.substring(0, 200) };
    const ct = resp.headers.get('Content-Type') ?? '';
    if (!ct.includes('json')) {
      if (text.trimStart().startsWith('<')) return { error: 'SESSION_TIMEOUT' };
      return { error: 'Unexpected Content-Type "' + ct + '". Response: ' + text.substring(0, 300) };
    }
    const data = JSON.parse(text);
    // OData v2 JSON encodes datetime as "/Date(milliseconds)/"
    function parseODataDate(v) {
      if (!v) return '';
      const m = String(v).match(/\/Date\((-?\d+)\)\//);
      return m ? new Date(Number(m[1])).toISOString() : String(v);
    }
    return {
      files: data.d.results.map(f => ({
        Name: f.Name,
        Application: f.Application,
        LogFileType: f.LogFileType,
        Size: Number(f.Size) || 0,
        LastModified: parseODataDate(f.LastModified)
      }))
    };
  } catch (err) {
    return { error: err.message ?? String(err) };
  }
}

// Downloads a single log file (.gz) and returns its bytes as a base64 string.
// Base64 is used because ArrayBuffer cannot cross the executeScript JSON boundary.
// Returns { b64: string } or { error: string }.
async function ljsFetchFileBytes(internalUrl, name, application, tenantType) {
  try {
    const origin = new URL(internalUrl).origin;
    const prefix = tenantType === 'iSuite' ? '' : '/itspaces';
    const url = origin + prefix + "/odata/api/v1/LogFiles(Name='" +
      encodeURIComponent(name) + "',Application='" + encodeURIComponent(application) + "')/$value";
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) return { error: 'HTTP ' + resp.status };
    const buf = await resp.arrayBuffer();
    // Convert ArrayBuffer → base64
    const bytes = new Uint8Array(buf);
    let binary = '';
    // Process in chunks to avoid call stack limits on large files
    const CHUNK = 8192;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return { b64: btoa(binary) };
  } catch (err) {
    return { error: err.message ?? String(err) };
  }
}

// ─── LjsFetcher ───────────────────────────────────────────────────────────────
//
// Orchestrates: fetches file list, downloads + decompresses each matching .gz,
// filters lines by timestamp, streams matching lines to the results tab.
// pako must be loaded in sidebar.html before this module.

const LjsFetcher = {

  async run(internalUrl, fromTime, toTime, resultsTabId, signal, env = 'CF', workerNodes = null, msgPrefix = '', dc = '', tenantType = 'CPI', existingTabId = null, subdomain = '', cloudLoggingUrl = '') {
    const origin = new URL(internalUrl).origin;
    let { tabId: cpiTabId, owned } = existingTabId != null
      ? { tabId: existingTabId, owned: false }
      : await _ensureCpiTab(origin, resultsTabId, msgPrefix + 'ljs-status', dc);
    try {

    // Send helper — applies msgPrefix to message types so callers can route to different sections
    function send(type, extra) {
      chrome.tabs.sendMessage(resultsTabId, { type: msgPrefix + type, ...extra }).catch(() => {});
    }

    // Helper: yyyy-mm-dd string from a Date (UTC, matching server file naming)
    function toDateStr(d) {
      return d.getUTCFullYear() + '-' +
        String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(d.getUTCDate()).padStart(2, '0');
    }

    const fromDateStr = toDateStr(fromTime);
    const toDateStr_  = toDateStr(toTime);

    // Cancellation promise factory — rejects as soon as signal.cancelled flips true,
    // allowing Promise.race to abort any awaited executeScript call within ~100 ms.
    function cancellationRace() {
      return new Promise((_, reject) => {
        const iv = setInterval(() => {
          if (signal?.cancelled) {
            clearInterval(iv);
            const err = new Error('Cancelled');
            err.cancelled = true;
            reject(err);
          }
        }, 100);
      });
    }

    // Step 1: fetch file list
    let listResult;
    try {
      listResult = await Promise.race([
        chrome.scripting.executeScript({
          target: { tabId: cpiTabId },
          func: ljsFetchFileList,
          args: [internalUrl, tenantType]
        }),
        cancellationRace()
      ]);
    } catch (err) {
      if (err.cancelled) throw err; // propagate cancellation as-is
      if (_isSessionError(err)) {
        listResult = [{ result: { error: 'SESSION_TIMEOUT' } }];
      } else {
        throw new Error('executeScript (list) failed: ' + (err.message ?? String(err)));
      }
    }
    const listData = listResult?.[0]?.result;
    if (!listData) throw new Error('File list fetch failed: no result returned');
    if (listData.error === 'SESSION_TIMEOUT') {
      const cured = await _ssoSelfCure(origin, cpiTabId, resultsTabId, msgPrefix + 'ljs-status', dc);
      if (!cured.success) throw new Error('Session timeout — please log in to the CPI tab and try again.');
      cpiTabId = cured.tabId; // switch to cure tab (original kept bouncing to SSO)
      // Single retry after SSO recovery
      let retryResult;
      try {
        retryResult = await Promise.race([
          chrome.scripting.executeScript({ target: { tabId: cpiTabId }, func: ljsFetchFileList, args: [internalUrl, tenantType] }),
          cancellationRace()
        ]);
      } catch (err) {
        if (err.cancelled) throw err;
        throw new Error('Session timeout — please log in to the CPI tab and try again.');
      }
      const retryData = retryResult?.[0]?.result;
      if (!retryData || retryData.error) {
        throw new Error(retryData?.error === 'SESSION_TIMEOUT'
          ? 'Session timeout — please log in to the CPI tab and try again.'
          : (retryData?.error ?? 'File list retry failed'));
      }
      Object.assign(listData, retryData); // use retry data going forward
    } else if (listData.error) {
      throw new Error(listData.error);
    }

    // Filter: skip HTTP access logs, keep only files whose name matches fromDate OR toDate
    let files = listData.files.filter(f => {
      const t = f.LogFileType?.toLowerCase();
      if (t === 'http') return false;
      return f.Name.includes(fromDateStr) || f.Name.includes(toDateStr_);
    });

    // NEO: narrow to files whose name contains the target Process ID,
    // then use LastModified to keep only files overlapping [fromTime, toTime].
    if (env === 'NEO' && workerNodes?.length) {
      const nodeId = workerNodes[0];
      files = files.filter(f => f.Name.includes(nodeId));

      // Sort by LastModified descending (newest first: no-suffix, then .1, .2, ...)
      files.sort((a, b) => {
        const ta = a.LastModified ? new Date(a.LastModified).getTime() : 0;
        const tb = b.LastModified ? new Date(b.LastModified).getTime() : 0;
        return tb - ta;
      });

      // Each file's content ends at its own LastModified,
      // and starts at the LastModified of the next-older file (next in sorted order).
      // The oldest file has an unknown start — treat as -Infinity (always include if contentEnd > fromTime).
      files = files.filter((f, i) => {
        const contentEnd   = f.LastModified ? new Date(f.LastModified).getTime() : Infinity;
        const nextOlder    = files[i + 1];
        const contentStart = nextOlder?.LastModified ? new Date(nextOlder.LastModified).getTime() : -Infinity;
        return contentStart < toTime.getTime() && contentEnd > fromTime.getTime();
      });
    }

    // CF: narrow by trace file timestamp range.
    // File names follow trace_YYYY-MM-DD_HH-MM-SS.log; each file covers
    // [fileStart, nextFileStart). Only include files whose coverage overlaps [fromTime, toTime].
    if (env === 'CF') {
      // Parse start timestamp from filename; null if pattern doesn't match
      function parseTraceFileTime(name) {
        const m = name.match(/trace_(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})\.log$/);
        if (!m) return null;
        return new Date(m[1] + 'T' + m[2] + ':' + m[3] + ':' + m[4] + 'Z');
      }
      // Annotate with parsed time, sort ascending
      const annotated = files.map(f => ({ f, t: parseTraceFileTime(f.Name) }));
      annotated.sort((a, b) => {
        if (a.t === null && b.t === null) return 0;
        if (a.t === null) return 1;
        if (b.t === null) return -1;
        return a.t - b.t;
      });
      files = annotated
        .filter(({ f, t }, i) => {
          if (t === null) return true; // non-trace file — keep it
          const nextT = annotated[i + 1]?.t ?? null;
          // Overlap: fileStart <= toTime AND (no next file OR nextFileStart > fromTime)
          return t <= toTime && (nextT === null || nextT > fromTime);
        })
        .map(({ f }) => f);
    }

    send('ljs-start', {
      fileCount: files.length,
      from: fromTime.toISOString(),
      to: toTime.toISOString(),
      env,
      dc,
      subdomain,
      cloudLoggingUrl
    });

    if (files.length === 0) return;

    // CF: Size = number of log entries; threshold 180,000 entries
    // NEO: Size = bytes;               threshold 10,000,000 bytes (10 MB)
    const SIZE_THRESHOLD = env === 'NEO' ? 10_000_000 : 180_000;

    // Separate oversized files from inline-displayable files up front,
    // so the results tab never shows a mix of download links and log lines.
    const oversizedFiles = [];
    const inlineFiles    = [];
    for (const file of files) {
      if (file.Size > SIZE_THRESHOLD) oversizedFiles.push(file);
      else inlineFiles.push(file);
    }

    // Report all oversized files as a single batch (shown together at the top)
    if (oversizedFiles.length > 0) {
      const unit = env === 'NEO' ? 'bytes' : 'entries';
      const thresholdLabel = env === 'NEO'
        ? (SIZE_THRESHOLD >= 1_000_000 ? (SIZE_THRESHOLD / 1_000_000).toFixed(0) + ' MB' : Math.round(SIZE_THRESHOLD / 1000) + ' KB')
        : SIZE_THRESHOLD.toLocaleString() + ' entries';
      const items = oversizedFiles.map(file => ({
        fileName: file.Name,
        size: file.Size,
        unit,
        downloadUrl: new URL(internalUrl).origin +
          (tenantType === 'iSuite' ? '' : '/itspaces') +
          "/odata/api/v1/LogFiles(Name='" + encodeURIComponent(file.Name) +
          "',Application='" + encodeURIComponent(file.Application) + "')/$value"
      }));
      send('ljs-oversized-batch', { items, thresholdLabel });
    }

    // Step 2: download, decompress, filter inline files
    for (const file of inlineFiles) {
      if (signal?.cancelled) {
        const err = new Error('Cancelled');
        err.cancelled = true;
        throw err;
      }

      send('ljs-status', { text: 'Retrieving ' + file.Name + '.gz...' });

      let bytesResult;
      try {
        bytesResult = await Promise.race([
          chrome.scripting.executeScript({
            target: { tabId: cpiTabId },
            func: ljsFetchFileBytes,
            args: [internalUrl, file.Name, file.Application, tenantType]
          }),
          cancellationRace()
        ]);
      } catch (err) {
        send('ljs-line', { line: '[ERROR] ' + file.Name + ': executeScript failed: ' + err.message });
        continue;
      }

      const bytesData = bytesResult?.[0]?.result;
      if (!bytesData || bytesData.error) {
        send('ljs-line', { line: '[ERROR] ' + file.Name + ': ' + (bytesData?.error ?? 'no result') });
        continue;
      }

      // Decode base64 → Uint8Array → inflate (pako loaded in sidebar.html)
      let inflated;
      try {
        const binaryStr = atob(bytesData.b64);
        bytesResult = null; // release base64 blob
        let bytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
        inflated = pako.inflate(bytes, { to: 'string' });
        bytes = null; // release Uint8Array
      } catch (err) {
        send('ljs-line', { line: '[ERROR] ' + file.Name + ': decompress failed: ' + err.message });
        continue;
      }

      send('ljs-status', { text: 'Searching ' + file.Name + '...' });

      // Filter lines by timestamp and node; collect matches then send in one batch
      const lines = inflated.split(/\r?\n/);
      inflated = null; // release decompressed string
      const matched = [];
      let insideEntry = false;
      // CF node filter: the worker node index as a string (e.g. "3"), or null if not filtering
      const cfNode = (env === 'CF' && workerNodes?.length) ? String(workerNodes[0]) : null;

      for (const line of lines) {
        if (signal?.cancelled) {
          const err = new Error('Cancelled');
          err.cancelled = true;
          throw err;
        }

        // Continuation line (no timestamp header)
        if (!/^\d{4}[\s-]\d{2}[\s-]\d{2} \d{2}:\d{2}:\d{2}#/.test(line)) {
          if (insideEntry) matched.push(line);
          continue;
        }

        const datePart = line.substring(0, 10).replace(/ /g, '-');
        const timePart = line.substring(10, 19);
        const ts = new Date(datePart + timePart + 'Z');
        if (isNaN(ts.getTime())) {
          if (insideEntry) matched.push(line);
          continue;
        }

        if (ts > toTime) break;

        if (ts < fromTime) { insideEntry = false; continue; }

        // CF node filtering: exclude entries whose #<N> tail doesn't match the worker node
        if (cfNode !== null) {
          const tailMatch = line.match(/#(\d+)\s*$/);
          if (tailMatch && tailMatch[1] !== cfNode) {
            insideEntry = false; // wrong node — skip entry and any continuation lines
            continue;
          }
          // No #<N> tail → include (global/shared entry)
        }

        insideEntry = true;
        matched.push(line);
      }

      // Yield once to let cancel messages through before sending results
      await new Promise(r => setTimeout(r, 0));
      if (signal?.cancelled) {
        const err = new Error('Cancelled');
        err.cancelled = true;
        throw err;
      }

      if (matched.length > 0) {
        send('ljs-lines', { lines: matched });
      }

      send('ljs-status', { text: 'Done: ' + file.Name });
    }
    } finally {
      if (owned) chrome.tabs.remove(cpiTabId).catch(() => {});
    }
  }

};
