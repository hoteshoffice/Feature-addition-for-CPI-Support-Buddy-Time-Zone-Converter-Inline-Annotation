// ─── Assistant UI module ──────────────────────────────────────────────────────

const AssistantUI = {

  inputUrl: null,
  tenantProps: null,
  inputMode: null,      // 'tab' | 'manual'
  inspectData: null,    // extra fields from Inspect response (manual mode only)
  _cancelSignal: null,

  async init() {
    await this._populateTabSelect(true);
    document.getElementById('tabUrlSelect').addEventListener('focus', () => this._populateTabSelect());
    document.getElementById('tabUrlSelect').addEventListener('change', () => this._onSelect());
    document.getElementById('selectTabBtn').addEventListener('click', () => this._onSelect());
    document.getElementById('testModeToggle').addEventListener('change', () => this._renderTenantDebug());
    document.getElementById('testModeToggle').addEventListener('change', () => this._renderExpertGet());
    document.getElementById('manualSubdomain').addEventListener('input', () => this._onManualInput());
    document.getElementById('manualDc').addEventListener('input', () => this._onManualInput());
    document.getElementById('launchTenantBtn').addEventListener('click', () => {
      if (this.inputUrl) chrome.tabs.create({ url: this.inputUrl, active: true });
    });
    document.getElementById('inspectBtn').addEventListener('click', () => this._onInspect());
    document.getElementById('assistantTenantUrl').addEventListener('click', e => {
      e.preventDefault();
      const href = e.currentTarget.href;
      if (href && href !== '#') ConverterUI.openURL(href);
    });

    document.getElementById('expertGetBtn').addEventListener('click', async () => {
      const url = document.getElementById('expertGetUrl').value.trim();
      if (!url) {
        ConverterUI.flashBtn(document.getElementById('expertGetBtn'), 'No URL!', 'kba-btn-denied');
        return;
      }

      // Parse headers from textarea: key=value lines, skip blanks/comments
      const headersRaw = document.getElementById('expertGetHeaders').value;
      const headers = {};
      for (const line of headersRaw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf(': ');
        if (eq < 1) continue;
        headers[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 2);
      }

      // Open a unique reused tab, then inject the fetch call into it
      let tabId = null;
      const stored = await chrome.storage.session.get('expertGetTabId');
      const existingTabId = stored.expertGetTabId ?? null;
      if (existingTabId !== null) {
        try {
          await chrome.tabs.update(existingTabId, { url, active: true });
          tabId = existingTabId;
        } catch {
          // Tab was closed — fall through to create a new one
        }
      }
      if (tabId === null) {
        const tab = await chrome.tabs.create({ url, active: true });
        tabId = tab.id;
        await chrome.storage.session.set({ expertGetTabId: tabId });
      }

      // Wait for the tab to finish loading (or reach a stable state)
      await new Promise(resolve => {
        function listener(tabId2, info) {
          if (tabId2 === tabId && info.status === 'complete') {
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
          }
        }
        chrome.tabs.onUpdated.addListener(listener);
        // Safety timeout in case tab never fires 'complete' (e.g. auth redirect)
        setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); resolve(); }, 8000);
      });

      // Inject the fetch + render into the tab
      const headersForScript = headers;
      chrome.scripting.executeScript({
        target: { tabId },
        func: async (targetUrl, requestHeaders) => {
          try {
            const resp = await fetch(targetUrl, {
              method: 'GET',
              credentials: 'include',
              headers: requestHeaders,
            });
            const text = await resp.text();
            const status = `HTTP ${resp.status} ${resp.statusText}`;
            const respHeaders = [...resp.headers.entries()]
              .map(([k, v]) => `${k}: ${v}`).join('\n');
            document.open();
            document.write(`<!doctype html><html><head><meta charset="utf-8">
              <title>${status}</title>
              <style>
                body{font-family:monospace;margin:16px;background:#1e1e1e;color:#d4d4d4}
                #status{font-size:14px;font-weight:700;margin-bottom:8px;
                  color:${resp.ok ? '#4ec9b0' : '#f44747'}}
                details{margin-bottom:12px}
                summary{cursor:pointer;font-size:12px;color:#9cdcfe;margin-bottom:4px}
                pre{background:#252526;padding:12px;border-radius:4px;
                    overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:12px}
              </style></head><body>
              <div id="status">${status}</div>
              <details open><summary>Response Headers</summary><pre>${respHeaders.replace(/</g,'&lt;')}</pre></details>
              <details open><summary>Body</summary><pre>${text.replace(/</g,'&lt;')}</pre></details>
              </body></html>`);
            document.close();
          } catch (err) {
            document.open();
            document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Error</title>
              <style>body{font-family:monospace;margin:16px;background:#1e1e1e;color:#f44747}</style>
              </head><body><pre>${String(err).replace(/</g,'&lt;')}</pre></body></html>`);
            document.close();
          }
        },
        args: [url, headersForScript],
      }).catch(err => console.error('expertGet executeScript error:', err));
    });

    document.getElementById('componentRccBtn').addEventListener('click', async () => {
      const btn = document.getElementById('componentRccBtn');
      const component = document.getElementById('componentInput').value.trim();
      if (!component) {
        chrome.tabs.create({ url: 'https://rcc.mo.sap.corp/rccapp/#/calendar', active: false });
        ConverterUI.flashBtn(btn, 'Opened', 'kba-btn-opened');
        return;
      }

      ConverterUI.flashBtn(btn, 'Opened', 'kba-btn-opened');
      try {
        await AssistantUI._runRccFetch(component);
      } catch (err) {
        if (err?.message?.includes('Frame with ID') || err?.message?.includes('No tab with id')) return; // tab closed mid-flight — ignore
        console.error('RCC component fetch error:', err);
      }
    });

    // Listen for cancellation triggered by background.js when results tab is closed
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.type === 'iflows-cancel' && AssistantUI._cancelSignal) {
        AssistantUI._cancelSignal.cancelled = true;
      }
      if (request.type === 'iflows-pause' && AssistantUI._cancelSignal) {
        AssistantUI._cancelSignal.paused = true;
      }
      if (request.type === 'iflows-resume' && AssistantUI._cancelSignal) {
        AssistantUI._cancelSignal.paused = false;
      }

      // Fetch and decompress a .gz LJS file from the CPI tab on behalf of the results page.
      // The results page cannot fetch same-origin CPI URLs directly (no credentials).
      // DecompressionStream runs inside the CPI tab (Chrome native API, no library needed).
      if (request.type === 'msglog-fetch-gz') {
        const internalUrl = AssistantUI.inputUrl;
        if (!internalUrl) { sendResponse({ error: 'No tenant URL' }); return true; }
        const origin = new URL(internalUrl).origin;
        chrome.tabs.query({ url: origin + '/*' }).then(tabs => {
          if (!tabs.length) { sendResponse({ error: 'No CPI tab open' }); return; }
          chrome.scripting.executeScript({
            target: { tabId: tabs[0].id },
            func: async function fetchAndDecompressGz(fullUrl) {
              try {
                const resp = await fetch(fullUrl, { credentials: 'include' });
                if (!resp.ok) return { error: 'HTTP ' + resp.status };
                const text = await new Response(
                  resp.body.pipeThrough(new DecompressionStream('gzip'))
                ).text();
                return { text };
              } catch (err) {
                return { error: err.message ?? String(err) };
              }
            },
            args: [request.url],
          }).then(res => sendResponse(res?.[0]?.result ?? { error: 'No result' }))
            .catch(err => sendResponse({ error: err.message ?? String(err) }));
        });
        return true; // keep message channel open for async response
      }
    });

    document.getElementById('getAllIFlowsBtn').addEventListener('click', async () => {
      const btn = document.getElementById('getAllIFlowsBtn');
      const internalUrl = AssistantUI.inputUrl;  // capture at click time

      if (!internalUrl) {
        ConverterUI.flashBtn(btn, 'No tab!', 'kba-btn-denied');
        return;
      }

      // Re-click lock: stored value is an epoch deadline, not a boolean.
      // If deadline hasn't passed, a run is still in progress.
      const lockData = await chrome.storage.session.get('iFlowsFetchInProgress');
      const deadline = lockData.iFlowsFetchInProgress ?? 0;
      if (deadline > Date.now()) {
        // Flash the colour only — don't touch text or width (button already shows "Running...")
        btn.classList.add('kba-btn-denied');
        setTimeout(() => btn.classList.remove('kba-btn-denied'), 1500);
        return;
      }

      // Set lock with 2-minute hard ceiling (auto-expires on crash/hang)
      await chrome.storage.session.set({ iFlowsFetchInProgress: Date.now() + 120_000 });
      // Heartbeat: refresh the deadline every 30 s so a long-running fetch never expires mid-run
      const _heartbeat = setInterval(() => {
        chrome.storage.session.set({ iFlowsFetchInProgress: Date.now() + 120_000 });
      }, 30_000);

      // Create a cancel signal for this run
      AssistantUI._cancelSignal = { cancelled: false, paused: false };
      const signal = AssistantUI._cancelSignal;

      // Show running state manually (no flashBtn timer — finally block restores it)
      btn.style.minWidth = btn.offsetWidth + 'px';
      btn.textContent = 'Running...';
      btn.classList.add('kba-btn-opened');

      // Store tenantUrl now so the results tab can read it immediately on open
      await chrome.storage.session.set({ assistantTenantUrl: internalUrl });

      // Open (or focus) the results tab BEFORE fetching
      await AssistantUI._openOrFocusResultsTab();
      const tabData = await chrome.storage.session.get('iFlowsResultTabId');
      const resultsTabId = tabData.iFlowsResultTabId;

      // Wait until results.js has registered its message listener
      await AssistantUI._waitForResultsTab(resultsTabId);

      try {
        const iflows = await IFlowsFetcher.run(internalUrl, resultsTabId, signal, 5, AssistantUI.tenantProps?.dc ?? '', AssistantUI.tenantProps?.type ?? 'CPI');
        chrome.tabs.sendMessage(resultsTabId, { type: 'done', count: iflows.length }).catch(() => {});
        // Store full result for TSV/CSV export
        await chrome.storage.session.set({
          assistantResult: JSON.stringify({ type: 'iflows', data: iflows, tenantUrl: internalUrl })
        });
      } catch (err) {
        if (err.cancelled) return; // results tab was closed — just reset quietly (finally still runs)
        if (!err.message?.includes('No open CPI tab found'))
          console.error('iFlows fetch error:', err);
        chrome.tabs.sendMessage(resultsTabId, { type: 'error', message: err.message ?? String(err) }).catch(() => {});
        ConverterUI.flashBtn(btn, 'Error!', 'kba-btn-denied', 3000);
        const output = document.getElementById('assistantOutput');
        output.textContent = 'Error: ' + (err.message ?? String(err));
        output.style.display = '';
      } finally {
        clearInterval(_heartbeat);
        AssistantUI._cancelSignal = null;
        await chrome.storage.session.remove('iFlowsFetchInProgress');
        btn.style.minWidth = '';
        btn.classList.remove('kba-btn-opened', 'kba-btn-denied');
        btn.textContent = 'Get All Deployed iFlows';
      }
    });

    (function initTimeSelects() {
      const now = new Date();
      const curH = now.getHours();
      const curM = now.getMinutes();
      document.getElementById('ljsFromDate').value = now.toLocaleDateString('en-CA'); // YYYY-MM-DD

      function centerSelected(sel) {
        const optH = sel.scrollHeight / sel.options.length;
        sel.scrollTop = Math.max(0, (sel.selectedIndex - 3) * optH);
      }

      function buildSelect(sel, total, current) {
        sel.innerHTML = '';
        for (let v = 0; v < total; v++) {
          const opt = document.createElement('option');
          opt.value = v;
          opt.textContent = String(v).padStart(2, '0');
          if (v === current) opt.selected = true;
          sel.appendChild(opt);
        }
        centerSelected(sel);
      }

      const hourSel = document.getElementById('ljsFromHour');
      const minSel  = document.getElementById('ljsFromMin');
      const winSel  = document.getElementById('ljsWinMinute');
      buildSelect(hourSel, 24, curH);
      buildSelect(minSel,  60, curM);
      // Window: 1–10, then 15,20,...,60, then 120, 240; default 5
      const winValues = [...Array.from({length: 10}, (_, i) => i + 1), ...Array.from({length: 10}, (_, i) => (i + 3) * 5), 120, 240];
      for (const v of winValues) {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = v;
        if (v === 5) opt.selected = true;
        winSel.appendChild(opt);
      }
      centerSelected(winSel);
      hourSel.addEventListener('change', () => centerSelected(hourSel));
      minSel.addEventListener('change',  () => centerSelected(minSel));
      winSel.addEventListener('change',  () => centerSelected(winSel));

      // UTC toggle: when checked, repopulate date/time inputs with current UTC values
      function updateTzHint(isUtc) {
        const hint = document.getElementById('ljsTzHint');
        if (!hint) return;
        if (isUtc) {
          const off = -new Date().getTimezoneOffset();
          const sign = off >= 0 ? '+' : '-';
          const h = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
          const m = String(Math.abs(off) % 60).padStart(2, '0');
          hint.textContent = `Local = UTC${sign}${h}:${m}`;
        } else {
          hint.textContent = '';
        }
      }
      document.getElementById('ljsUtcToggle').addEventListener('change', function () {
        const n = new Date();
        if (this.checked) {
          document.getElementById('ljsFromDate').value =
            n.getUTCFullYear() + '-' +
            String(n.getUTCMonth() + 1).padStart(2, '0') + '-' +
            String(n.getUTCDate()).padStart(2, '0');
          buildSelect(hourSel, 24, n.getUTCHours());
          buildSelect(minSel,  60, n.getUTCMinutes());
        } else {
          document.getElementById('ljsFromDate').value = n.toLocaleDateString('en-CA');
          buildSelect(hourSel, 24, n.getHours());
          buildSelect(minSel,  60, n.getMinutes());
        }
        updateTzHint(this.checked);
      });
    })();

    document.getElementById('getLjsBtn').addEventListener('click', async () => {
      const btn = document.getElementById('getLjsBtn');
      const internalUrl = AssistantUI.inputUrl;

      if (!internalUrl) { ConverterUI.flashBtn(btn, 'No tab!', 'kba-btn-denied'); return; }

      const fromDate = document.getElementById('ljsFromDate').value;
      if (!fromDate) { ConverterUI.flashBtn(btn, 'Set date!', 'kba-btn-denied'); return; }
      const hh = document.getElementById('ljsFromHour').value;
      const mm = document.getElementById('ljsFromMin').value;

      const winMinute = Math.min(60, Math.max(1, parseInt(document.getElementById('ljsWinMinute').value, 10) || 0));
      const winMs     = winMinute * 60_000;
      if (winMs <= 0) {
        ConverterUI.flashBtn(btn, 'Bad window!', 'kba-btn-denied'); return;
      }

      const isUtc  = document.getElementById('ljsUtcToggle').checked;
      const fromTime = isUtc
        ? new Date(Date.UTC(
            +fromDate.slice(0,4), +fromDate.slice(5,7) - 1, +fromDate.slice(8,10),
            +hh, +mm, 0))
        : new Date(fromDate + 'T' + String(+hh).padStart(2,'0') + ':' + String(+mm).padStart(2,'0') + ':00');  // local time → UTC via Date parsing
      const toTime   = new Date(fromTime.getTime() + winMs);
      const env      = AssistantUI.tenantProps?.env ?? 'CF';

      // Shared re-click lock with iFlows button
      const lockData = await chrome.storage.session.get('iFlowsFetchInProgress');
      if ((lockData.iFlowsFetchInProgress ?? 0) > Date.now()) {
        btn.classList.add('kba-btn-denied');
        setTimeout(() => btn.classList.remove('kba-btn-denied'), 1500);
        return;
      }

      await chrome.storage.session.set({ iFlowsFetchInProgress: Date.now() + 120_000 });
      const _heartbeat = setInterval(() => {
        chrome.storage.session.set({ iFlowsFetchInProgress: Date.now() + 120_000 });
      }, 30_000);

      AssistantUI._cancelSignal = { cancelled: false, paused: false };
      const signal = AssistantUI._cancelSignal;

      btn.style.minWidth = btn.offsetWidth + 'px';
      btn.textContent = 'Running...';
      btn.classList.add('kba-btn-opened');

      await chrome.storage.session.set({ assistantTenantUrl: internalUrl });
      await AssistantUI._openOrFocusResultsTab();
      const tabData = await chrome.storage.session.get('iFlowsResultTabId');
      const resultsTabId = tabData.iFlowsResultTabId;
      await AssistantUI._waitForResultsTab(resultsTabId);

      try {
        await LjsFetcher.run(internalUrl, fromTime, toTime, resultsTabId, signal, env, null, '', AssistantUI.tenantProps?.dc ?? '', AssistantUI.tenantProps?.type ?? 'CPI', null, AssistantUI.tenantProps?.subdomain ?? '', AssistantUI.inspectData?.cloudLoggingUrl ?? '');
        chrome.tabs.sendMessage(resultsTabId, { type: 'done' }).catch(() => {});
      } catch (err) {
        if (err.cancelled) return;
        if (!err.message?.includes('No open CPI tab found') && !err.message?.includes('Session timeout'))
          console.error('LJS fetch error:', err);
        chrome.tabs.sendMessage(resultsTabId, { type: 'error', message: err.message ?? String(err) }).catch(() => {});
        ConverterUI.flashBtn(btn, 'Error!', 'kba-btn-denied', 3000);
      } finally {
        clearInterval(_heartbeat);
        AssistantUI._cancelSignal = null;
        await chrome.storage.session.remove('iFlowsFetchInProgress');
        btn.style.minWidth = '';
        btn.classList.remove('kba-btn-opened', 'kba-btn-denied');
        btn.textContent = 'Get LJS Trace';
      }
    });

    // ── Kibana origin helpers ────────────────────────────────────────────────
    function kibanaNeoDomain(dc) {
      if (dc === 'EU2 Canary') return 'https://logsearch.int.sap.eu2.hana.ondemand.com';
      if (dc === 'CN1')        return 'https://logsearch.int.cn1.platform.sapcloud.cn';
      if (dc === 'EU1')        return 'https://logsearch.int.hana.ondemand.com';
      return `https://logsearch.int.${dc.toLowerCase()}.hana.ondemand.com`;
    }
    function kibanaCfDomain(dc) {
      if (dc === 'CN40') return 'https://logs.cf.cn40.platform.sapcloud.cn';
      return `https://logs.cf.${dc.toLowerCase()}.hana.ondemand.com`;
    }

    // ── Kibana CF ────────────────────────────────────────────────────────────
    document.getElementById('kibanaCloudBtn').addEventListener('click', async () => {
      const KIBANA_CF_ORIGIN = kibanaCfDomain(AssistantUI.tenantProps?.dc ?? '');
      const sub = AssistantUI.tenantProps?.subdomain ?? '';
      const KIBANA_CF_PATH   = `/app/data-explorer/discover#?_a=(discover:(columns:!(component_name,response_status,method,request_host,request,msg,component_instance),isDirty:!t,sort:!()),metadata:(indexPattern:'logstash-*',view:discover))&_g=(filters:!(('$state':(store:globalState),meta:(alias:!n,disabled:!f,index:'logstash-*',key:service_instance_name,negate:!f,params:(query:it-logs.${sub}),type:phrase),query:(match_phrase:(service_instance_name:it-logs.${sub}))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:'logstash-*',key:response_status,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_status:401))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:'logstash-*',key:query,negate:!f,type:custom,value:'%7B%22wildcard%22:%7B%22request%22:%7B%22value%22:%22%2Fhttp*%22%7D%7D%7D'),query:(wildcard:(request:(value:'%2Fhttp*'))))),refreshInterval:(pause:!t,value:0),time:(from:now-15m,to:now-1s))&_q=(filters:!(),query:(language:kuery,query:''))`;

      const tab = await chrome.tabs.create({ url: KIBANA_CF_ORIGIN + '/' });

      // Auth flow: handle SSO redirect(s) before reaching the Kibana landing page.
      // Once "SAP Application Logging Service" is visible, auth is complete.
      // Steps may include: IDP selector → 2FA (user action) → landing page.
      const authDeadline = Date.now() + 30_000; // deadline only for auto-click steps
      await waitForTabLoad(tab.id, 60_000);

      authLoop: while (true) {
        // Verify tab is still open
        try { await chrome.tabs.get(tab.id); } catch { break; }

        let pageAction = 'unknown';
        try {
          const res = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: kibanaAuthStep
          });
          pageAction = res?.[0]?.result ?? 'unknown';
        } catch {
          // Tab is on a restricted domain (e.g. accounts.sap.com during 2FA) —
          // treat as '2fa' and let the poll loop below handle it.
          pageAction = '2fa';
        }

        if (pageAction === 'authenticated') {
          break; // ready to navigate to Discover
        } else if (pageAction === '2fa') {
          // 2FA page is on accounts.sap.com — outside host_permissions, so executeScript
          // will throw for as long as the user is on that page. Poll until it stops throwing
          // (tab navigated back to an accessible page) or text no longer contains 2FA.
          const twoFaDeadline = Date.now() + 5 * 60_000;
          while (Date.now() < twoFaDeadline) {
            await new Promise(r => setTimeout(r, 2_000));
            try {
              const r2 = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: () => (document.body.innerText ?? '').includes('Two-Factor Authentication')
              });
              // executeScript succeeded — tab is on an accessible page again
              const stillOn2fa = r2?.[0]?.result ?? false;
              if (!stillOn2fa) { await waitForTabLoad(tab.id, 30_000); break; }
            } catch {
              // Still on accounts.sap.com (restricted) — keep waiting
            }
          }
        } else if (pageAction === 'clicked-default-idp' || pageAction === 'clicked-sap-ids') {
          // Wait for the navigation triggered by the click
          await waitForTabLoad(tab.id, 60_000);
        } else {
          // Unknown page — bail out if past deadline, otherwise retry shortly
          if (Date.now() > authDeadline) break;
          await new Promise(r => setTimeout(r, 1_500));
        }
      }

      // Auth complete (or gave up) — navigate to Discover in the same tab
      chrome.tabs.update(tab.id, { url: KIBANA_CF_ORIGIN + KIBANA_CF_PATH }).catch(() => {});
    });

    // ── CF LB Logs ───────────────────────────────────────────────────────────
    document.getElementById('cfLbLogsBtn').addEventListener('click', function () {
      ConverterUI.openURL('https://ops2go.internal.cfapps.eu12.hana.ondemand.com/compact/centrallandscapes');
      ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
    });

    // ── Kibana NEO ───────────────────────────────────────────────────────────
    document.getElementById('kibanaNeoBtn').addEventListener('click', async () => {
      const KIBANA_NEO_ORIGIN = kibanaNeoDomain(AssistantUI.tenantProps?.dc ?? '');
      const sub = AssistantUI.tenantProps?.subdomain ?? '';
      const KIBANA_NEO_PATH   = `/kibana/app/data-explorer/discover#?_a=(discover:(columns:!(application,response_code,request_method,request_host,request_path,message,process_id),isDirty:!f,sort:!()),metadata:(indexPattern:logstash,view:discover))&_g=(filters:!(),refreshInterval:(pause:!t,value:0),time:(from:now-15m,to:now-1s))&_q=(filters:!(('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:application,negate:!f,params:(query:${sub}tmn),type:phrase),query:(match_phrase:(application:${sub}tmn))),('$state':(store:appState),meta:(alias:!n,disabled:!f,index:logstash,key:application,negate:!f,params:(query:${sub}iflmap),type:phrase),query:(match_phrase:(application:${sub}iflmap))),('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:response_code,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_code:401))),('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:query,negate:!f,type:custom,value:'%7B"wildcard":%7B"request_path":%7B"value":"%2Fhttp*"%7D%7D%7D'),query:(wildcard:(request_path:(value:'%2Fhttp*'))))),query:(language:kuery,query:''))`;

      const tab = await chrome.tabs.create({ url: KIBANA_NEO_ORIGIN + '/' });
      await waitForTabLoad(tab.id);

      // Click "Confirm" if "EU Access Confirmation" page is shown
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const hasConfirmation = document.body.innerText.includes('EU Access Confirmation');
          if (hasConfirmation) {
            const btn = [...document.querySelectorAll('button,input[type="submit"]')]
              .find(el => el.textContent.trim() === 'Confirm' || el.value === 'Confirm');
            if (btn) btn.click();
          }
        }
      }).catch(() => {});

      // Wait until Kibana is ready (redirects to /kibana/app/discover after auth), max 3 min
      await waitForTabUrl(tab.id, '/kibana/app/discover', 180_000);

      // Navigate to Discover with pre-configured columns and filters
      chrome.tabs.update(tab.id, { url: KIBANA_NEO_ORIGIN + KIBANA_NEO_PATH }).catch(() => {});
    });

    // ── Cloud Logging ─────────────────────────────────────────────────────────
    document.getElementById('cloudLoggingBtn').addEventListener('click', async function () {
      const rawUrl = AssistantUI.inspectData?.cloudLoggingUrl;
      if (!rawUrl) return;
      const sub = AssistantUI.tenantProps?.subdomain ?? '';
      const clOrigin = new URL(rawUrl).origin;
      const clPath = `/app/data-explorer/discover#?_a=(discover:(columns:!(app_name,response_status,method,request_host,request,msg,component_instance),isDirty:!t,sort:!()),metadata:(indexPattern:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,view:discover))&_g=(filters:!(('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:app_name,negate:!f,params:(query:it),type:phrase),query:(match_phrase:(app_name:it))),('$state':(store:globalState),meta:(alias:!n,disabled:!f,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:app_name,negate:!f,params:(query:itw-${sub}),type:phrase),query:(match_phrase:(app_name:itw-${sub}))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:response_status,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_status:401))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:request,negate:!f,params:(query:%2Fhttp),type:phrase),query:(match_phrase:(request:%2Fhttp)))),refreshInterval:(pause:!t,value:0),time:(from:now-15m,to:now-1s))&_q=(filters:!(),query:(language:kuery,query:''))`;

      const tab = await chrome.tabs.create({ url: clOrigin + clPath });
      ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');

      // Poll for the "Select your tenant" Confirm modal (cold start only).
      // On warm start the modal never appears — poll runs until deadline then exits.
      // Two-cycle confirm: first detection sets `seenModal`; actual click happens on the
      // NEXT cycle to ensure React has finished attaching event handlers to the button.
      const deadline = Date.now() + 3 * 60_000;
      let seenModal = false;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1_500));
        try { await chrome.tabs.get(tab.id); } catch { break; } // tab closed

        try {
          if (seenModal) {
            // Second cycle: click the Confirm button
            const clickRes = await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              func: function cloudLoggingDoConfirm() {
                const btn = document.querySelector('button[data-test-subj="confirm"]');
                if (!btn) return 'modal-gone';
                btn.click();
                return 'clicked';
              }
            });
            const clickResult = clickRes?.[0]?.result;
            if (clickResult === 'modal-gone') {
              // Modal already dismissed (app moved on) — navigate to desired path
              chrome.tabs.update(tab.id, { url: clOrigin + clPath }).catch(() => {});
              break;
            }
            // Clicked — wait for post-confirm navigation away from /app/dashboards, then rewrite
            const redirectDeadline = Date.now() + 15_000;
            while (Date.now() < redirectDeadline) {
              await new Promise(r => setTimeout(r, 300));
              const t = await chrome.tabs.get(tab.id).catch(() => null);
              if (!t) break;
              if (t.url && !t.url.startsWith(clOrigin + clPath)) {
                chrome.tabs.update(tab.id, { url: clOrigin + clPath }).catch(() => {});
                break;
              }
            }
            break;
          }

          // First cycle: detect modal — both button and tenant label must be present
          const detectRes = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: function cloudLoggingDetectModal() {
              const confirmBtn = document.querySelector('button[data-test-subj="confirm"]');
              if (confirmBtn && document.querySelector('label[for="global"]')) return 'ready-to-confirm';
              return 'unknown';
            }
          });
          if (detectRes?.[0]?.result === 'ready-to-confirm') {
            seenModal = true; // will click on the next poll cycle
          }
        } catch { /* restricted domain (MS 2FA) or mid-navigation — keep polling */ }
      }
    });

    // ── Dynatrace ─────────────────────────────────────────────────────────────
    document.getElementById('dynatraceBtn').addEventListener('click', function () {
      const url = AssistantUI.inspectData?.dynatraceUrl;
      if (url) { ConverterUI.openURL(url); ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened'); }
    });

    document.getElementById('getMsgLogsBtn').addEventListener('click', async () => {
      const btn = document.getElementById('getMsgLogsBtn');
      const msgId = document.getElementById('msgIdInput').value.trim();
      if (!msgId) { ConverterUI.flashBtn(btn, 'No input!', 'kba-btn-denied'); return; }

      const internalUrl = AssistantUI.inputUrl;
      if (!internalUrl) { ConverterUI.flashBtn(btn, 'No tab!', 'kba-btn-denied'); return; }

      // Save this message ID against the tenant immediately (convenience recall on next selection)
      const _msglogOrigin = new URL(internalUrl).origin;
      AssistantUI._recordMsgId(_msglogOrigin, msgId);

      await chrome.storage.session.set({ assistantTenantUrl: internalUrl });

      await AssistantUI._openOrFocusResultsTab();
      const tabData = await chrome.storage.session.get('iFlowsResultTabId');
      const resultsTabId = tabData.iFlowsResultTabId;
      await AssistantUI._waitForResultsTab(resultsTabId);

      // Send msglog-start immediately so results tab resets and shows "Fetching..."
      chrome.tabs.sendMessage(resultsTabId, {
        type: 'msglog-start',
        msgId,
        subdomain: AssistantUI.tenantProps?.subdomain ?? '',
        dc: AssistantUI.tenantProps?.dc ?? '',
      }).catch(() => {});

      btn.style.minWidth = btn.offsetWidth + 'px';
      btn.textContent = 'Running...';
      btn.classList.add('kba-btn-opened');

      try {
        await MsgLogFetcher.run(internalUrl, msgId, resultsTabId, AssistantUI.tenantProps?.type ?? 'CPI', AssistantUI.tenantProps?.env ?? 'CF', null, AssistantUI.tenantProps?.dc ?? '', AssistantUI.tenantProps?.subdomain ?? '', AssistantUI.inspectData?.cloudLoggingUrl ?? '');
      } catch (err) {
        if (!err.message?.includes('No open CPI tab found') && !err.message?.includes('Session timeout'))
          console.warn('MsgLog fetch error:', err);
        chrome.tabs.sendMessage(resultsTabId, { type: 'error', message: err.message ?? String(err) }).catch(() => {});
      } finally {
        btn.style.minWidth = '';
        btn.classList.remove('kba-btn-opened', 'kba-btn-denied');
        btn.textContent = 'Get Message Logs';
      }
    });

  },

  async _populateTabSelect(restoreSelection = false) {
    const select = document.getElementById('tabUrlSelect');
    const currentValue = select.value; // remember before rebuilding
    const tabs = await chrome.tabs.query({});
    const seen = new Set();
    const placeholder = new Option('---- Select a CPI / iSuite tab here ----', '');
    placeholder.disabled = true;
    const options = [placeholder];
    tabs.forEach(tab => {
      if (!tab.url) return;
      let parsed;
      try { parsed = new URL(tab.url); } catch { return; }
      const h = parsed.hostname;
      if (parsed.protocol !== 'https:') return;
      if (!h.endsWith('.hana.ondemand.com') && !h.endsWith('.platform.sapcloud.cn')) return;
      const isIntegrationSuite =
        /\.integrationsuite-[^.]+\.cfapps\./.test(h) ||
        h.includes('.integrationsuite.cfapps.');
      if (!isIntegrationSuite && !parsed.pathname.startsWith('/itspaces/')) return;
      const origin = `https://${h}`;
      if (seen.has(origin)) return;
      seen.add(origin);
      options.push(new Option(h, tab.url));
    });

    // Append history entries for tenants not currently in open tabs
    const histData = await chrome.storage.local.get('tenantHistory');
    const history = Array.isArray(histData.tenantHistory) ? histData.tenantHistory : [];
    const historyOptions = history.filter(e => !seen.has(e.origin));
    if (historyOptions.length > 0) {
      const sep = new Option('\u2500\u2500 Recent \u2500\u2500', '');
      sep.disabled = true;
      options.push(sep);
      for (const entry of historyOptions) {
        options.push(new Option(entry.label, '---history:' + entry.origin + '---'));
      }
    }

    options.push(new Option('\u2500\u2500 Manual Input of Subdomain & DC \u2500\u2500', '---manual---'));
    select.replaceChildren(...options);

    if (!restoreSelection) {
      // On focus refresh: keep the current selection if it still exists in the new list
      const stillExists = options.some(o => o.value === currentValue);
      select.value = stillExists ? currentValue : '';
      // No _onSelect() call — user hasn't changed anything
      return;
    }

    // Initial load: restore last saved origin
    const { lastTenantOrigin } = await chrome.storage.local.get('lastTenantOrigin');
    const validOptions = options.filter(o => o.value !== '' && !o.disabled);
    let chosen = null;
    if (lastTenantOrigin === '---manual---') {
      chosen = options.find(o => o.value === '---manual---') ?? null;
    } else if (lastTenantOrigin) {
      // Match live tab by origin
      chosen = validOptions.find(o => {
        if (o.value === '---manual---' || o.value.startsWith('---history:')) return false;
        try { return new URL(o.value).origin === lastTenantOrigin; } catch { return false; }
      }) ?? null;
      // Fall back to history entry
      if (!chosen) {
        chosen = validOptions.find(o => o.value === '---history:' + lastTenantOrigin + '---') ?? null;
      }
    }
    if (!chosen) chosen = validOptions.find(o => o.value !== '---manual---') ?? null;

    if (chosen) {
      select.value = chosen.value;
    } else {
      select.value = '';
    }
    this._onSelect();
  },

  _parseUrl(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    const h = parsed.hostname;
    const labels = h.split('.');

    // Type
    const type = parsed.pathname.startsWith('/itspaces/') ? 'CPI' : 'iSuite';

    // Env + DC
    let env, dc;
    if (h.endsWith('.cn40.apps.platform.sapcloud.cn')) {
      env = 'CF'; dc = 'CN40';
    } else if (h.endsWith('.cn20.apps.platform.sapcloud.cn')) {
      env = 'CF'; dc = 'CN20';
    } else if (h.endsWith('.cn1.platform.sapcloud.cn')) {
      env = 'NEO'; dc = 'CN1';
    } else if (h.endsWith('.int.sap.eu2.hana.ondemand.com')) {
      env = 'NEO'; dc = 'EU2 Canary';
    } else if (h.endsWith('.int.hana.ondemand.com')) {
      env = 'NEO'; dc = 'EU1';
    } else {
      // segment before .hana.ondemand.com
      const beforeHana = labels[labels.length - 4]; // e.g. eu1 / us1 / cf-eu10
      if (/^[a-z]{2}\d$/i.test(beforeHana)) {
        env = 'NEO'; dc = beforeHana.toUpperCase();
      } else {
        env = 'CF'; dc = beforeHana.toUpperCase();
      }
    }

    // Subdomain from 1st label
    const first = labels[0];
    let subdomain;
    if (env === 'NEO') {
      const dashTmn = first.match(/^(.+)-tmn$/);
      const inlineTmn = first.match(/^(.+?)tmn/);
      subdomain = (dashTmn ? dashTmn[1] : (inlineTmn ? inlineTmn[1] : first)).toLowerCase();
    } else {
      const cfCpi = first.match(/^(.+)--cpi[^-].*$/);
      subdomain = (cfCpi ? cfCpi[1] : first).toLowerCase();
    }

    return { type, env, dc, subdomain };
  },

  _onSelect() {
    const select = document.getElementById('tabUrlSelect');
    const url = select.value;

    if (url === '---manual---') {
      this.inputMode = 'manual';
      document.getElementById('manualInputRow').style.display = '';
      chrome.storage.local.get(['lastManualSubdomain', 'lastManualDc', 'lastManualTenantUrl', 'lastManualInspectData']).then(({ lastManualSubdomain, lastManualDc, lastManualTenantUrl, lastManualInspectData }) => {
        document.getElementById('manualSubdomain').value = lastManualSubdomain ?? '';
        document.getElementById('manualDc').value = lastManualDc ?? '';
        if (lastManualTenantUrl) {
          // Restore previous Inspect result without re-fetching
          const dcUpper = (lastManualDc ?? '').toUpperCase();
          const envDerived = /\d{2}$/.test(dcUpper) ? 'CF' : 'NEO';
          const parsedOrigin = new URL(lastManualTenantUrl).origin;
          this.inputUrl = lastManualTenantUrl;
          this.inspectData = lastManualInspectData ?? null;
          this.tenantProps = this._parseUrl(lastManualTenantUrl) ?? { subdomain: lastManualSubdomain ?? '', dc: dcUpper, env: envDerived, type: 'CPI' };
          this.tenantProps.env  = envDerived;
          this.tenantProps.type = 'CPI';
          const link = document.getElementById('assistantTenantUrl');
          link.textContent = parsedOrigin + '/itspaces';
          link.href = parsedOrigin + '/itspaces';
          document.getElementById('assistantTenantDisplay').style.display = '';
          const result = document.getElementById('inspectResult');
          result.className = 'inspect-result inspect-result-found';
          result.textContent = 'Tenant found from Inspect.';
          result.style.display = '';
          this._renderTenantDebug();
          this._renderActions();
          // Auto-fill last message ID for this tenant
          this._getLastMsgId(parsedOrigin).then(msgId => {
            document.getElementById('msgIdInput').value = msgId ?? '';
          });
        } else {
          this._onManualInput();
        }
      });
      return;
    }

    // ── History entry ─────────────────────────────────────────────────────────
    if (url.startsWith('---history:')) {
      const origin = url.slice('---history:'.length, -3); // strip prefix + trailing ---
      document.getElementById('manualInputRow').style.display = 'none';
      document.getElementById('launchTenantBtn').style.display = 'none';
      document.getElementById('inspectResult').style.display = 'none';
      chrome.storage.local.get('tenantHistory').then(({ tenantHistory }) => {
        const history = Array.isArray(tenantHistory) ? tenantHistory : [];
        const entry = history.find(e => e.origin === origin);
        if (!entry) return;
        this.inputMode = 'tab';
        this.inspectData = null;
        this.inputUrl = entry.internalUrl;
        this.tenantProps = this._parseUrl(entry.internalUrl) ?? { subdomain: entry.subdomain, dc: entry.dc, env: 'CF', type: 'CPI' };
        chrome.storage.local.set({ lastTenantOrigin: origin });
        const link = document.getElementById('assistantTenantUrl');
        const itspacesPath = this.tenantProps.type === 'CPI' ? '/itspaces' : '';
        link.textContent = origin + itspacesPath;
        link.href = origin + itspacesPath;
        document.getElementById('assistantTenantDisplay').style.display = '';
        this._renderTenantDebug();
        this._renderActions();
        // Auto-fill last message ID
        document.getElementById('msgIdInput').value = entry.lastMsgId ?? '';
        // Fire-and-forget Inspect
        this._fetchInspectData(entry.subdomain, entry.dc).then(data => {
          this.inspectData = data;
          this._renderTenantDebug();
          this._renderActions();
          if (data) {
            const result = document.getElementById('inspectResult');
            result.className = 'inspect-result inspect-result-found';
            result.textContent = 'Tenant found from Inspect.';
            result.style.display = '';
          }
        });
      });
      return;
    }

    document.getElementById('manualInputRow').style.display = 'none';
    document.getElementById('launchTenantBtn').style.display = 'none';
    document.getElementById('inspectResult').style.display = 'none';
    this.inputMode = 'tab';
    this.inspectData = null;
    this.inputUrl = url || null;
    this.tenantProps = url ? this._parseUrl(url) : null;
    if (url) {
      const origin = new URL(url).origin;
      chrome.storage.local.set({ lastTenantOrigin: origin });
      // Record in history and auto-fill last message ID
      const { subdomain, dc } = this.tenantProps ?? {};
      this._recordTenantHistory(origin, url, new URL(url).hostname, subdomain ?? '', dc ?? '');
      this._getLastMsgId(origin).then(msgId => {
        document.getElementById('msgIdInput').value = msgId ?? '';
      });
    }
    const display = document.getElementById('assistantTenantDisplay');
    if (!url) {
      display.style.display = 'none';
      this._renderTenantDebug();
      return;
    }
    const origin = `https://${new URL(url).hostname}`;
    const itspacesPath = this.tenantProps.type === 'CPI' ? '/itspaces' : '';
    const link = document.getElementById('assistantTenantUrl');
    link.textContent = origin + itspacesPath;
    link.href = origin + itspacesPath;
    display.style.display = '';
    this._renderTenantDebug();
    this._renderActions();

    // Fire-and-forget Inspect to populate extra debug fields
    const { subdomain, dc } = this.tenantProps;
    this._fetchInspectData(subdomain, dc).then(data => {
      this.inspectData = data; // null if failed — rows will show '—'
      this._renderTenantDebug();
      this._renderActions();
      if (data) {
        const result = document.getElementById('inspectResult');
        result.className = 'inspect-result inspect-result-found';
        result.textContent = 'Tenant found from Inspect.';
        result.style.display = '';
      }
    });
  },

  _onManualInput() {
    const sub = document.getElementById('manualSubdomain').value.trim();
    const dc  = document.getElementById('manualDc').value.trim();
    const inspectResult = document.getElementById('inspectResult');
    inspectResult.style.display = 'none';
    document.getElementById('assistantTenantDisplay').style.display = 'none';
    document.getElementById('launchTenantBtn').style.display = 'none';
    this.inputUrl = null;
    this.tenantProps = null;
    this.inspectData = null;
    if (sub && dc) {
      chrome.storage.local.set({ lastManualSubdomain: sub, lastManualDc: dc, lastTenantOrigin: '---manual---' });
      chrome.storage.local.remove(['lastManualTenantUrl', 'lastManualInspectData']);
    }
    this._renderTenantDebug();
    this._renderActions();
  },

  // Fetches Inspect data for a given subdomain + DC (already-uppercase).
  // Returns the inspectData object on success, or null on any failure.
  // Does not touch any UI.
  async _fetchInspectData(sub, dc) {
    const url = `https://inspect.ci.only.sap/api/rest/tenants/search/findByQuery?size=25&query=${encodeURIComponent(sub)}%20landscape%3A${encodeURIComponent(dc.toLowerCase())}`;
    try {
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) return null;
      const json = await resp.json();
      if (json?.page?.totalElements !== 1) return null;
      const t = json._embedded?.tenants?.[0];
      if (!t?.tenantAccessUrl) return null;
      return {
        subaccount:      t.consumerAcc                     ?? null,
        customer:        t.customerName                    ?? null,
        customerId:      t.customerId                      ?? null,
        runtimeVersion:  t.softwareVersion                 ?? null,
        jdkVersion:      t.runtimeVersion                  ?? null,
        cockpitUrl:      t.cockpitUrl                      ?? null,
        cloudLoggingUrl: t.cluster?.cloudLoggingServiceUrl ?? null,
        dynatraceUrl:    t.cluster?.dynatraceUrl            ?? null,
        tenantType:      t.cluster?.type                   ?? null,
        systemId:        t.cluster?.systemId               ?? null,
        _tenantAccessUrl: t.tenantAccessUrl,
      };
    } catch {
      return null;
    }
  },

  async _onInspect() {
    const sub = document.getElementById('manualSubdomain').value.trim();
    const dc  = document.getElementById('manualDc').value.trim();
    const btn = document.getElementById('inspectBtn');
    const result = document.getElementById('inspectResult');

    if (!sub || !dc) {
      ConverterUI.flashBtn(btn, 'Fill fields!', 'kba-btn-denied');
      return;
    }

    ConverterUI.flashBtn(btn, 'Fetching...', 'kba-btn-opened');
    result.style.display = 'none';

    // Derive env from DC: trailing 1 digit = NEO, 2 digits = CF
    const dcUpper = dc.toUpperCase();
    const envDerived = /\d{2}$/.test(dcUpper) ? 'CF' : 'NEO';

    try {
      // Check not-found separately so we can show the count
      const checkUrl = `https://inspect.ci.only.sap/api/rest/tenants/search/findByQuery?size=25&query=${encodeURIComponent(sub)}%20landscape%3A${encodeURIComponent(dc.toLowerCase())}`;
      const checkResp = await fetch(checkUrl, { credentials: 'include' });
      if (!checkResp.ok) throw new Error(`HTTP ${checkResp.status}`);
      const checkJson = await checkResp.json();
      if (checkJson?.page?.totalElements !== 1) {
        result.className = 'inspect-result inspect-result-notfound';
        result.textContent = `Not found (${checkJson?.page?.totalElements ?? 0} results).`;
        result.style.display = '';
        return;
      }

      const data = await this._fetchInspectData(sub, dc);
      if (!data) throw new Error('tenantAccessUrl missing in response');

      const tenantUrl = data._tenantAccessUrl;
      this.inspectData = data;

      // Use the URL to populate the manual mode tenant display
      const parsedOrigin = new URL(tenantUrl).origin;
      this.inputUrl = tenantUrl;
      this.tenantProps = this._parseUrl(tenantUrl) ?? { subdomain: sub, dc: dcUpper, env: envDerived, type: 'CPI' };
      // Override env/type for manual mode (always CPI, env from DC rule)
      this.tenantProps.env  = envDerived;
      this.tenantProps.type = 'CPI';
      const link = document.getElementById('assistantTenantUrl');
      link.textContent = parsedOrigin + '/itspaces';
      link.href = parsedOrigin + '/itspaces';
      document.getElementById('assistantTenantDisplay').style.display = '';
      document.getElementById('launchTenantBtn').style.display = 'none';
      this._renderTenantDebug();
      this._renderActions();

      result.className = 'inspect-result inspect-result-found';
      result.textContent = 'Tenant found from Inspect.';
      result.style.display = '';
      chrome.storage.local.set({ lastManualTenantUrl: tenantUrl, lastManualInspectData: this.inspectData });
      // Record in history so this tenant appears in the dropdown even when not open
      const { subdomain: parsedSub, dc: parsedDc } = this.tenantProps;
      this._recordTenantHistory(parsedOrigin, tenantUrl, new URL(tenantUrl).hostname, parsedSub ?? sub, parsedDc ?? dcUpper);
      // Auto-fill last message ID for this tenant
      this._getLastMsgId(parsedOrigin).then(msgId => {
        document.getElementById('msgIdInput').value = msgId ?? '';
      });

    } catch (err) {
      result.className = 'inspect-result inspect-result-error';
      result.textContent = `Error: ${err.message}`;
      result.style.display = '';
    }
  },

  _renderActions() {
    const el = document.getElementById('assistantActions');
    if (!el) return;
    const p = this.tenantProps;
    const showCpi   = p && p.subdomain && p.dc && p.env && p.type === 'CPI';
    const showSuite = p && p.subdomain && p.dc && p.env && p.type === 'iSuite';
    const show      = showCpi || showSuite;
    el.style.display = show ? '' : 'none';
    document.getElementById('ljsTimeRow').style.display  = show ? '' : 'none';
    document.getElementById('kibanaRow').style.display   = show ? '' : 'none';
    document.getElementById('msgLogsRow').style.display  = show ? '' : 'none';
    ['actionSep1','actionSep2','actionSep3'].forEach(id => {
      const sep = document.getElementById(id);
      if (sep) sep.style.display = show ? '' : 'none';
    });
    // Show only the Kibana button matching the current env
    if (show) {
      const isNeo = p.env === 'NEO';
      document.getElementById('kibanaCloudBtn').style.display = isNeo ? 'none' : '';
      document.getElementById('cfLbLogsBtn').style.display    = isNeo ? 'none' : '';
      document.getElementById('kibanaNeoBtn').style.display   = isNeo ? '' : 'none';

      // Cloud Logging + Dynatrace: CF only; shown always, disabled if Inspect returned no URL
      const clBtn = document.getElementById('cloudLoggingBtn');
      const dtBtn = document.getElementById('dynatraceBtn');
      clBtn.style.display = isNeo ? 'none' : '';
      dtBtn.style.display = isNeo ? 'none' : '';
      if (!isNeo) {
        const hasClUrl = !!this.inspectData?.cloudLoggingUrl;
        const hasDtUrl = !!this.inspectData?.dynatraceUrl;
        clBtn.disabled = !hasClUrl;
        clBtn.classList.toggle('kba-btn-disabled', !hasClUrl);
        dtBtn.disabled = !hasDtUrl;
        dtBtn.classList.toggle('kba-btn-disabled', !hasDtUrl);
      }
    }
    if (!show) {
      document.getElementById('assistantOutput').style.display = 'none';
    }
  },

  _renderTenantDebug() {
    const el = document.getElementById('assistantDebugVars');
    if (!el) return;
    const expert = document.getElementById('testModeToggle')?.checked;
    if (!expert || !this.tenantProps) {
      el.style.display = 'none';
      return;
    }
    const { type, env, dc, subdomain } = this.tenantProps;
    const isManual = this.inputMode === 'manual';
    const d = this.inspectData; // null unless Inspect succeeded

    const row = (k, v) =>
      `<div class="debug-row"><span class="debug-key">${k}</span><span class="debug-value">${v ?? '—'}</span></div>`;

    let html = '';
    html += row('Mode',      isManual ? 'Manual Input' : 'Tab Selection');
    html += row('Subdomain', subdomain);
    html += row('DC',        dc);
    html += row('Env',       env);
    html += row('Type',      type);
    if (d) {
      html += row('Subaccount',        d.subaccount);
      html += row('Customer',          d.customer);
      html += row('Customer ID',       d.customerId);
      html += row('Runtime Version',   d.runtimeVersion);
      html += row(env === 'NEO' ? 'Karaf Runtime' : 'JDK Version', d.jdkVersion);
      html += row('Provider Account',  d.cockpitUrl);
      html += row('Tenant Type',       d.tenantType);
      html += row('System ID',         d.systemId);
    }
    el.innerHTML = html;
    el.style.display = '';
  },

  _renderExpertGet() {
    const expert = document.getElementById('testModeToggle')?.checked;
    const el = document.getElementById('expertGetSection');
    if (el) el.style.display = expert ? '' : 'none';
  },

  async _waitForResultsTab(tabId, maxMs = 3000) {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      try {
        const resp = await chrome.tabs.sendMessage(tabId, { type: 'ping' });
        if (resp?.ready) return;
      } catch { /* not ready yet */ }
      await new Promise(r => setTimeout(r, 100));
    }
    // Timed out — proceed anyway; messages will be silently dropped if tab isn't ready
  },

  async _openOrFocusResultsTab() {
    const stored = await chrome.storage.session.get('iFlowsResultTabId');
    const existingTabId = stored.iFlowsResultTabId ?? null;
    if (existingTabId !== null) {
      try {
        await chrome.tabs.update(existingTabId, { active: true });
        return;
      } catch {
        // Tab was closed — fall through to create a new one
      }
    }
    const newTab = await chrome.tabs.create({
      url: chrome.runtime.getURL('results.html'),
      active: true
    });
    await chrome.storage.session.set({ iFlowsResultTabId: newTab.id });
  },

  // ── Tenant history helpers ─────────────────────────────────────────────────

  // Upserts the given tenant at the front of tenantHistory (max 5 entries).
  // origin: scheme+host (no path). internalUrl: full URL stored for later use.
  async _recordTenantHistory(origin, internalUrl, label, subdomain, dc) {
    const data = await chrome.storage.local.get('tenantHistory');
    let history = Array.isArray(data.tenantHistory) ? data.tenantHistory : [];
    // Remove existing entry with same origin (will be re-inserted at front)
    history = history.filter(e => e.origin !== origin);
    // Preserve lastMsgId from previous entry if it exists
    const prev = data.tenantHistory?.find(e => e.origin === origin);
    history.unshift({ origin, internalUrl, label, subdomain, dc, lastMsgId: prev?.lastMsgId ?? null });
    if (history.length > 5) history = history.slice(0, 5);
    await chrome.storage.local.set({ tenantHistory: history });
  },

  // Updates the lastMsgId for the tenant matching origin.
  async _recordMsgId(origin, msgId) {
    if (!origin || !msgId) return;
    const data = await chrome.storage.local.get('tenantHistory');
    const history = Array.isArray(data.tenantHistory) ? data.tenantHistory : [];
    const entry = history.find(e => e.origin === origin);
    if (entry) {
      entry.lastMsgId = msgId;
      await chrome.storage.local.set({ tenantHistory: history });
    }
  },

  // Returns the lastMsgId for the tenant matching origin, or null.
  async _getLastMsgId(origin) {
    if (!origin) return null;
    const data = await chrome.storage.local.get('tenantHistory');
    const history = Array.isArray(data.tenantHistory) ? data.tenantHistory : [];
    return history.find(e => e.origin === origin)?.lastMsgId ?? null;
  },

  async _runRccFetch(component) {
    // Always open a fresh tab — each button click owns its own tab
    const tab = await chrome.tabs.create({ url: 'https://rcc.mo.sap.corp/rccapp/#/calendar', active: false });
    const rccTabId = tab.id;

    // Wait for RCC tab to finish loading
    await new Promise(resolve => {
      function listener(tabId, info) {
        if (tabId === rccTabId && info.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }
      chrome.tabs.onUpdated.addListener(listener);
      setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); resolve(); }, 8000);
    });

    // Inject fetch into RCC tab (runs in rcc.mo.sap.corp origin — bypasses server Referer check)
    const results = await chrome.scripting.executeScript({
      target: { tabId: rccTabId },
      func: async (comp) => {
        const resp = await fetch(
          `https://rcc.mo.sap.corp/services/rccapi/WebService.asmx/GetUsersByComponent?component=${encodeURIComponent(comp)}`,
          { method: 'GET', credentials: 'include', headers: { 'accept': '*/*' } }
        );
        return { ok: resp.ok, status: resp.status, statusText: resp.statusText, body: await resp.text() };
      },
      args: [component],
    });

    const result = results?.[0]?.result;
    if (!result) throw new Error('No result from executeScript');
    if (!result.ok) throw new Error(`HTTP ${result.status} ${result.statusText}`);

    let ids;
    try { ids = JSON.parse(result.body); } catch { throw new Error('Failed to parse response as JSON'); }
    if (!Array.isArray(ids) || ids.length === 0) throw new Error('Response is not a non-empty array');
    const idString = ids.map(id => String(id).trim()).join(',');

    // Navigate the owned tab to the final URL (or open a new one if user closed it mid-flight)
    try {
      await chrome.tabs.update(rccTabId, { url: `https://rcc.mo.sap.corp/rccapp/#/calendar/${idString}` });
    } catch {
      await chrome.tabs.create({ url: `https://rcc.mo.sap.corp/rccapp/#/calendar/${idString}`, active: false });
    }

    return { result, idString };
  },

};
