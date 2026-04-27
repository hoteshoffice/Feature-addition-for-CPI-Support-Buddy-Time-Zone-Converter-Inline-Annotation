// results.js — live-streaming results via chrome.runtime.onMessage

const LOG_CLASS = { info: 'log-info', debug: 'log-debug', warn: 'log-warn', error: 'log-error', off: 'log-off' };

// Oversized LJS files received in this session — populated by msglog-ljs-oversized-batch.
// Each entry: { fileName: string, downloadUrl: string }
let _oversizedItems = [];

const tbody       = document.getElementById('tableBody');
const status      = document.getElementById('status');
const wrapper     = document.getElementById('tableWrapper');
const textWrapper = document.getElementById('textWrapper');
const textContent = document.getElementById('textContent');
const progBar     = document.getElementById('progressBar');
const progFill    = document.getElementById('progressFill');
const progLabel   = document.getElementById('progressLabel');
const headerTitle = document.querySelector('.header h2');

let rowCount = 0;
let totalCount = 0;
let totalArtifacts = 0;
let isPaused = false;
let resultMode = 'iflows'; // 'iflows' | 'ljs' | 'msglog'
let sortCol = -1;   // -1 = unsorted
let sortDir = 0;    // 0 = none, 1 = asc, -1 = desc
let ljsFileCount = 0;   // total inline files for current LJS run
let ljsFileDone  = 0;   // files completed so far
let ljsMeta      = null; // { env, dc, subdomain, cloudLoggingUrl, from, to }

const pauseResumeBtn = document.getElementById('pauseResumeBtn');
const cancelBtn = document.getElementById('cancelBtn');

// Sets #countLabel with an optional leading indicator.
// mode: 'spinner' | 'dot-ok' | 'dot-warn' | 'plain'
function setCountLabel(text, mode) {
  const el = document.getElementById('countLabel');
  el.innerHTML = '';
  if (mode === 'spinner') {
    const s = document.createElement('span');
    s.className = 'cl-spinner';
    el.appendChild(s);
  } else if (mode === 'dot-ok') {
    const d = document.createElement('span');
    d.className = 'cl-dot cl-dot-ok';
    el.appendChild(d);
  } else if (mode === 'dot-warn') {
    const d = document.createElement('span');
    d.className = 'cl-dot cl-dot-warn';
    el.appendChild(d);
  }
  el.appendChild(document.createTextNode(text));
}

cancelBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'iflows-cancel' });
  cancelBtn.style.display = 'none';
  pauseResumeBtn.style.display = 'none';
  progBar.style.display = 'none';
  progLabel.style.display = 'none';
});

document.getElementById('searchInput').addEventListener('input', filterRows);

// ── Sorting ───────────────────────────────────────────────────────────────────

const LOG_ORDER = { debug: 0, info: 1, warn: 2, error: 3, off: 4 };

function getCellText(tr, col) {
  return tr.cells[col]?.textContent.trim().toLowerCase() ?? '';
}

function renumberRows() {
  tbody.querySelectorAll('tr').forEach((tr, i) => {
    const numCell = tr.querySelector('.num-cell');
    if (numCell) numCell.textContent = String(i + 1);
  });
}

function updateSortArrows() {
  document.querySelectorAll('th.sortable').forEach(th => {
    const col = parseInt(th.dataset.col, 10);
    const arrow = th.querySelector('.sort-arrow');
    th.classList.remove('sort-asc', 'sort-desc');
    if (col === sortCol && sortDir === 1)       { arrow.textContent = '↑'; th.classList.add('sort-asc'); }
    else if (col === sortCol && sortDir === -1) { arrow.textContent = '↓'; th.classList.add('sort-desc'); }
    else                                        { arrow.textContent = '↕'; }
  });
}

function applySortAndFilter() {
  if (sortCol !== -1 && sortDir !== 0) {
    const rows = Array.from(tbody.querySelectorAll('tr'));
    rows.sort((a, b) => {
      const av = getCellText(a, sortCol);
      const bv = getCellText(b, sortCol);
      let cmp;
      if (sortCol === 5) {
        cmp = (LOG_ORDER[av] ?? 99) - (LOG_ORDER[bv] ?? 99);
      } else {
        cmp = av.localeCompare(bv);
      }
      return sortDir * cmp;
    });
    rows.forEach(tr => tbody.appendChild(tr));
    renumberRows();
  }
  filterRows();
}

document.querySelectorAll('th.sortable').forEach(th => {
  th.addEventListener('click', () => {
    const col = parseInt(th.dataset.col, 10);
    if (sortCol === col) {
      if (sortDir === 1)       { sortDir = -1; }
      else if (sortDir === -1) { sortDir = 0; sortCol = -1; }
    } else {
      sortCol = col;
      sortDir = 1;
    }
    applySortAndFilter();
    updateSortArrows();
  });
});

pauseResumeBtn.addEventListener('click', function () {
  isPaused = !isPaused;
  if (isPaused) {
    chrome.runtime.sendMessage({ type: 'iflows-pause' });
    this.textContent = 'Resume';
    this.classList.add('btn-paused');
    if (progLabel.style.display !== 'none') {
      progLabel.textContent = progLabel.textContent.replace(' (paused)', '') + ' (paused)';
    }
  } else {
    chrome.runtime.sendMessage({ type: 'iflows-resume' });
    this.textContent = 'Pause';
    this.classList.remove('btn-paused');
    progLabel.textContent = progLabel.textContent.replace(' (paused)', '');
  }
});

function filterRows() {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const rows = tbody.querySelectorAll('tr');
  rows.forEach(tr => {
    if (!q) { tr.style.display = ''; return; }
    const text = Array.from(tr.cells).slice(1).map(c => c.textContent).join(' ').toLowerCase();
    tr.style.display = text.includes(q) ? '' : 'none';
  });
}

function appendRow(row) {
  const tr = document.createElement('tr');
  if (row.error) tr.className = 'error-row';

  function td(text, cls) {
    const cell = document.createElement('td');
    if (cls) cell.className = cls;
    cell.textContent = text ?? '';
    return cell;
  }

  const levelCell = document.createElement('td');
  if (row.logLevel) {
    const badge = document.createElement('span');
    badge.className = 'log-badge ' + (LOG_CLASS[row.logLevel.toLowerCase()] ?? '');
    badge.textContent = row.logLevel;
    levelCell.appendChild(badge);
  }

  rowCount++;
  tr.appendChild(td(String(rowCount), 'num-cell'));
  tr.appendChild(td(row.error ? '(error: ' + row.error + ')' : (row.name ?? '')));
  tr.appendChild(td((row.endpoints ?? []).join('\n'), 'endpoints-cell'));
  tr.appendChild(td(row.id ?? ''));
  tr.appendChild(td(row.packageName ?? ''));
  tr.appendChild(levelCell);
  tbody.appendChild(tr);

  // Show table on first row
  if (rowCount === 1) {
    status.style.display = 'none';
    wrapper.style.display = '';
  }

  document.getElementById('countLabel').textContent =
    rowCount + (totalCount > 0 ? ' / ' + totalCount : '') + ' iFlow(s)' +
    (totalArtifacts > 0 ? ', ' + totalArtifacts + ' artifacts' : '');

  // Advance progress bar
  if (totalCount > 0) {
    const pct = Math.round((rowCount / totalCount) * 100);
    progFill.style.width = pct + '%';
    progLabel.textContent = rowCount + ' / ' + totalCount;
  }

  filterRows();
}

