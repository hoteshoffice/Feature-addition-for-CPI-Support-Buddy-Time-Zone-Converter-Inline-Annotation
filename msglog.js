// ─── Message Processing Log fetch module ──────────────────────────────────────
//
// Two self-contained functions injected into the CPI tab via executeScript.
// Neither can close over extension variables — they receive all data via args.

// Step 1: Fetches overall message status from the OData MessageProcessingLogs API.
// Returns { summary, startMs, stopMs } on success, or { error } on failure.
async function msglogFetchStatus(internalUrl, msgId, tenantType) {
  try {
    const base = new URL(internalUrl).origin;
    const prefix = tenantType === 'iSuite' ? '' : '/itspaces';
    const url = base +
      prefix + '/odata/api/v1/MessageProcessingLogs?$format=json&$filter=MessageGuid%20eq%20%27' +
      encodeURIComponent(msgId) + '%27';
    const resp = await fetch(url, {
      credentials: 'include',
      headers: { 'Accept': 'application/json' }
    });
    const text = await resp.text();
    if (!resp.ok) return { error: 'HTTP ' + resp.status + ': ' + text.substring(0, 200) };
    let data;
    try { data = JSON.parse(text); }
    catch {
      if (text.includes('opscurity.accounts.ondemand.com') || text.trimStart().startsWith('<')) return { error: 'SESSION_TIMEOUT' };
      return { error: 'Response is not valid JSON: ' + text.substring(0, 200) };
    }

    const results = data?.d?.results;
    if (!Array.isArray(results) || results.length === 0) {
      return { error: 'NOT_FOUND' };
    }

    const r = results[0];

    // /Date(ms)/ → epoch ms
    function parseODataDate(val) {
      if (!val) return null;
      const m = String(val).match(/\/Date\((\d+)\)\//);
      return m ? parseInt(m[1], 10) : null;
    }

    const startMs = parseODataDate(r.LogStart);
    const stopMs  = parseODataDate(r.LogEnd);

    return {
      summary: {
        msgId,
        status:       r.Status ?? '',
        packageName:  r.IntegrationArtifact?.PackageName ?? '',
        iflowName:    r.IntegrationArtifact?.Name ?? '',
        correlationId: r.CorrelationId ?? '',
        sender:       r.Sender ?? '',
        receiver:     r.Receiver ?? '',
        alternateWebLink: r.AlternateWebLink ?? '',
      },
      startMs,
      stopMs,
    };
  } catch (err) {
    // "Failed to fetch" means the injected fetch ran cross-origin — tab is on the SSO domain
    if (err.name === 'TypeError' && err.message === 'Failed to fetch') return { error: 'SESSION_TIMEOUT' };
    return { error: err.message ?? String(err) };
  }
}

// Step 2: Fetches the detailed MPL log via MplDetailCommand.
// Accepts JSON response (accept: application/json) — better than XML parsing.
// Returns { startTime, stopTime, lastError, mplText } or { error }.
async function msglogFetchDetail(internalUrl, msgId, tenantType) {
  try {
    const base = new URL(internalUrl).origin;
    const prefix = tenantType === 'iSuite' ? '' : '/itspaces';
    const url = base +
      prefix + '/Operations/com.sap.it.op.tmn.commands.dashboard.webui.MplDetailCommand?messageGuid=' +
      encodeURIComponent(msgId);

    // Try JSON first (Note 1: better performance)
    const respJson = await fetch(url, {
      credentials: 'include',
      headers: { 'accept': 'application/json' }
    });

    let startTime = '', stopTime = '', lastError = '', mplText = '';

    const ct = respJson.headers.get('Content-Type') ?? '';
    if (respJson.ok && ct.includes('json')) {
      const text = await respJson.text();
      let data;
      try { data = JSON.parse(text); } catch { return { error: 'Detail JSON parse failed: ' + text.substring(0, 200) }; }
      // JSON structure: { mplData: "...", lastError: "...", startTime: "...", stopTime: "..." }
      // (exact field names may vary — extract defensively)
      startTime = data.startTime ?? data.StartTime ?? '';
      stopTime  = data.stopTime  ?? data.StopTime  ?? '';
      lastError = data.lastError ?? data.LastError  ?? '';
      mplText   = data.mplData   ?? data.MplData    ?? '';

      // Fallback: if mplData is absent at top level, look one level deeper
      if (!mplText && data.d) {
        startTime = data.d.startTime ?? data.d.StartTime ?? startTime;
        stopTime  = data.d.stopTime  ?? data.d.StopTime  ?? stopTime;
        lastError = data.d.lastError ?? data.d.LastError  ?? lastError;
        mplText   = data.d.mplData   ?? data.d.MplData    ?? mplText;
      }
    } else {
      // Fallback to XML (server may not support JSON for this endpoint)
      const respXml = await fetch(url, { credentials: 'include' });
      if (!respXml.ok) return { error: 'HTTP ' + respXml.status };
      const xml = await respXml.text();

      const mplDataMatch = xml.match(/<mplData[^>]*>([\s\S]*?)<\/mplData>/);
      mplText = mplDataMatch ? mplDataMatch[1] : '';

      const matchStart = /StartTime\s*=\s*(.*?)(?:\r?\n|$)/.exec(mplText);
      const matchStop  = /StopTime\s*=\s*(.*?)(?:\r?\n|$)/.exec(mplText);
      startTime = matchStart?.[1]?.trim() ?? '';
      stopTime  = matchStop?.[1]?.trim()  ?? '';

      const lastErrMatch = xml.match(/<lastError[^>]*>([\s\S]*?)<\/lastError>/);
      lastError = lastErrMatch ? lastErrMatch[1].trim() : '';
    }

    return { startTime, stopTime, lastError, mplText };
  } catch (err) {
    if (err.name === 'TypeError' && err.message === 'Failed to fetch') return { error: 'SESSION_TIMEOUT' };
    return { error: err.message ?? String(err) };
  }
}

// ─── MsgLogFetcher ────────────────────────────────────────────────────────────

const MsgLogFetcher = {

  async run(internalUrl, msgId, resultsTabId, tenantType = 'CPI', env = 'CF', signal = null, dc = '', subdomain = '', cloudLoggingUrl = '') {
    const origin = new URL(internalUrl).origin;
    let { tabId: cpiTabId, owned } = await _ensureCpiTab(origin, resultsTabId, 'msglog-status', dc);
    let ownedTabClosed = false;
    let allDone = false;
    function closeOwnedTab() {
      if (owned && !ownedTabClosed) {
        ownedTabClosed = true;
        chrome.tabs.remove(cpiTabId).catch(() => {});
      }
    }
    try {

    function send(type, extra) {
      chrome.tabs.sendMessage(resultsTabId, { type, ...extra }).catch(() => {});
    }

    // ── Step 1: overall message status ──────────────────────────────────────
    send('msglog-ljs-status', { text: 'Fetching message status…' });
    let statusResult;
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: cpiTabId },
        func: msglogFetchStatus,
        args: [internalUrl, msgId, tenantType],
      });
      statusResult = res?.[0]?.result;
    } catch (err) {
      if (_isSessionError(err)) {
        statusResult = { error: 'SESSION_TIMEOUT' };
      } else {
        throw new Error('executeScript (status) failed: ' + (err.message ?? String(err)));
      }
    }

    if (!statusResult) throw new Error('No result from status fetch');
    if (statusResult.error === 'SESSION_TIMEOUT') {
      // Owned tab: _ensureCpiTab already waited for the tab to land on CPI origin,
      // so SESSION_TIMEOUT here is unexpected — don't open another tab, just fail.
      if (owned) throw new Error('Session timeout — please log in to the CPI tab and try again.');
      // Pre-existing tab: session may have expired while we were using it — try SSO cure.
      const cured = await _ssoSelfCure(origin, cpiTabId, resultsTabId, 'msglog-status', dc);
      if (!cured.success) throw new Error('Session timeout — please log in to the CPI tab and try again.');
      cpiTabId = cured.tabId;
      ownedTabClosed = false;
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId: cpiTabId },
          func: msglogFetchStatus,
          args: [internalUrl, msgId, tenantType],
        });
        statusResult = res?.[0]?.result;
      } catch (err) {
        throw new Error('Session timeout — please log in to the CPI tab and try again.');
      }
      if (!statusResult || statusResult.error) {
        throw new Error(statusResult?.error === 'SESSION_TIMEOUT'
          ? 'Session timeout — please log in to the CPI tab and try again.'
          : (statusResult?.error ?? 'Status retry failed'));
      }
    }
    if (statusResult.error === 'NOT_FOUND') {
      send('msglog-not-found', { msgId });
      send('done');
      return;
    }
    if (statusResult.error) throw new Error(statusResult.error);

    // Build links based on tenant type
    const messageLink = tenantType === 'CPI'
      ? origin + '/itspaces/shell/monitoring/Messages/%7B%22identifier%22%3A%22' + encodeURIComponent(msgId) + '%22%7D'
      : statusResult.summary.alternateWebLink;

    const textViewLink = tenantType === 'CPI'
      ? origin + '/itspaces/shell/monitoring/MessageDetails/%7B%22messageGuid%22%3A%22' + encodeURIComponent(msgId) + '%22%7D'
      : origin + '/shell/monitoring/MessageDetails/%7B%22messageGuid%22%3A%22' + encodeURIComponent(msgId) + '%22%7D';

    send('msglog-summary', {
      summary: { ...statusResult.summary, messageLink, textViewLink },
      startMs: statusResult.startMs,
      stopMs:  statusResult.stopMs,
    });

    // ── Step 2: MPL detail ───────────────────────────────────────────────────
    send('msglog-ljs-status', { text: 'Fetching MPL detail…' });
    let detailResult;
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: cpiTabId },
        func: msglogFetchDetail,
        args: [internalUrl, msgId, tenantType],
      });
      detailResult = res?.[0]?.result;
    } catch (err) {
      // Detail failure is non-fatal — show what we have plus an error note
      // If it's a session error, surface it clearly rather than a raw frame error
      const msg = _isSessionError(err)
        ? 'Session expired during detail fetch — please try again.'
        : 'executeScript (detail) failed: ' + (err.message ?? String(err));
      send('msglog-detail-error', { message: msg });
      send('done');
      return;
    }

    if (!detailResult) {
      send('msglog-detail-error', { message: 'No result from detail fetch' });
      send('msglog-ljs-edge', { reason: 'MPL detail unavailable — LJS trace not fetched.' });
    } else if (detailResult.error) {
      send('msglog-detail-error', { message: detailResult.error });
      send('msglog-ljs-edge', { reason: 'MPL detail unavailable — LJS trace not fetched.' });
    } else {
      // Extract worker node(s) from mplText
      let workerNodes = [];
      if (detailResult.mplText) {
        if (env === 'NEO') {
          // ProcessId = <alphanumeric> — take leading 7 digits
          const re = /ProcessId\s*=\s*([a-z0-9]+)/gi;
          let m;
          while ((m = re.exec(detailResult.mplText)) !== null) {
            const leading7 = m[1].slice(0, 7);
            if (leading7 && !workerNodes.includes(leading7)) workerNodes.push(leading7);
          }
        } else {
          // CF: Node = <digits only>
          const re = /\bNode\s*=\s*(\d+)/g;
          let m;
          while ((m = re.exec(detailResult.mplText)) !== null) {
            if (!workerNodes.includes(m[1])) workerNodes.push(m[1]);
          }
        }
      }
      send('msglog-detail', {
        startTime:   detailResult.startTime,
        stopTime:    detailResult.stopTime,
        lastError:   detailResult.lastError,
        mplText:     detailResult.mplText,
        workerNodes,
      });

      // ── Step 3: LJS Trace (auto-fetch within message time window) ────────────
      const { startMs, stopMs } = statusResult;
      const nowMs = Date.now();

      if (!startMs) {
        send('msglog-ljs-edge', { reason: 'Start time unavailable — LJS trace not fetched.' });
      } else if (stopMs !== null && stopMs < startMs) {
        send('msglog-ljs-edge', { reason: 'Invalid time window (LogEnd before LogStart).' });
      } else {
        const ljsFromTime = new Date(startMs - 10_000);
        const ljsToTime   = stopMs !== null ? new Date(stopMs + 10_000) : new Date(nowMs);
        const durationMs  = ljsToTime - ljsFromTime;
        if (durationMs > 3_600_000) {
          const mins = Math.round(durationMs / 60_000);
          send('msglog-ljs-edge', { reason: 'Message duration (' + mins + ' min) exceeds 1 hour — LJS trace not fetched to avoid pulling too much data.' });
        } else if (!workerNodes.length) {
          send('msglog-ljs-edge', { reason: 'Worker node unavailable — cannot filter LJS trace.' });
        } else {
          await LjsFetcher.run(internalUrl, ljsFromTime, ljsToTime, resultsTabId, signal, env, workerNodes, 'msglog-', dc, tenantType, cpiTabId, subdomain, cloudLoggingUrl);
          send('msglog-ljs-done');
        }
      }
    }

    allDone = true;
    send('done');
    } finally {
      if (owned && !ownedTabClosed) {
        if (allDone) {
          // All steps complete — navigate the tab to the message monitoring page and leave it open
          const monitorUrl = tenantType === 'CPI'
            ? origin + '/itspaces/shell/monitoring/Messages/%7B%22identifier%22%3A%22' + encodeURIComponent(msgId) + '%22%7D'
            : origin + '/shell/monitoring/Messages/%7B%22identifier%22%3A%22' + encodeURIComponent(msgId) + '%22%7D';
          chrome.tabs.update(cpiTabId, { url: monitorUrl, active: false }).catch(() => {});
        } else {
          closeOwnedTab(); // error/cancel path — close silently
        }
      }
    }
  },

};
