// ─── Shared mutable state ─────────────────────────────────────────────────────

let dragSrcSection = null;
let dragDidMove    = false;

let activeLinksData  = null;
let defaultLinksData = null;

function isExpertMode() {
  return !!document.getElementById('testModeToggle')?.checked;
}

// ─── Initialisation ───────────────────────────────────────────────────────────

const debugToggle = document.getElementById('testModeToggle');

// ── Secret knock: 5 rapid clicks from non-Expert mode opens back-door panel ──
// The 5th click leaves Expert Mode ON. The next (6th) click closes the panel
// and toggles Expert Mode back OFF — net result: no change to Expert Mode.

let _knockCount = 0;
let _knockTimer  = null;

debugToggle.addEventListener('change', (e) => {
  // If panel is already open, any toggle closes it
  const panel = document.getElementById('backdoorPanel');
  if (panel && panel.style.display !== 'none') {
    panel.style.display = 'none';
    _knockCount = 0;
    clearTimeout(_knockTimer);
    return;
  }

  if (debugToggle.checked) {
    // Turned ON — count it
    _knockCount++;
    clearTimeout(_knockTimer);
    _knockTimer = setTimeout(() => { _knockCount = 0; }, 2000);

    if (_knockCount >= 4) {
      _knockCount = 0;
      clearTimeout(_knockTimer);
      _toggleBackdoorPanel();
    }
  }
  // OFF clicks are ignored — counter only resets on timeout or panel open
});

function _toggleBackdoorPanel() {
  const panel = document.getElementById('backdoorPanel');
  const isOpen = panel.style.display !== 'none';

  if (isOpen) {
    panel.style.display = 'none';
  } else {
    document.getElementById('backdoorVersion').textContent =
      chrome.runtime.getManifest().version;
    document.getElementById('backdoorRepoLink').href =
      'https://github.wdf.sap.corp/I071015/CPI-Support-Buddy';
    document.getElementById('checkUpdateLink').onclick = async (e) => {
      e.preventDefault();
      const link = e.currentTarget;
      link.textContent = 'Checking…';
      link.style.pointerEvents = 'none';
      try {
        await checkForUpdateManual();
      } finally {
        link.style.pointerEvents = '';
      }
    };
    chrome.storage.local.get([OPEN_FOREGROUND_KEY], r => {
      const toggle = document.getElementById('openForegroundToggle');
      toggle.checked = !!r[OPEN_FOREGROUND_KEY];
      toggle.onchange = () => chrome.storage.local.set({ [OPEN_FOREGROUND_KEY]: toggle.checked });
    });
    panel.style.display = '';
  }
}

document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    chrome.storage.local.set({ [ACTIVE_TAB_KEY]: btn.dataset.tab });
    if (btn.dataset.tab === 'links' && activeLinksData) LinksUI.refreshLinksTab();
    if (btn.dataset.tab === 'assistant') AssistantUI._populateTabSelect();
    if (btn.dataset.tab === 'tools') refreshToolsExpertUI();
  });
});

fetch(chrome.runtime.getURL('linksData.json'))
  .then(r => r.json())
  .then(data => {
    defaultLinksData = data.map(s => ({ ...s, items: s.items.map(i => ({ ...i })) }));
    chrome.storage.local.get([SECTIONS_STATE_KEY, SECTIONS_ORDER_KEY, CUSTOM_DATA_KEY, SNAPSHOT_KEY], (result) => {
      if (result[CUSTOM_DATA_KEY]) {
        activeLinksData = result[CUSTOM_DATA_KEY];
      } else {
        activeLinksData = Storage.applySectionOrder(data, result[SECTIONS_ORDER_KEY]);
      }
      LinksUI.renderExpertToolbar(!!result[SNAPSHOT_KEY], !!result[CUSTOM_DATA_KEY]);
      LinksUI.renderLinksTab(activeLinksData, result[SECTIONS_STATE_KEY] || {});
    });
  })
  .catch((err) => { console.error('Failed to load linksData.json:', err); });

function openKBA(btn, urlBase, emptyUrl) {
  const num = document.getElementById('kbaInput').value.trim();
  if (!num) {
    ConverterUI.openURL(emptyUrl);
    ConverterUI.flashBtn(btn, 'Opened', 'kba-btn-opened');
    return;
  }
  ConverterUI.openURL(urlBase + num);
  ConverterUI.flashBtn(btn, 'Opened', 'kba-btn-opened');
}