// ── Minimal store-only ZIP builder (no external dependency) ──────────────────
// Produces a valid ZIP archive containing one or more files.
// Each entry uses "store" compression (method 0).
// Entry shape: { name: string, text: string } OR { name: string, bytes: Uint8Array }
function buildZip(entries) {
  const enc = new TextEncoder();
  const localHeaders = [];
  const centralDirs  = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = entry.bytes instanceof Uint8Array ? entry.bytes : enc.encode(entry.text ?? '');
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0,  0x04034b50, true); // signature
    lhv.setUint16(4,  20,         true); // version needed
    lhv.setUint16(6,  0,          true); // flags
    lhv.setUint16(8,  0,          true); // compression: store
    lhv.setUint16(10, 0,          true); // mod time
    lhv.setUint16(12, 0,          true); // mod date
    lhv.setUint32(14, crc,        true); // crc-32
    lhv.setUint32(18, size,       true); // compressed size
    lhv.setUint32(22, size,       true); // uncompressed size
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0,          true); // extra length
    lh.set(nameBytes, 30);

    localHeaders.push(lh);
    localHeaders.push(dataBytes);

    // Central directory entry (46 bytes + name)
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0,  0x02014b50, true); // signature
    cdv.setUint16(4,  20,         true); // version made by
    cdv.setUint16(6,  20,         true); // version needed
    cdv.setUint16(8,  0,          true); // flags
    cdv.setUint16(10, 0,          true); // compression: store
    cdv.setUint16(12, 0,          true); // mod time
    cdv.setUint16(14, 0,          true); // mod date
    cdv.setUint32(16, crc,        true); // crc-32
    cdv.setUint32(20, size,       true); // compressed size
    cdv.setUint32(24, size,       true); // uncompressed size
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0,          true); // extra length
    cdv.setUint16(32, 0,          true); // comment length
    cdv.setUint16(34, 0,          true); // disk number start
    cdv.setUint16(36, 0,          true); // internal attr
    cdv.setUint32(38, 0,          true); // external attr
    cdv.setUint32(42, offset,     true); // local header offset
    cd.set(nameBytes, 46);

    centralDirs.push(cd);
    offset += lh.length + dataBytes.length;
  }

  const cdSize   = centralDirs.reduce((s, b) => s + b.length, 0);
  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0,  0x06054b50,          true); // signature
  eocdv.setUint16(4,  0,                   true); // disk number
  eocdv.setUint16(6,  0,                   true); // disk with central dir
  eocdv.setUint16(8,  entries.length,      true); // entries on disk
  eocdv.setUint16(10, entries.length,      true); // total entries
  eocdv.setUint32(12, cdSize,              true); // central dir size
  eocdv.setUint32(16, offset,              true); // central dir offset
  eocdv.setUint16(20, 0,                   true); // comment length

  const all = [...localHeaders, ...centralDirs, eocd];
  const total = all.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const b of all) { out.set(b, pos); pos += b.length; }
  return out;
}

