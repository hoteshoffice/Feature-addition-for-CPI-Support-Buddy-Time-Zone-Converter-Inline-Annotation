// ─── iFlows fetch module ──────────────────────────────────────────────────────
//
// Two self-contained functions injected into the CPI tab via executeScript.
// Neither can close over extension variables — they receive all data via args.

// Fetches the list of deployed iFlow artifact IDs + package names.
// Returns { items: Array<{id, packageName}> } on success, or { error: string } on failure.
async function iflowsFetchList(internalUrl, tenantType) {
  try {
    const base = new URL(internalUrl).origin;
    const prefix = tenantType === 'iSuite' ? '' : '/itspaces';
    const resp = await fetch(
      base + prefix + '/Operations/com.sap.it.op.tmn.commands.dashboard.webui.IntegrationComponentsListCommand',
      { credentials: 'include' }
    );
    if (!resp.ok) return { error: 'List fetch failed: HTTP ' + resp.status };
    const text = await resp.text();
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const allNodes = Array.from(doc.querySelectorAll('artifactInformations'));
    const totalArtifacts = allNodes.length;
    const items = allNodes.map(node => {
      const id   = node.querySelector('id')?.textContent.trim() ?? '';
      const type = node.querySelector('type')?.textContent.trim() ?? '';
      const tagNode = node.querySelector('tags[name="artifact.package.name"]');
      const packageName = (tagNode?.getAttribute('value') ?? '').replace(/"/g, '').trim();
      return { id, type, packageName };
    }).filter(item => item.id && item.type === 'INTEGRATION_FLOW');
    return { items, totalArtifacts, rawSnippet: allNodes.length === 0 ? text.substring(0, 500) : null };
  } catch (err) {
    return { error: err.message ?? String(err) };
  }
}

// Fetches detail for a single iFlow artifact. Returns a row object.
async function iflowsFetchDetail(internalUrl, artifactId, tenantType) {
  const base = new URL(internalUrl).origin;
  const prefix = tenantType === 'iSuite' ? '' : '/itspaces';
  const resp = await fetch(
    base + prefix + '/Operations/com.sap.it.op.tmn.commands.dashboard.webui.IntegrationComponentDetailCommand' +
    '?artifactId=' + encodeURIComponent(artifactId),
    { credentials: 'include' }
  );
  if (!resp.ok) return { artifactId, error: 'HTTP ' + resp.status };
  const doc = new DOMParser().parseFromString(await resp.text(), 'application/xml');
  const name     = doc.querySelector('artifactInformation > name')?.textContent.trim() ?? '';
  const symName  = doc.querySelector('artifactInformation > symbolicName')?.textContent.trim() ?? '';
  const logLevel = doc.querySelector('logConfiguration > logLevel')?.textContent.trim() ?? '';
  const pollEps  = Array.from(doc.querySelectorAll('componentInformations adapterPollInfos endpointUri'))
                       .map(n => n.textContent.trim()).filter(Boolean);
  const eps      = Array.from(doc.querySelectorAll('endpoints'))
                       .map(n => n.textContent.trim()).filter(Boolean);
  const entryEps = Array.from(doc.querySelectorAll('endpointInformation endpointInstances'))
                       .filter(n => n.getAttribute('endpointCategory') === 'ENTRY_POINT')
                       .map(n => n.getAttribute('endpointUrl') ?? '')
                       .filter(Boolean);
  return { name, id: symName, logLevel, endpoints: [...new Set([...pollEps, ...eps, ...entryEps])] };
}

// ─── IFlowsFetcher ────────────────────────────────────────────────────────────
//
// Orchestrates streaming: injects list fetch once, then fetches details for
// multiple iFlows concurrently (5 at a time) and streams each result to
// resultsTabId immediately via chrome.tabs.sendMessage.

const IFlowsFetcher = {

  async run(internalUrl, resultsTabId, signal, concurrency = 5, dc = '', tenantType = 'CPI') {
    const origin = new URL(internalUrl).origin;
    const { tabId: cpiTabId, owned } = await _ensureCpiTab(origin, resultsTabId, 'iflows-status', dc);
    try {

    // Step 1: get the list of artifact ids
    let listResult;
    try {
      listResult = await chrome.scripting.executeScript({
        target: { tabId: cpiTabId },
        func: iflowsFetchList,
        args: [internalUrl, tenantType]
      });
    } catch (err) {
      throw new Error('executeScript (list) failed: ' + (err.message ?? String(err)));
    }
    const listData = listResult?.[0]?.result;
    if (!listData) throw new Error('List fetch failed: no result returned (CPI tab may have navigated away)');
    if (listData.error) throw new Error(listData.error);
    let items = listData.items;
    let totalArtifacts = listData.totalArtifacts ?? 0;
    let rawSnippet = listData.rawSnippet ?? null;

    // Self-cure: if the CPI tab returned HTML (session stale), use the shared
    // _ssoSelfCure() helper (defined in ljs.js) to renew the session, then retry.
    if (rawSnippet) {
      const cured = await _ssoSelfCure(origin, cpiTabId, resultsTabId, 'iflows-status', dc);
      if (cured.success) {
        const fetchResult = await chrome.scripting.executeScript({
          target: { tabId: cpiTabId },
          func: iflowsFetchList,
          args: [internalUrl, tenantType]
        });
        const retryData = fetchResult?.[0]?.result ?? null;
        if (retryData && !retryData.error && !retryData.rawSnippet) {
          items = retryData.items;
          totalArtifacts = retryData.totalArtifacts ?? 0;
          rawSnippet = null;
        }
      }
    }

    chrome.tabs.sendMessage(resultsTabId, { type: 'iflows-start', total: items.length, totalArtifacts, rawSnippet }).catch(() => {});

    // Step 2: parallel detail fetches via a shared index (work-queue pattern).
    const allRows = [];
    let index = 0;

    async function worker() {
      while (index < items.length) {
        if (signal?.cancelled) {
          const err = new Error('Cancelled');
          err.cancelled = true;
          throw err;
        }
        while (signal?.paused) {
          if (signal?.cancelled) {
            const err = new Error('Cancelled');
            err.cancelled = true;
            throw err;
          }
          await new Promise(r => setTimeout(r, 200));
        }

        const { id: artifactId, packageName } = items[index++];
        let row;
        try {
          const detail = await chrome.scripting.executeScript({
            target: { tabId: cpiTabId },
            func: iflowsFetchDetail,
            args: [internalUrl, artifactId, tenantType]
          });
          row = detail?.[0]?.result ?? { artifactId, error: 'No result returned' };
        } catch (err) {
          row = { artifactId, error: err.message ?? String(err) };
        }
        if (!row.error) row.packageName = packageName;
        allRows.push(row);
        chrome.tabs.sendMessage(resultsTabId, { type: 'iflow-row', data: row }).catch(() => {});
      }
    }

    // Launch up to `concurrency` workers in parallel
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    return allRows;
    } finally {
      if (owned) chrome.tabs.remove(cpiTabId).catch(() => {});
    }
  }

};