const kbaInput = document.getElementById('kbaInput');
let kbaSaveTimer = null;

kbaInput.addEventListener('input', () => {
  let val = kbaInput.value.replace(/\D/g, '');
  val = String(parseInt(val, 10) || '');
  if (val.length > 7) val = val.slice(0, 7);
  kbaInput.value = val;
  clearTimeout(kbaSaveTimer);
  kbaSaveTimer = setTimeout(() => {
    chrome.storage.session.set({ [KBA_INPUT_KEY]: val });
  }, 300);
});

kbaInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('kbaSapBtn').click();
});

document.getElementById('kbaSnowBtn').addEventListener('click', function () {
  openKBA(this, 'https://i7p.bss.net.sap/sap/support/notes/', 'https://itsm.services.sap/now/cwf/agent/home');
});

document.getElementById('kbaSapBtn').addEventListener('click', function () {
  openKBA(this, 'https://me.sap.com/notes/', 'https://me.sap.com/');
});

document.getElementById('xsearchInput').addEventListener('input', () => {
  chrome.storage.session.set({ [XSEARCH_KEY]: document.getElementById('xsearchInput').value });
});

document.getElementById('xsearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('xsearchBtn').click();
});

const COMPONENT_PATTERN = /^[a-zA-Z0-9]{1,10}(-[a-zA-Z0-9]{1,10}){0,7}$/;

document.getElementById('componentInput').addEventListener('input', () => {
  let val = document.getElementById('componentInput').value.replace(/[^a-zA-Z0-9-]/g, '');
  document.getElementById('componentInput').value = val;
  chrome.storage.session.set({ [COMPONENT_KEY]: val });
});

document.getElementById('componentInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('componentRccBtn').click();
});

function getValidatedComponent() {
  const val = document.getElementById('componentInput').value.trim();
  document.getElementById('componentInput').value = val;
  return COMPONENT_PATTERN.test(val) ? val : null;
}

document.getElementById('componentUi16Btn').addEventListener('click', function () {
  const val = getValidatedComponent();
  if (!val) {
    ConverterUI.openURL('https://sap.service-now.com/nav_to.do?uri=%2Fhome.do%3F');
    ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
    return;
  }
  ConverterUI.openURL('https://sap.service-now.com/u_sap_component_list.do?sysparm_first_row=1&sysparm_query=GOTO123TEXTQUERY321%3d' + encodeURIComponent(val.toUpperCase()));
  ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
});

document.getElementById('componentAcrfBtn').addEventListener('click', function () {
  const val = getValidatedComponent();
  if (!val) {
    ConverterUI.openURL('https://i7p.wdf.sap.corp/sap(bD1lbiZjPTAwMQ==)/bc/bsp/svt/acrf/acrf.htm?comp_text=LOD-HCI-PI-RT');
    ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
    return;
  }
  ConverterUI.openURL('https://i7p.wdf.sap.corp/sap(bD1lbiZjPTAwMQ==)/bc/bsp/svt/acrf/acrf.htm?comp_text=' + encodeURIComponent(val.toUpperCase()));
  ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
});

document.getElementById('xsearchBtn').addEventListener('click', async function () {
  const btn = this;
  const raw = document.getElementById('xsearchInput').value.trim();
  if (!raw) {
    const allowed = await chrome.extension.isAllowedIncognitoAccess();
    if (allowed) {
      const incognitoWindows = await chrome.windows.getAll({ windowTypes: ['normal'] });
      const existing = incognitoWindows.find(w => w.incognito);
      if (existing) {
        chrome.tabs.create({ windowId: existing.id, url: 'https://go.support.sap.com/xsearch/#/classic', active: false });
      } else {
        chrome.windows.create({ url: 'https://go.support.sap.com/xsearch/#/classic', incognito: true });
      }
      ConverterUI.flashBtn(btn, 'Opened', 'kba-btn-opened');
    } else {
      const original = btn.textContent;
      btn.style.minWidth = btn.offsetWidth + 'px';
      btn.classList.add('kba-btn-denied');
      btn.textContent = 'Not allowed';
      document.getElementById('incognitoHint').style.display = '';
      setTimeout(() => { btn.classList.remove('kba-btn-denied'); btn.textContent = original; btn.style.minWidth = ''; }, 2000);
    }
    return;
  }
  const encoded = encodeURIComponent(raw);
  const url = 'https://go.support.sap.com/xsearch/#/infodocs?q=' + encoded + '&sortBy=date';
  const original = btn.textContent;

  const allowed = await chrome.extension.isAllowedIncognitoAccess();
  if (allowed) {
    const incognitoWindows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const existing = incognitoWindows.find(w => w.incognito);
    if (existing) {
      chrome.tabs.create({ windowId: existing.id, url: url, active: false });
    } else {
      chrome.windows.create({ url: url, incognito: true });
    }
  } else {
    btn.style.minWidth = btn.offsetWidth + 'px';
    btn.classList.add('kba-btn-denied');
    btn.textContent = 'Not allowed';
    document.getElementById('incognitoHint').style.display = '';
    setTimeout(() => {
      btn.classList.remove('kba-btn-denied');
      btn.textContent = original;
      btn.style.minWidth = '';
    }, 2000);
    return;
  }

  ConverterUI.flashBtn(btn, 'Opened', 'kba-btn-opened');
});