function crc32(data) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// ── Message listener (registered immediately so ping works) ───────────────────

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'ping') {
    sendResponse({ ready: true });
    return true;
  }

  if (request.type === 'iflows-status') {
    status.textContent = request.message ?? '';
    status.style.display = '';
    return;
  }

  if (request.type === 'iflows-start') {
    // Reset page state for a new run (tab may be reused without a reload)
    resultMode = 'iflows';
    rowCount = 0;
    totalCount = request.total ?? 0;
    totalArtifacts = request.totalArtifacts ?? 0;
    isPaused = false;
    sortCol = -1;
    sortDir = 0;
    tbody.innerHTML = '';
    wrapper.style.display = 'none';
    textWrapper.style.display = 'none';
    document.getElementById('msglogWrapper').style.display = 'none';
    status.style.display = '';
    headerTitle.textContent = 'Deployed iFlows';
    document.title = 'Deployed iFlows';
    document.getElementById('countLabel').textContent = '';
    document.getElementById('searchInput').value = '';
    document.getElementById('searchInput').style.display = '';
    pauseResumeBtn.textContent = 'Pause';
    pauseResumeBtn.classList.remove('btn-paused');
    pauseResumeBtn.style.display = totalCount > 0 ? '' : 'none';
    cancelBtn.style.display = totalCount > 0 ? '' : 'none';
    updateSortArrows();
    // Show tenant hostname
    chrome.storage.session.get('assistantTenantUrl', (data) => {
      try { document.getElementById('tenantLabel').textContent = new URL(data.assistantTenantUrl).hostname; }
      catch { /* ignore */ }
    });
    // Show progress bar
    if (totalCount > 0) {
      progBar.style.display = '';
      progLabel.style.display = '';
      progLabel.textContent = '0 / ' + totalCount;
      progFill.style.width = '0%';
    }
    // Update status to indicate work has started
    if (totalCount === 0) {
      if (request.rawSnippet) {
        status.textContent = 'No iFlows found. Self-cure didn\'t succeed. Raw response: ' + request.rawSnippet;
      } else {
        status.textContent = 'No iFlows deployed.';
      }
    } else {
      status.textContent = 'Fetching ' + totalCount + ' iFlow(s)...';
    }
    return;
  }

  if (request.type === 'iflow-row') {
    appendRow(request.data);
    return;
  }

  // ── LJS Trace handlers ──────────────────────────────────────────────────────

  if (request.type === 'ljs-start') {
    resultMode = 'ljs';
    textContent.textContent = '';
    // Remove any status notice from a previous run
    textWrapper.querySelector('.ljs-status-notice')?.remove();
    wrapper.style.display = 'none';
    textWrapper.style.display = '';
    document.getElementById('msglogWrapper').style.display = 'none';
    status.style.display = 'none';
    headerTitle.textContent = 'LJS Trace';
    document.title = 'LJS Trace';
    document.getElementById('countLabel').textContent =
      request.fileCount + ' file' + (request.fileCount !== 1 ? 's' : '');
    cancelBtn.style.display = '';
    pauseResumeBtn.style.display = 'none';
    document.getElementById('searchInput').style.display = '';

    ljsFileCount = request.fileCount ?? 0;
    ljsFileDone  = 0;
    ljsMeta = {
      env:             request.env   ?? 'CF',
      dc:              request.dc    ?? '',
      subdomain:       request.subdomain ?? '',
      cloudLoggingUrl: request.cloudLoggingUrl ?? '',
      from:            request.from  ?? '',
      to:              request.to    ?? ''
    };
    if (ljsFileCount > 1) {
      progFill.style.width = '0%';
      progLabel.textContent = '0 / ' + ljsFileCount + ' files';
      progBar.style.display = '';
      progLabel.style.display = '';
      setCountLabel('0 / ' + ljsFileCount + ' files', 'spinner');
    } else {
      progBar.style.display = 'none';
      progLabel.style.display = 'none';
      setCountLabel(ljsFileCount === 1 ? '1 file' : '0 files', 'spinner');
    }
    chrome.storage.session.get('assistantTenantUrl', (data) => {
      try { document.getElementById('tenantLabel').textContent = new URL(data.assistantTenantUrl).hostname; }
      catch { /* ignore */ }
    });

    // Build time-window status block
    if (request.from && request.to) {
      const fromUtc  = new Date(request.from);
      const toUtc    = new Date(request.to);
      function fmtUtc(d)   { return d.toISOString().replace('T',' ').slice(0,19); }
      function fmtLocal(d) { return d.toLocaleString(); }
      const notice = document.createElement('div');
      notice.className = 'ljs-status-notice';
      notice.id = 'ljsStatusNotice';
      notice.innerHTML =
        '<b>Running…</b> Keep the CPI tab open until complete.<br>' +
        'UTC:&nbsp;&nbsp;&nbsp; ' + fmtUtc(fromUtc) + ' – ' + fmtUtc(toUtc) + '<br>' +
        'Local: ' + fmtLocal(fromUtc) + ' – ' + fmtLocal(toUtc);
      textContent.before(notice);
    }
    return;
  }

  if (request.type === 'ljs-line') {
    textContent.appendChild(document.createTextNode(request.line + '\n'));
    return;
  }

  if (request.type === 'ljs-lines') {
    const fragment = document.createDocumentFragment();
    for (const line of request.lines) {
      fragment.appendChild(document.createTextNode(line + '\n'));
    }
    textContent.appendChild(fragment);
    return;
  }

  if (request.type === 'ljs-oversized-batch') {
    function escFileName(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
    for (const item of request.items) {
      const notice = document.createElement('div');
      notice.className = 'ljs-oversized-notice';
      const safeUrl = item.downloadUrl.replace(/"/g, '%22');
      const sizeLabel = item.unit === 'bytes'
        ? (item.size >= 1_000_000 ? (item.size / 1_000_000).toFixed(1) + ' MB' : Math.round(item.size / 1000) + ' KB')
        : item.size + ' ' + item.unit;
      notice.innerHTML =
        `<span>&#9888; <b>${escFileName(item.fileName)}</b> is too large (${sizeLabel} > ${request.thresholdLabel}) to display inline.</span>` +
        `<a href="${safeUrl}" download="${escFileName(item.fileName)}.gz" class="ljs-dl-link">Download .gz</a>`;
      textContent.appendChild(notice);
    }
    textWrapper.scrollTop = textWrapper.scrollHeight;
    return;
  }

  if (request.type === 'ljs-status') {
    const text = request.text ?? (request.message ?? '');
    // Pre-start status (SSO / tab setup) — bootstrap LJS mode early so the user
    // doesn't see "Waiting for data..." while the CPI tab is being opened.
    if (resultMode !== 'ljs') {
      resultMode = 'ljs';
      headerTitle.textContent = 'LJS Trace';
      document.title = 'LJS Trace';
      status.style.display = 'none';
      textWrapper.style.display = '';
      wrapper.style.display = 'none';
      document.getElementById('msglogWrapper').style.display = 'none';
      progBar.style.display = 'none';
      progLabel.style.display = 'none';
      cancelBtn.style.display = '';
      pauseResumeBtn.style.display = 'none';
      document.getElementById('searchInput').style.display = '';
      chrome.storage.session.get('assistantTenantUrl', (data) => {
        try { document.getElementById('tenantLabel').textContent = new URL(data.assistantTenantUrl).hostname; }
        catch { /* ignore */ }
      });
    }
    if (ljsFileCount > 1) {
      if (text.startsWith('Done: ')) {
        ljsFileDone++;
        const pct = Math.round((ljsFileDone / ljsFileCount) * 100);
        progFill.style.width = pct + '%';
        progLabel.textContent = ljsFileDone + ' / ' + ljsFileCount + ' files';
        setCountLabel(ljsFileDone + ' / ' + ljsFileCount + ' files', 'spinner');
      } else {
        setCountLabel(text, 'spinner');
      }
    } else {
      setCountLabel(text, 'spinner');
    }
    return;
  }

  // ── Message Processing Log handlers ─────────────────────────────────────────

  if (request.type === 'msglog-status') {
    document.getElementById('countLabel').textContent = request.message ?? '';
    return;
  }

  if (request.type === 'msglog-start') {
    resultMode = 'msglog';
    wrapper.style.display = 'none';
    textWrapper.style.display = 'none';
    status.style.display = 'none';
    pauseResumeBtn.style.display = 'none';
    cancelBtn.style.display = 'none';
    progBar.style.display = 'none';
    progLabel.style.display = 'none';
    document.getElementById('searchInput').style.display = 'none';
    setCountLabel('Step 1/3: Fetching status\u2026', 'spinner');
    document.title = 'Message Processing Log \u2014 \u23f3 Step 1/3';
    headerTitle.textContent = 'Message Processing Log';
    document.title = 'Message Processing Log';
    chrome.storage.session.get('assistantTenantUrl', (data) => {
      try { document.getElementById('tenantLabel').textContent = new URL(data.assistantTenantUrl).hostname; }
      catch { /* ignore */ }
    });

    const msglogWrapper = document.getElementById('msglogWrapper');
    msglogWrapper.innerHTML = '';
    msglogWrapper.style.display = '';
    _oversizedItems = [];  // reset for new session
    // Store filename metadata for the Download MPL button (filled in when detail arrives)
    msglogWrapper.dataset.msgId     = request.msgId  ?? '';
    msglogWrapper.dataset.subdomain = request.subdomain ?? '';
    msglogWrapper.dataset.dc        = request.dc ?? '';

    // Pre-build the two sections so they appear immediately; bodies filled in by later messages
    function escHtml(s) {
      return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    const sec1 = document.createElement('div');
    sec1.className = 'msglog-section';
    sec1.id = 'msglogSec1';
    sec1.innerHTML = '<div class="msglog-section-title">Overall Status</div>'
      + '<div class="msglog-section-body msglog-placeholder" id="msglogSec1Body">'
      + 'Fetching status for <b>' + escHtml(request.msgId) + '</b>…'
      + '</div>';

    const sec2 = document.createElement('div');
    sec2.className = 'msglog-section';
    sec2.id = 'msglogSec2';
    sec2.innerHTML = '<div class="msglog-section-title">Message Processing Log</div>'
      + '<div class="msglog-section-body msglog-placeholder" id="msglogSec2Body">'
      + 'Waiting…'
      + '</div>';

    const sec3 = document.createElement('div');
    sec3.className = 'msglog-section';
    sec3.id = 'msglogSec3';
    sec3.innerHTML = '<div class="msglog-section-title">'
      + '<span class="msglog-title-text">LJS Trace</span>'
      + '<span class="msglog-title-btn-slot"><button class="msglog-dl-btn" id="msglogLjsDlBtn" disabled>Download LJS Trace</button></span>'
      + '</div>'
      + '<div class="msglog-section-body msglog-placeholder" id="msglogSec3Body">Waiting for worker node…</div>';

    msglogWrapper.appendChild(sec1);
    msglogWrapper.appendChild(sec2);
    msglogWrapper.appendChild(sec3);
    return;
  }

  if (request.type === 'msglog-not-found') {
    const body = document.getElementById('msglogSec1Body');
    if (body) {
      body.className = 'msglog-section-body msglog-error';
      body.innerHTML = 'Message ID <b>' + String(request.msgId).replace(/</g,'&lt;') + '</b> not found. '
        + 'Please verify the Message ID is correct and that you are connected to the right tenant.';
    }
    const sec2 = document.getElementById('msglogSec2');
    if (sec2) sec2.style.display = 'none';
    const sec3 = document.getElementById('msglogSec3');
    if (sec3) sec3.style.display = 'none';
    document.getElementById('countLabel').textContent = 'Not found';
    return;
  }

  if (request.type === 'msglog-summary') {
    const s = request.summary;
    const body = document.getElementById('msglogSec1Body');
    if (!body) return;
    body.className = 'msglog-section-body';

    function escHtml(v) { return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
    function row(label, value) {
      if (!value) return '';
      return '<div class="msglog-row"><span class="msglog-label">' + label + '</span>'
        + '<span class="msglog-value">' + escHtml(value) + '</span></div>';
    }
    function formatTime(ms) {
      if (!ms) return '';
      const d = new Date(ms);
      const local = d.toLocaleString();
      const utc   = d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
      return local + ' (' + utc + ')';
    }

    const statusClass = {
      COMPLETED: 'msglog-status-ok',
      FAILED: 'msglog-status-fail',
      PROCESSING: 'msglog-status-processing',
      RETRY: 'msglog-status-retry',
      ABANDONED: 'msglog-status-fail',
      ESCALATED: 'msglog-status-fail',
    }[s.status?.toUpperCase()] ?? '';

    body.innerHTML =
      '<div class="msglog-row"><span class="msglog-label">Status</span>'
      + '<span class="msglog-value"><span class="msglog-status-badge ' + statusClass + '">' + escHtml(s.status) + '</span></span></div>'
      + row('Message ID',     s.msgId)
      + (s.correlationId ? row('Correlation ID', s.correlationId) : '')
      + row('iFlow',          s.iflowName)
      + row('Package',        s.packageName)
      + (s.sender   ? row('Sender',   s.sender)   : '')
      + (s.receiver ? row('Receiver', s.receiver) : '')
      + row('Start Time', formatTime(request.startMs))
      + row('Stop Time',  formatTime(request.stopMs));

    // Inject "Open in Message Monitor" link into sec1 title
    if (s.messageLink) {
      const title1 = document.querySelector('#msglogSec1 .msglog-section-title');
      if (title1) {
        title1.innerHTML = '<span class="msglog-title-text">Overall Status</span>'
          + '<span class="msglog-title-btn-slot"><button class="msglog-dl-btn" id="msglogDlAllBtn" disabled>Download All</button></span>'
          + '<a class="msglog-title-link" href="' + escHtml(s.messageLink) + '" target="_blank">Open in Message Monitor</a>';
      }
    }

    // Inject "Open Text View" + "Download MPL" into sec2 title
    if (s.textViewLink) {
      const title2 = document.querySelector('#msglogSec2 .msglog-section-title');
      if (title2) {
        title2.innerHTML = '<span class="msglog-title-text">Message Processing Log</span>'
          + '<span class="msglog-title-btn-slot"><button class="msglog-dl-btn" id="msglogDlBtn" disabled>Download MPL</button></span>'
          + '<a class="msglog-title-link" href="' + escHtml(s.textViewLink) + '" target="_blank">Open Text View</a>';
      }
    }

    setCountLabel('Step 2/3: Fetching detail\u2026', 'spinner');
    document.title = 'Message Processing Log \u2014 \u23f3 Step 2/3';
    return;
  }

  if (request.type === 'msglog-detail') {
    const body = document.getElementById('msglogSec2Body');
    if (!body) return;
    body.className = 'msglog-section-body';

    function escHtml(v) { return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
    function row(label, value) {
      if (!value) return '';
      return '<div class="msglog-row"><span class="msglog-label">' + label + '</span>'
        + '<span class="msglog-value">' + escHtml(value) + '</span></div>';
    }

    let html = row('Start Time', request.startTime) + row('Stop Time', request.stopTime);
    if (request.lastError) {
      html += '<div class="msglog-row msglog-last-error"><span class="msglog-label">Last Error</span>'
        + '<span class="msglog-value">' + escHtml(request.lastError) + '</span></div>';
    }
    if (request.mplText) {
      html += '<pre class="msglog-pre">' + escHtml(request.mplText) + '</pre>';
    }
    body.innerHTML = html || '<span class="msglog-placeholder">(No detail available)</span>';

    // Append Worker Node into sec1 (Overall Status) body
    const nodes = request.workerNodes;
    if (Array.isArray(nodes) && nodes.length > 0) {
      const sec1Body = document.getElementById('msglogSec1Body');
      if (sec1Body) {
        function escH(v) { return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
        let nodeHtml = '<div class="msglog-row"><span class="msglog-label">Worker Node</span>'
          + '<span class="msglog-value">' + escH(nodes[0]);
        if (nodes.length > 1) {
          nodeHtml += ' <span class="msglog-multi-node-warn">Note: Multiple nodes detected (' + nodes.map(escH).join(', ') + '). This may indicate a node crash or a retry.</span>';
        }
        nodeHtml += '</span></div>';
        sec1Body.insertAdjacentHTML('beforeend', nodeHtml);
      }
    }

    // Enable Download MPL button now that mplText is available
    if (request.mplText) {
      const dlBtn = document.getElementById('msglogDlBtn');
      if (dlBtn) {
        dlBtn.disabled = false;
        dlBtn.addEventListener('click', () => {
          const w = document.getElementById('msglogWrapper');
          const subdomain = w?.dataset.subdomain ?? '';
          const dc        = w?.dataset.dc        ?? '';
          const msgId     = w?.dataset.msgId     ?? '';
          const safePart  = (s => s.replace(/[^a-zA-Z0-9_\-]/g, '_'))(subdomain + '_' + dc);
          const filename  = 'MessageLog_' + safePart + '_' + msgId + '.txt';
          const blob = new Blob([request.mplText], { type: 'text/plain' });
          const url  = URL.createObjectURL(blob);
          const a    = document.createElement('a');
          a.href = url; a.download = filename;
          document.body.appendChild(a); a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        });
      }
    }
    return;
  }

  if (request.type === 'msglog-detail-error') {
    const body = document.getElementById('msglogSec2Body');
    if (body) {
      body.className = 'msglog-section-body msglog-error';
      body.textContent = 'Could not retrieve detail: ' + (request.message ?? 'Unknown error');
    }
    return;
  }

  // ── LJS Trace section (sec3) handlers ────────────────────────────────────────

  if (request.type === 'msglog-ljs-edge') {
    setCountLabel('Step 3/3: LJS unavailable', 'dot-warn');
    document.title = 'Message Processing Log \u2014 \u26a0 Step 3/3';
    const body = document.getElementById('msglogSec3Body');
    if (body) {
      body.className = 'msglog-section-body msglog-error';
      body.textContent = request.reason ?? 'LJS trace unavailable.';
    }
    // LJS won't arrive — enable Download All now so MPL can still be downloaded
    const dlAllBtn = document.getElementById('msglogDlAllBtn');
    if (dlAllBtn) dlAllBtn.disabled = false;
    return;
  }

  if (request.type === 'msglog-ljs-start') {
    setCountLabel('Step 3/3: Fetching LJS trace\u2026', 'spinner');
    document.title = 'Message Processing Log \u2014 \u23f3 Step 3/3';
    const body = document.getElementById('msglogSec3Body');
    if (body) {
      body.className = 'msglog-section-body';
      body.innerHTML = '<span class="msglog-placeholder">Fetching '
        + (request.fileCount ?? 0) + ' file' + (request.fileCount !== 1 ? 's' : '') + '…</span>';
    }
    // Store LJS metadata for Kibana buttons injected on done
    const w = document.getElementById('msglogWrapper');
    if (w) {
      w.dataset.ljsEnv            = request.env            ?? '';
      w.dataset.ljsDc             = request.dc             ?? '';
      w.dataset.ljsSubdomain      = request.subdomain      ?? '';
      w.dataset.ljsCloudLoggingUrl= request.cloudLoggingUrl ?? '';
      w.dataset.ljsFrom           = request.from           ?? '';
      w.dataset.ljsTo             = request.to             ?? '';
    }
    return;
  }

  if (request.type === 'msglog-ljs-status') {
    const body = document.getElementById('msglogSec3Body');
    if (body) {
      let statusSpan = body.querySelector('.msglog-ljs-status');
      if (!statusSpan) {
        statusSpan = document.createElement('span');
        statusSpan.className = 'msglog-ljs-status msglog-placeholder';
        body.appendChild(statusSpan);
      }
      statusSpan.textContent = request.text ?? '';
    }
    return;
  }

  if (request.type === 'msglog-ljs-line' || request.type === 'msglog-ljs-lines') {
    const body = document.getElementById('msglogSec3Body');
    if (!body) return;
    // Remove placeholder text on first real content
    const placeholder = body.querySelector('.msglog-placeholder');
    if (placeholder) placeholder.remove();
    // Lazily create the <pre> element for log lines
    let pre = body.querySelector('pre.msglog-pre');
    if (!pre) {
      pre = document.createElement('pre');
      pre.className = 'msglog-pre';
      body.appendChild(pre);
    }
    const lines = request.type === 'msglog-ljs-lines' ? request.lines : [request.line];
    const fragment = document.createDocumentFragment();
    for (const line of lines) {
      fragment.appendChild(document.createTextNode(line + '\n'));
    }
    pre.appendChild(fragment);
    return;
  }

  if (request.type === 'msglog-ljs-oversized-batch') {
    const body = document.getElementById('msglogSec3Body');
    if (!body) return;
    const placeholder = body.querySelector('.msglog-placeholder');
    if (placeholder) placeholder.remove();
    function escH(v) { return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
    for (const item of request.items) {
      _oversizedItems.push({ fileName: item.fileName, downloadUrl: item.downloadUrl });
      const notice = document.createElement('div');
      notice.className = 'ljs-oversized-notice';
      const safeUrl = item.downloadUrl.replace(/"/g, '%22');
      const sizeLabel = item.unit === 'bytes'
        ? (item.size >= 1_000_000 ? (item.size / 1_000_000).toFixed(1) + ' MB' : Math.round(item.size / 1000) + ' KB')
        : item.size + ' ' + item.unit;
      notice.innerHTML =
        `<span>&#9888; <b>${escH(item.fileName)}</b> is too large (${sizeLabel} > ${request.thresholdLabel}) to display inline.</span>`
        + `<a href="${safeUrl}" download="${escH(item.fileName)}.gz" class="ljs-dl-link">Download .gz</a>`;
      body.appendChild(notice);
    }
    // Enable Download All now that we know what oversized files exist
    const dlAllBtn = document.getElementById('msglogDlAllBtn');
    if (dlAllBtn) dlAllBtn.disabled = false;
    return;
  }

  if (request.type === 'msglog-ljs-done') {
    // Remove status spinner
    const body = document.getElementById('msglogSec3Body');
    if (body) {
      const statusSpan = body.querySelector('.msglog-ljs-status');
      if (statusSpan) statusSpan.remove();
    }

    // Helper shared by Download LJS and Download All
    function getLjsText() {
      const sec3body = document.getElementById('msglogSec3Body');
      const pre = sec3body?.querySelector('pre.msglog-pre');
      return pre ? pre.textContent : '';
    }
    function getMeta() {
      const w = document.getElementById('msglogWrapper');
      const subdomain = w?.dataset.subdomain ?? '';
      const dc        = w?.dataset.dc        ?? '';
      const msgId     = w?.dataset.msgId     ?? '';
      const safePart  = (subdomain + '_' + dc).replace(/[^a-zA-Z0-9_\-]/g, '_');
      return { safePart, msgId };
    }

    // Enable Download LJS Trace button
    const dlBtn = document.getElementById('msglogLjsDlBtn');
    if (dlBtn) {
      dlBtn.disabled = false;
      dlBtn.addEventListener('click', () => {
        const { safePart, msgId } = getMeta();
        const text = getLjsText();
        const blob = new Blob([text], { type: 'text/plain' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href = url; a.download = 'LJSTrace_' + safePart + '_' + msgId + '.txt';
        document.body.appendChild(a); a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      });
    }

    // Inject Kibana button(s) into the LJS Trace section title, right of Download LJS Trace
    (function injectMsglogKibanaBtns() {
      const w = document.getElementById('msglogWrapper');
      if (!w) return;
      const env            = w.dataset.ljsEnv            ?? '';
      const dc             = w.dataset.ljsDc             ?? '';
      const sub            = w.dataset.ljsSubdomain      ?? '';
      const cloudLoggingUrl= w.dataset.ljsCloudLoggingUrl ?? '';
      const from           = w.dataset.ljsFrom           ?? '';
      const to             = w.dataset.ljsTo             ?? '';
      if (!env || !sub) return;

      const slot = document.querySelector('#msglogSec3 .msglog-title-btn-slot');
      if (!slot) return;

      function addKibanaBtn(label, onClick) {
        const btn = document.createElement('button');
        btn.className = 'msglog-dl-btn';
        btn.textContent = label;
        btn.addEventListener('click', onClick);
        slot.appendChild(btn);
      }

      if (env === 'CF') {
        const cfOrigin = _ljsKibanaCfDomain(dc);
        const cfPath = `/app/data-explorer/discover#?_a=(discover:(columns:!(component_name,response_status,method,request_host,request,msg,component_instance),isDirty:!t,sort:!()),metadata:(indexPattern:'logstash-*',view:discover))&_g=(filters:!(('$state':(store:globalState),meta:(alias:!n,disabled:!f,index:'logstash-*',key:service_instance_name,negate:!f,params:(query:it-logs.${sub}),type:phrase),query:(match_phrase:(service_instance_name:it-logs.${sub}))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:'logstash-*',key:response_status,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_status:401))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:'logstash-*',key:query,negate:!f,type:custom,value:'%7B%22wildcard%22:%7B%22request%22:%7B%22value%22:%22%2Fhttp*%22%7D%7D%7D'),query:(wildcard:(request:(value:'%2Fhttp*'))))),refreshInterval:(pause:!t,value:0),time:(from:'${from}',to:'${to}'))&_q=(filters:!(),query:(language:kuery,query:''))`;
        addKibanaBtn('Kibana CF', () => _openKibanaCf(cfOrigin, cfPath));

        if (cloudLoggingUrl) {
          const clOrigin = new URL(cloudLoggingUrl).origin;
          const clPath = `/app/data-explorer/discover#?_a=(discover:(columns:!(app_name,response_status,method,request_host,request,msg,component_instance),isDirty:!t,sort:!()),metadata:(indexPattern:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,view:discover))&_g=(filters:!(('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:app_name,negate:!f,params:(query:it),type:phrase),query:(match_phrase:(app_name:it))),('$state':(store:globalState),meta:(alias:!n,disabled:!f,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:app_name,negate:!f,params:(query:itw-${sub}),type:phrase),query:(match_phrase:(app_name:itw-${sub}))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:response_status,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_status:401))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:request,negate:!f,params:(query:%2Fhttp),type:phrase),query:(match_phrase:(request:%2Fhttp)))),refreshInterval:(pause:!t,value:0),time:(from:'${from}',to:'${to}'))&_q=(filters:!(),query:(language:kuery,query:''))`;
          addKibanaBtn('Cloud Logging', () => _openCloudLogging(clOrigin, clPath));
        }
      } else {
        const neoOrigin = _ljsKibanaNeoDomain(dc);
        const neoPath = `/kibana/app/data-explorer/discover#?_a=(discover:(columns:!(application,response_code,request_method,request_host,request_path,message,process_id),isDirty:!f,sort:!()),metadata:(indexPattern:logstash,view:discover))&_g=(filters:!(),refreshInterval:(pause:!t,value:0),time:(from:'${from}',to:'${to}'))&_q=(filters:!(('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:application,negate:!f,params:(query:${sub}tmn),type:phrase),query:(match_phrase:(application:${sub}tmn))),('$state':(store:appState),meta:(alias:!n,disabled:!f,index:logstash,key:application,negate:!f,params:(query:${sub}iflmap),type:phrase),query:(match_phrase:(application:${sub}iflmap))),('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:response_code,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_code:401))),('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:query,negate:!f,type:custom,value:'%7B%22wildcard%22:%7B%22request_path%22:%7B%22value%22:%22%2Fhttp*%22%7D%7D%7D'),query:(wildcard:(request_path:(value:'%2Fhttp*'))))),query:(language:kuery,query:''))`;
        addKibanaBtn('Kibana NEO', () => _openKibanaNeo(neoOrigin, neoPath));
      }
    })();

    // Wire Download All button (MPL + inline LJS text + oversized .gz files in one ZIP)
    // The button may already be enabled (by msglog-ljs-oversized-batch or msglog-ljs-edge).
    // Register the click handler here regardless.
    const dlAllBtn = document.getElementById('msglogDlAllBtn');
    if (dlAllBtn) {
      dlAllBtn.disabled = false;
      dlAllBtn.addEventListener('click', async () => {
        dlAllBtn.disabled = true;
        const origLabel = dlAllBtn.textContent;
        try {
          const { safePart, msgId } = getMeta();
          const entries = [];

          // MPL text
          dlAllBtn.textContent = 'Downloading MPL…';
          const mplPre = document.querySelector('#msglogSec2Body pre.msglog-pre');
          entries.push({ name: 'MessageLog_' + safePart + '_' + msgId + '.txt', text: mplPre ? mplPre.textContent : '' });

          // Inline LJS text (present when trace was below threshold)
          const ljsPre = document.querySelector('#msglogSec3Body pre.msglog-pre');
          if (ljsPre && ljsPre.textContent) {
            entries.push({ name: 'LJSTrace_' + safePart + '_' + msgId + '.txt', text: ljsPre.textContent });
          }

          // Oversized .gz files — fetch + decompress via executeScript in the CPI tab
          for (let i = 0; i < _oversizedItems.length; i++) {
            const item = _oversizedItems[i];
            const label = '(' + (i + 1) + '/' + _oversizedItems.length + ')';
            dlAllBtn.textContent = 'Downloading LJS ' + label + '…';
            const result = await new Promise(resolve =>
              chrome.runtime.sendMessage({ type: 'msglog-fetch-gz', url: item.downloadUrl }, resolve)
            );
            if (result?.error) continue; // skip failed files silently
            dlAllBtn.textContent = 'Decompressing LJS ' + label + '…';
            // text is already decompressed by DecompressionStream in the CPI tab
            entries.push({ name: item.fileName + '.txt', text: result.text });
          }

          dlAllBtn.textContent = 'Packing…';
          const zipBytes = buildZip(entries);
          const blob = new Blob([zipBytes], { type: 'application/zip' });
          const url  = URL.createObjectURL(blob);
          const a    = document.createElement('a');
          a.href = url; a.download = 'MsgLog_' + safePart + '_' + msgId + '.zip';
          document.body.appendChild(a); a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } finally {
          dlAllBtn.textContent = origLabel;
          dlAllBtn.disabled = false;
        }
      });
    }
    return;
  }

  // ── Completion / error ──────────────────────────────────────────────────────

  if (request.type === 'done') {
    progBar.style.display = 'none';
    progLabel.style.display = 'none';
    pauseResumeBtn.style.display = 'none';
    cancelBtn.style.display = 'none';
    if (resultMode === 'iflows' && rowCount === 0) {
      if (!status.textContent.includes('Self-cure')) {
        status.textContent = 'No iFlows deployed.';
      }
      status.style.display = '';
    }
    if (resultMode === 'ljs') {
      setCountLabel('Done', 'dot-ok');
      _showLjsMonitoringBtns();
      const notice = document.getElementById('ljsStatusNotice');
      if (notice) {
        notice.classList.add('ljs-status-notice-done');
        // Replace first line with "Completed" — keep time window lines
        const html = notice.innerHTML;
        notice.innerHTML = html.replace(/^<b>Running…<\/b> Keep the CPI tab open until complete\.<br>/, '<b>✓ Completed</b><br>');
      }
    }
    if (resultMode === 'msglog') {
      setCountLabel('Done', 'dot-ok');
      document.title = 'Message Processing Log';
    }
    return;
  }

  if (request.type === 'error') {
    progBar.style.display = 'none';
    progLabel.style.display = 'none';
    pauseResumeBtn.style.display = 'none';
    cancelBtn.style.display = 'none';
    if (resultMode === 'ljs') {
      textContent.textContent += '\n[ERROR] ' + (request.message ?? 'Unknown error') + '\n';
      textWrapper.style.display = '';
      status.style.display = 'none';
      const notice = document.getElementById('ljsStatusNotice');
      if (notice) {
        notice.classList.add('ljs-status-notice-error');
        notice.innerHTML = notice.innerHTML.replace(/^<b>Running…<\/b> Keep the CPI tab open until complete\.<br>/, '<b>✗ Error</b><br>');
      }
    } else {
      status.textContent = 'Error: ' + (request.message ?? 'Unknown error');
      status.style.display = '';
    }
    return;
  }
});

// ── LJS monitoring button helpers ─────────────────────────────────────────────

function _ljsWaitForTabLoad(tabId, timeoutMs = 25000, expectedOrigin = null) {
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
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === 'complete' && (!expectedOrigin || tab.url?.startsWith(expectedOrigin))) done();
    }).catch(done);
  });
}

function _ljsWaitForTabUrl(tabId, urlSubstring, timeoutMs = 60000) {
  return new Promise(resolve => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); resolve(); }, timeoutMs);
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

function _ljsKibanaAuthStep() {
  const text = document.body?.innerText ?? '';
  if (text.includes('SAP Application Logging Service')) return 'authenticated';
  if (text.includes('Two-Factor Authentication')) return '2fa';
  const defaultIdpBtn = [...document.querySelectorAll('input[type="submit"],button,a')]
    .find(el => (el.value || el.textContent).trim().toLowerCase().includes('sign in with default identity provider'));
  if (defaultIdpBtn) { defaultIdpBtn.click(); return 'clicked-default-idp'; }
  if (text.includes('Sign in to continue to Application Logging Service')) {
    const idsSpan = [...document.querySelectorAll('span,button,a')]
      .find(el => el.textContent.includes('(origin: sap.ids)'));
    if (idsSpan) { idsSpan.click(); return 'clicked-sap-ids'; }
  }
  return 'unknown';
}

function _ljsKibanaCfDomain(dc) {
  if (dc === 'CN40') return 'https://logs.cf.cn40.platform.sapcloud.cn';
  return `https://logs.cf.${dc.toLowerCase()}.hana.ondemand.com`;
}

function _ljsKibanaNeoDomain(dc) {
  if (dc === 'EU2 Canary') return 'https://logsearch.int.sap.eu2.hana.ondemand.com';
  if (dc === 'CN1')        return 'https://logsearch.int.cn1.platform.sapcloud.cn';
  if (dc === 'EU1')        return 'https://logsearch.int.hana.ondemand.com';
  return `https://logsearch.int.${dc.toLowerCase()}.hana.ondemand.com`;
}

async function _openKibanaCf(origin, path) {
  const tab = await chrome.tabs.create({ url: origin + '/' });
  const authDeadline = Date.now() + 30_000;
  await _ljsWaitForTabLoad(tab.id, 60_000);
  authLoop: while (true) {
    try { await chrome.tabs.get(tab.id); } catch { break; }
    let pageAction = 'unknown';
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: _ljsKibanaAuthStep });
      pageAction = res?.[0]?.result ?? 'unknown';
    } catch { pageAction = '2fa'; }
    if (pageAction === 'authenticated') { break; }
    else if (pageAction === '2fa') {
      const twoFaDeadline = Date.now() + 5 * 60_000;
      while (Date.now() < twoFaDeadline) {
        await new Promise(r => setTimeout(r, 2_000));
        try {
          const r2 = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => (document.body.innerText ?? '').includes('Two-Factor Authentication') });
          if (!(r2?.[0]?.result ?? false)) { await _ljsWaitForTabLoad(tab.id, 30_000); break; }
        } catch { /* still on restricted domain */ }
      }
    } else if (pageAction === 'clicked-default-idp' || pageAction === 'clicked-sap-ids') {
      await _ljsWaitForTabLoad(tab.id, 60_000);
    } else {
      if (Date.now() > authDeadline) break;
      await new Promise(r => setTimeout(r, 1_500));
    }
  }
  chrome.tabs.update(tab.id, { url: origin + path }).catch(() => {});
}

async function _openKibanaNeo(origin, path) {
  const tab = await chrome.tabs.create({ url: origin + '/' });
  await _ljsWaitForTabLoad(tab.id);
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      if (document.body.innerText.includes('EU Access Confirmation')) {
        const btn = [...document.querySelectorAll('button,input[type="submit"]')]
          .find(el => el.textContent.trim() === 'Confirm' || el.value === 'Confirm');
        if (btn) btn.click();
      }
    }
  }).catch(() => {});
  await _ljsWaitForTabUrl(tab.id, '/kibana/app/discover', 180_000);
  chrome.tabs.update(tab.id, { url: origin + path }).catch(() => {});
}

async function _openCloudLogging(clOrigin, clPath) {
  const tab = await chrome.tabs.create({ url: clOrigin + clPath });
  const deadline = Date.now() + 3 * 60_000;
  let seenModal = false;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1_500));
    try { await chrome.tabs.get(tab.id); } catch { break; }
    try {
      if (seenModal) {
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
        if (clickResult === 'modal-gone') { chrome.tabs.update(tab.id, { url: clOrigin + clPath }).catch(() => {}); break; }
        const redirectDeadline = Date.now() + 15_000;
        while (Date.now() < redirectDeadline) {
          await new Promise(r => setTimeout(r, 300));
          const t = await chrome.tabs.get(tab.id).catch(() => null);
          if (!t) break;
          if (t.url && !t.url.startsWith(clOrigin + clPath)) { chrome.tabs.update(tab.id, { url: clOrigin + clPath }).catch(() => {}); break; }
        }
        break;
      }
      const detectRes = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: function cloudLoggingDetectModal() {
          const confirmBtn = document.querySelector('button[data-test-subj="confirm"]');
          if (confirmBtn && document.querySelector('label[for="global"]')) return 'ready-to-confirm';
          return 'unknown';
        }
      });
      if (detectRes?.[0]?.result === 'ready-to-confirm') seenModal = true;
    } catch { /* restricted domain or mid-navigation */ }
  }
}