debugToggle?.addEventListener('change', () => {
  const activeTab = document.querySelector('.tab.active')?.dataset.tab;
  if (activeTab === 'links') LinksUI.refreshLinksTab();
  if (activeTab === 'assistant') AssistantUI._renderTenantDebug();
  if (activeTab === 'tools') refreshToolsExpertUI();
});

Storage.loadState(() => {});

document.querySelector('.cam-section-title').addEventListener('click', () => {
  const body = document.getElementById('camBody');
  const icon = document.getElementById('camCollapseIcon');
  const collapsed = body.style.display === 'none';
  body.style.display = collapsed ? '' : 'none';
  icon.textContent = collapsed ? '▾' : '▸';
});

document.querySelectorAll('.cam-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    ConverterUI.openURL(btn.dataset.url);
    ConverterUI.flashBtn(btn, 'Opened', 'cam-btn-opened');
  });
});

AssistantUI.init();
ToolsUI.init();

// ── Tools tab — Expert Mode: hidden columns editor ────────────────────────────

const DEFAULT_HIDDEN_PATTERNS_TEXT = [
  '@type', '@version', '_*', 'app_id', 'b3', 'bundle*', 'categories', 'cf_app_id',
  'channel', 'component_id', 'component_type', 'consumer_timestamp', 'container_id',
  'context_id', 'correlation.id', 'csn_component', 'CSNComponent', 'custom', 'DCComponent',
  'deployment', 'dial_time_ms', 'dispatcher_timestamp', 'distributed.log', 'dns_time_ms',
  'dsr_*', 'exception_message', 'exception_type', 'extra_headers', 'failed_*',
  'file_extension', 'filter_*', 'FlowName', 'FlowStepDetail', 'functionName', 'host',
  'html5-*', 'httpversion', 'index', 'job', 'jp*', 'json_data', 'line', 'log.name',
  'log_entry', 'Mapping', 'metadata', 'organization_id', 'organization_name', 'origin_*',
  'plan_*', 'process_id', 'process_instance_id', 'process_type', 'protocol', 'raw_authz_id',
  'raw_cf_app_name', 'request_id', 'runtime', 'sap*', 'Script', 'service_id',
  'service_instance_id', 'service_name', 'source_id', 'source_instance', 'source_type',
  'space_id', 'space_name', 'span_id', 'stacktrace', 'syslog*', 't_timestamp', 'tags',
  'tenant.name', 'tenant_id', 'tenant_subdomain', 'thing*', 'timestamp', 'tls_time_ms',
  'trace_id', 'unique_request_id', 'user', 'w3c*', 'written_*', 'x_b3_*',
  'x_cf_forwarded_url', 'x_custom_host', 'x_forwarded_proto', 'x_scp_*',
  'x_ssl_client_session_id',
].join('\n');

function refreshToolsExpertUI() {
  const editor = document.getElementById('hiddenColsEditor');
  if (!editor) return;
  if (isExpertMode()) {
    editor.style.display = '';
    populateHiddenColsTextarea();
  } else {
    editor.style.display = 'none';
  }
}

function populateHiddenColsTextarea() {
  chrome.storage.local.get([HIDDEN_COLS_KEY], (result) => {
    document.getElementById('hiddenColsTextarea').value =
      result[HIDDEN_COLS_KEY] !== undefined ? result[HIDDEN_COLS_KEY] : DEFAULT_HIDDEN_PATTERNS_TEXT;
  });
}

function showHiddenColsStatus(msg) {
  const el = document.getElementById('hiddenColsStatus');
  el.textContent = msg;
  el.style.display = '';
  setTimeout(() => { el.style.display = 'none'; }, 3000);
}

document.getElementById('hiddenColsSaveBtn').addEventListener('click', () => {
  const textarea = document.getElementById('hiddenColsTextarea');
  const sorted = textarea.value
    .split('\n')
    .map(s => s.trim())
    .filter(s => s.length > 0)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .join('\n');
  textarea.value = sorted;
  chrome.storage.local.set({ [HIDDEN_COLS_KEY]: sorted }, () => {
    showHiddenColsStatus('Saved. Reopen the viewer to apply.');
  });
});

document.getElementById('hiddenColsCopyBtn').addEventListener('click', () => {
  const val = document.getElementById('hiddenColsTextarea').value;
  navigator.clipboard.writeText(val).then(() => {
    showHiddenColsStatus('Copied to clipboard.');
  }).catch(() => {
    showHiddenColsStatus('Copy failed — please select all and copy manually.');
  });
});

document.getElementById('hiddenColsResetBtn').addEventListener('click', () => {
  chrome.storage.local.remove([HIDDEN_COLS_KEY], () => {
    document.getElementById('hiddenColsTextarea').value = DEFAULT_HIDDEN_PATTERNS_TEXT;
    showHiddenColsStatus('Reset to built-in defaults. Reopen the viewer to apply.');
  });
});

// ─── Update check ─────────────────────────────────────────────────────────────

function isNewerVersion(remote, local) {
  const parse = v => String(v).split('.').map(n => parseInt(n, 10) || 0);
  const r = parse(remote), l = parse(local);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    const diff = (r[i] || 0) - (l[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

function showUpdateBanner() {
  document.getElementById('updateLink').href = 'https://github.wdf.sap.corp/I071015/CPI-Support-Buddy';
  document.getElementById('updateBanner').style.display = '';
}

const VERSION_URL = 'https://isuite-buddy-version.cfapps.eu30.hana.ondemand.com/cpi';

async function checkForUpdate() {
  const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
  const now = Date.now();
  const localVersion = chrome.runtime.getManifest().version;

  // Step 1: show banner immediately if we already know a newer version exists
  const stored = await chrome.storage.local.get('latestVersion');
  if (stored.latestVersion && isNewerVersion(stored.latestVersion, localVersion)) {
    showUpdateBanner();
  }

  // Step 2: throttle fetch to once per 24h per session
  const session = await chrome.storage.session.get('updateCheck');
  if (session.updateCheck && (now - session.updateCheck.ts) < CACHE_TTL) return;

  // Step 3: fetch latest version from CF service
  try {
    const resp = await fetch(VERSION_URL, { cache: 'no-store' });
    if (!resp.ok) return;
    const remote = await resp.json();
    if (!remote.version) return;

    await chrome.storage.local.set({ latestVersion: remote.version });
    await chrome.storage.session.set({ updateCheck: { ts: now } });

    if (isNewerVersion(remote.version, localVersion)) {
      showUpdateBanner();
    }
  } catch {
    // Network error or malformed JSON — silently ignore
  }
}

checkForUpdate();

async function checkForUpdateManual() {
  const localVersion = chrome.runtime.getManifest().version;
  const link = document.getElementById('checkUpdateLink');

  let version = null;
  try {
    const resp = await fetch(VERSION_URL, { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      version = data.version ?? null;
    }
  } catch { /* ignore */ }

  if (!version) {
    link.textContent = 'Failed';
    setTimeout(() => { link.textContent = 'Check for Update'; }, 2000);
    return;
  }

  await chrome.storage.local.set({ latestVersion: version });
  await chrome.storage.session.set({ updateCheck: { ts: Date.now() } });

  if (isNewerVersion(version, localVersion)) {
    showUpdateBanner();
    link.textContent = 'New version available: ' + version;
  } else {
    link.textContent = 'Up to date';
    setTimeout(() => { link.textContent = 'Check for Update'; }, 2000);
  }
}