function _showLjsMonitoringBtns() {
  if (!ljsMeta) return;
  // Remove any buttons from a previous run
  document.querySelectorAll('.ljs-monitor-btn').forEach(b => b.remove());

  const { env, dc, subdomain: sub, cloudLoggingUrl, from, to } = ljsMeta;
  const toolbar = document.querySelector('.toolbar');
  const cancelBtnEl = document.getElementById('cancelBtn');

  function makeBtn(label, onClick) {
    const btn = document.createElement('button');
    btn.className = 'ljs-monitor-btn';
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    // Insert before the search input (after Cancel)
    toolbar.insertBefore(btn, cancelBtnEl.nextSibling);
    return btn;
  }

  if (env === 'CF') {
    // ── Kibana CF ──
    const cfOrigin = _ljsKibanaCfDomain(dc);
    const cfPath = `/app/data-explorer/discover#?_a=(discover:(columns:!(component_name,response_status,method,request_host,request,msg,component_instance),isDirty:!t,sort:!()),metadata:(indexPattern:'logstash-*',view:discover))&_g=(filters:!(('$state':(store:globalState),meta:(alias:!n,disabled:!f,index:'logstash-*',key:service_instance_name,negate:!f,params:(query:it-logs.${sub}),type:phrase),query:(match_phrase:(service_instance_name:it-logs.${sub}))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:'logstash-*',key:response_status,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_status:401))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:'logstash-*',key:query,negate:!f,type:custom,value:'%7B%22wildcard%22:%7B%22request%22:%7B%22value%22:%22%2Fhttp*%22%7D%7D%7D'),query:(wildcard:(request:(value:'%2Fhttp*'))))),refreshInterval:(pause:!t,value:0),time:(from:'${from}',to:'${to}'))&_q=(filters:!(),query:(language:kuery,query:''))`;
    makeBtn('Kibana CF', () => _openKibanaCf(cfOrigin, cfPath));

    // ── Cloud Logging ──
    if (cloudLoggingUrl) {
      const clOrigin = new URL(cloudLoggingUrl).origin;
      const clPath = `/app/data-explorer/discover#?_a=(discover:(columns:!(app_name,response_status,method,request_host,request,msg,component_instance),isDirty:!t,sort:!()),metadata:(indexPattern:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,view:discover))&_g=(filters:!(('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:app_name,negate:!f,params:(query:it),type:phrase),query:(match_phrase:(app_name:it))),('$state':(store:globalState),meta:(alias:!n,disabled:!f,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:app_name,negate:!f,params:(query:itw-${sub}),type:phrase),query:(match_phrase:(app_name:itw-${sub}))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:response_status,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_status:401))),('$state':(store:globalState),meta:(alias:!n,disabled:!t,index:maintained-by-perfx_cf-content-package_index-pattern-logs-cfsyslog,key:request,negate:!f,params:(query:%2Fhttp),type:phrase),query:(match_phrase:(request:%2Fhttp)))),refreshInterval:(pause:!t,value:0),time:(from:'${from}',to:'${to}'))&_q=(filters:!(),query:(language:kuery,query:''))`;
      makeBtn('Cloud Logging', () => _openCloudLogging(clOrigin, clPath));
    }
  } else {
    // ── Kibana NEO ──
    const neoOrigin = _ljsKibanaNeoDomain(dc);
    const neoPath = `/kibana/app/data-explorer/discover#?_a=(discover:(columns:!(application,response_code,request_method,request_host,request_path,message,process_id),isDirty:!f,sort:!()),metadata:(indexPattern:logstash,view:discover))&_g=(filters:!(),refreshInterval:(pause:!t,value:0),time:(from:'${from}',to:'${to}'))&_q=(filters:!(('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:application,negate:!f,params:(query:${sub}tmn),type:phrase),query:(match_phrase:(application:${sub}tmn))),('$state':(store:appState),meta:(alias:!n,disabled:!f,index:logstash,key:application,negate:!f,params:(query:${sub}iflmap),type:phrase),query:(match_phrase:(application:${sub}iflmap))),('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:response_code,negate:!f,params:(query:401),type:phrase),query:(match_phrase:(response_code:401))),('$state':(store:appState),meta:(alias:!n,disabled:!t,index:logstash,key:query,negate:!f,type:custom,value:'%7B%22wildcard%22:%7B%22request_path%22:%7B%22value%22:%22%2Fhttp*%22%7D%7D%7D'),query:(wildcard:(request_path:(value:'%2Fhttp*'))))),query:(language:kuery,query:''))`;
    makeBtn('Kibana NEO', () => _openKibanaNeo(neoOrigin, neoPath));
  }
}