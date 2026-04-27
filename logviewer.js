// ── State ─────────────────────────────────────────────────────────────────────

const ViewerState = {
  allRows:      [],   // flat objects, one per hits.hits entry
  filteredRows: [],   // allRows after per-column filters applied
  columns:      [],   // [{ key: string, visible: boolean }]
  columnOrder:  [],   // ordered key strings (authoritative render sequence)
  filters:      {},   // { [columnKey]: string }
  currentPage:  1,
  pageSize:     100,
  reversed:     true, // default: newest-first (last entry on top)
};

// Drag state for column header reordering
let dragSrcKey    = null;
let _dragOverTh   = null;   // currently highlighted th (avoids querySelectorAll in dragover)
let _filterTimer  = null;   // debounce timer for column filter inputs

// ── Preferred column order ─────────────────────────────────────────────────────
// Columns matching these names (case-insensitive) are placed first, in this
// sequence. Any column not listed here follows alphabetically after them.
// Columns that are absent from the data are simply skipped.

const PREFERRED_COLUMN_ORDER = [
  '@timestamp',
  'application',
  'component_name',
  'message',
  'msg',
  'response_code',
  'response_status',
  'request_method',
  'method',
  'request_host',
  'request_path',
  'request',
  'process_id',
  'component_instance',
  'remote_user',
  'request_duration',
  'response_time_ms',
  'file_name',
  'type',
  'account',
  'loglevel',
  'thread',
  'correlation_id',
  'layer',
  'user_agent',
  'forwarded_for',
  'x_forwarded_for',
];

// Build a lookup: exact (case-sensitive) display name → priority index (lower = earlier)
const _preferredIndexMap = (() => {
  const map = new Map();
  // Deduplicate while preserving first occurrence order
  const seen = new Set();
  let idx = 0;
  for (const name of PREFERRED_COLUMN_ORDER) {
    if (!seen.has(name)) {
      map.set(name, idx++);
      seen.add(name);
    }
  }
  return map;
})();

// ── Default-hidden column patterns ────────────────────────────────────────────
// Columns whose display name matches any pattern here are hidden by default.
// Patterns are case-insensitive. Use * as a wildcard (prefix, suffix, or both).
// Edit this list to adjust which columns are hidden on file load.
// Note: columns listed in PREFERRED_COLUMN_ORDER are never hidden by default —
// they are always shown regardless of whether they match a pattern here.

const DEFAULT_HIDDEN_PATTERNS = [
  '@type',
  '@version',
  '_*',
  'app_id',
  'b3',
  'bundle*',
  'categories',
  'cf_app_id',
  'channel',
  'component_id',
  'component_type',
  'consumer_timestamp',
  'container_id',
  'context_id',
  'correlation.id',
  'csn_component',
  'CSNComponent',
  'custom',
  'DCComponent',
  'deployment',
  'dial_time_ms',
  'dispatcher_timestamp',
  'distributed.log',
  'dns_time_ms',
  'dsr_*',
  'exception_message',
  'exception_type',
  'extra_headers',
  'failed_*',
  'file_extension',
  'filter_*',
  'FlowName',
  'FlowStepDetail',
  'functionName',
  'host',
  'html5-*',
  'httpversion',
  'index',
  'job',
  'jp*',
  'json_data',
  'line',
  'log.name',
  'log_entry',
  'Mapping',
  'metadata',
  'organization_id',
  'organization_name',
  'origin_*',
  'plan_*',
  'process_instance_id',
  'process_type',
  'protocol',
  'raw_authz_id',
  'raw_cf_app_name',
  'request_id',
  'runtime',
  'sap*',
  'Script',
  'service_id',
  'service_instance_id',
  'service_name',
  'source_id',
  'source_instance',
  'source_type',
  'space_id',
  'space_name',
  'span_id',
  'stacktrace',
  'syslog*',
  't_timestamp',
  'tags',
  'tenant.name',
  'tenant_id',
  'tenant_subdomain',
  'thing*',
  'timestamp',
  'tls_time_ms',
  'trace_id',
  'unique_request_id',
  'user',
  'w3c*',
  'written_*',
  'x_b3_*',
  'x_cf_forwarded_url',
  'x_custom_host',
  'x_forwarded_proto',
  'x_scp_*',
  'x_ssl_client_session_id',
];

// Build regex array from a pattern list
function buildRegexes(patterns) {
  return patterns.map(p => {
    const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + escaped + '$', 'i');
  });
}

// Active regex set — rebuilt from storage (or defaults) on each file load
let _activeHiddenRegexes = buildRegexes(DEFAULT_HIDDEN_PATTERNS);

// Canvas used for text-width measurement (created once, never added to DOM)
const _measureCanvas = document.createElement('canvas');
const _measureCtx    = _measureCanvas.getContext('2d');
_measureCtx.font     = '12px Arial, Helvetica, sans-serif';

// Usable label width in one grid cell:
//   200px cell - 16px drag handle - 16px checkbox - ~20px gaps/padding = ~148px
const CELL_LABEL_WIDTH = 148;

function needsSpan2(displayName) {
  return _measureCtx.measureText(displayName).width > CELL_LABEL_WIDTH;
}

function isDefaultHidden(displayName) {
  // Columns in the preferred list are always shown by default
  if (_preferredIndexMap.has(displayName)) return false;
  return _activeHiddenRegexes.some(re => re.test(displayName));
}

// Sort column keys: preferred fields first (in spec order), then the rest alphabetically.
function sortColumnKeys(keys) {
  const preferred = [];
  const rest      = [];

  keys.forEach(key => {
    const name = displayKey(key);
    if (_preferredIndexMap.has(name)) {
      preferred.push(key);
    } else {
      rest.push(key);
    }
  });

  preferred.sort((a, b) => {
    const ai = _preferredIndexMap.get(displayKey(a));
    const bi = _preferredIndexMap.get(displayKey(b));
    return ai - bi;
  });

  rest.sort((a, b) => displayKey(a).localeCompare(displayKey(b)));

  return [...preferred, ...rest];
}

// ── Upload ────────────────────────────────────────────────────────────────────

function initUpload() {
  const fileInput  = document.getElementById('fileInput');
  const uploadZone = document.getElementById('uploadZone');

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) readFile(file);
  });

  uploadZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadZone.classList.add('drag-over');
  });
  uploadZone.addEventListener('dragleave', () => {
    uploadZone.classList.remove('drag-over');
  });
  uploadZone.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadZone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) readFile(file);
  });
}

function readFile(file) {
  const reader = new FileReader();
  reader.onload  = (e) => parseLogFile(e.target.result, file.name);
  reader.onerror = ()  => showUploadError('Failed to read file.');
  reader.readAsText(file);
}

function parseLogFile(text, filename) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    showUploadError('Invalid JSON — could not parse the file.');
    return;
  }

  const hits = parsed?.hits?.hits;
  if (!Array.isArray(hits)) {
    showUploadError('Unexpected format: expected hits.hits to be an array.');
    return;
  }
  if (hits.length === 0) {
    showUploadError('File parsed successfully but hits.hits is empty.');
    return;
  }

  // Load user-saved pattern override from storage before deriving columns
  chrome.storage.local.get(['hiddenColumnPatterns'], (result) => {
    if (result.hiddenColumnPatterns !== undefined) {
      const patterns = result.hiddenColumnPatterns
        .split('\n')
        .map(s => s.trim())
        .filter(s => s.length > 0);
      _activeHiddenRegexes = buildRegexes(patterns);
    } else {
      _activeHiddenRegexes = buildRegexes(DEFAULT_HIDDEN_PATTERNS);
    }
    initViewer(hits, filename);
  });
}

function showUploadError(msg) {
  const el = document.getElementById('uploadError');
  el.textContent = msg;
  el.style.display = '';
}

// ── Data helpers ──────────────────────────────────────────────────────────────

// Flatten one hits.hits entry into a plain object.
// Top-level ES meta fields (_index, _id, _score, _type) are stored with a
// __meta__ prefix so they don't collide with _source field names.
function flattenEntry(entry) {
  const row = {};
  ['_index', '_type', '_id', '_score'].forEach(k => {
    if (k in entry) row['__meta__' + k] = entry[k];
  });
  const src = entry._source || entry;
  Object.assign(row, src);
  return row;
}

function flattenHits(hits) {
  return hits.map(flattenEntry);
}

// Collect all unique column keys from the raw hits array.
// Source keys come first; __meta__ keys go last, then the whole set is sorted
// using the preferred-order + alphabetic scheme.
function deriveColumns(hits) {
  const srcSet  = new Set();
  const metaSet = new Set();

  hits.forEach((entry) => {
    ['_index', '_type', '_id', '_score'].forEach(k => {
      if (k in entry) metaSet.add('__meta__' + k);
    });
    const src = entry._source || entry;
    Object.keys(src).forEach(k => srcSet.add(k));
  });

  const allKeys = sortColumnKeys([...srcSet, ...metaSet]);

  return allKeys.map(key => ({ key, visible: !isDefaultHidden(displayKey(key)) }));
}

// Display-friendly column name (strips the internal __meta__ prefix)
function displayKey(key) {
  return key.startsWith('__meta__') ? key.slice(8) : key;
}

// Stringify a cell value for display / filtering
function cellStr(val) {
  if (val == null)             return '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

// ── Initialise viewer ─────────────────────────────────────────────────────────

function initViewer(hits, filename) {
  ViewerState.allRows     = flattenHits(hits);
  ViewerState.columns     = deriveColumns(hits);
  ViewerState.columnOrder = ViewerState.columns.map(c => c.key);
  ViewerState.filters     = {};
  ViewerState.currentPage = 1;
  ViewerState.pageSize    = parseInt(document.getElementById('pageSizeSelect').value, 10);
  ViewerState.reversed    = true;

  applyFilters();

  document.getElementById('fileLabel').textContent       = filename;
  document.getElementById('rowCount').textContent        =
    `${ViewerState.allRows.length.toLocaleString()} entries`;
  document.getElementById('reverseOrderBtn').textContent = 'Oldest First';

  document.getElementById('uploadZone').style.display = 'none';
  document.getElementById('viewerApp').style.display  = '';

  renderColumnPanel();
  renderTableHeader();
  renderPage();
}

// ── Filtering ─────────────────────────────────────────────────────────────────

function applyFilters() {
  const filters    = ViewerState.filters;
  const hasFilters = Object.values(filters).some(v => v.trim() !== '');

  if (!hasFilters) {
    ViewerState.filteredRows = ViewerState.allRows;
    return;
  }

  ViewerState.filteredRows = ViewerState.allRows.filter((row) =>
    Object.entries(filters).every(([col, term]) => {
      if (!term.trim()) return true;
      return cellStr(row[col]).toLowerCase().includes(term.toLowerCase());
    })
  );
}

function onFilterChange(col, value) {
  if (value.trim() === '') {
    delete ViewerState.filters[col];
  } else {
    ViewerState.filters[col] = value;
  }
  ViewerState.currentPage = 1;
  applyFilters();
  renderPage();
  updatePaginationBar();
}

// ── Column hide (from header x button) ───────────────────────────────────────

function hideColumn(key) {
  const col = ViewerState.columns.find(c => c.key === key);
  if (col) col.visible = false;
  renderColumnPanel();   // keep panel in sync
  renderTableHeader();
  renderPage();
}

// ── Table header with drag-and-drop + x button ────────────────────────────────

function renderTableHeader() {
  const headerRow = document.getElementById('headerRow');
  headerRow.innerHTML = '';

  const visibleCols = getVisibleCols();

  visibleCols.forEach(({ key }) => {
    const th = document.createElement('th');
    th.dataset.col   = key;
    th.draggable     = true;

    // ── Top row: label + x button ──
    const topRow = document.createElement('div');
    topRow.className = 'col-header-top';

    const label = document.createElement('div');
    label.className   = 'col-label';
    label.textContent = displayKey(key);
    label.title       = displayKey(key);

    const xBtn = document.createElement('button');
    xBtn.className   = 'col-hide-btn';
    xBtn.textContent = '\u00d7';   // ×
    xBtn.title       = 'Hide column';
    xBtn.addEventListener('click', (e) => {
      e.stopPropagation();   // don't interfere with drag
      hideColumn(key);
    });

    topRow.appendChild(label);
    topRow.appendChild(xBtn);

    // ── Filter input ──
    const filterInput = document.createElement('input');
    filterInput.type        = 'text';
    filterInput.className   = 'col-filter';
    filterInput.placeholder = 'filter\u2026';
    filterInput.value       = ViewerState.filters[key] || '';
    filterInput.addEventListener('input', () => {
      clearTimeout(_filterTimer);
      _filterTimer = setTimeout(() => onFilterChange(key, filterInput.value), 150);
    });
    // Prevent drag from starting when user clicks into the filter input
    filterInput.addEventListener('mousedown', (e) => e.stopPropagation());

    th.appendChild(topRow);
    th.appendChild(filterInput);

    // ── Drag-and-drop handlers ──
    th.addEventListener('dragstart', (e) => {
      dragSrcKey = key;
      th.classList.add('col-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', key);
    });

    th.addEventListener('dragend', () => {
      th.classList.remove('col-dragging');
      if (_dragOverTh) { _dragOverTh.classList.remove('col-drag-over'); _dragOverTh = null; }
    });

    th.addEventListener('dragover', (e) => {
      if (dragSrcKey && dragSrcKey !== key) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (_dragOverTh !== th) {
          if (_dragOverTh) _dragOverTh.classList.remove('col-drag-over');
          th.classList.add('col-drag-over');
          _dragOverTh = th;
        }
      }
    });

    th.addEventListener('dragleave', () => {
      th.classList.remove('col-drag-over');
      if (_dragOverTh === th) _dragOverTh = null;
    });

    th.addEventListener('drop', (e) => {
      e.preventDefault();
      th.classList.remove('col-drag-over');
      if (_dragOverTh === th) _dragOverTh = null;
      if (!dragSrcKey || dragSrcKey === key) return;
      reorderColumn(dragSrcKey, key);
      dragSrcKey = null;
    });

    headerRow.appendChild(th);
  });
}

// Move dragSrcKey to the position of targetKey in columnOrder
function reorderColumn(srcKey, targetKey) {
  const order   = ViewerState.columnOrder;
  const srcIdx  = order.indexOf(srcKey);
  const tgtIdx  = order.indexOf(targetKey);
  if (srcIdx === -1 || tgtIdx === -1) return;
  order.splice(srcIdx, 1);
  // Re-find targetKey index after removal
  const newTgt = order.indexOf(targetKey);
  order.splice(newTgt, 0, srcKey);
  renderColumnPanel();
  renderTableHeader();
  renderPage();
}

// ── Row rendering (pagination) ────────────────────────────────────────────────

function getVisibleCols() {
  return ViewerState.columnOrder
    .map(key => ViewerState.columns.find(c => c.key === key))
    .filter(c => c && c.visible);
}

function renderPage() {
  const body      = document.getElementById('logBody');
  const noResults = document.getElementById('noResults');
  body.innerHTML  = '';

  const { filteredRows, currentPage, pageSize } = ViewerState;

  const total = filteredRows.length;

  if (total === 0) {
    noResults.style.display = '';
    updatePaginationBar();
    return;
  }
  noResults.style.display = 'none';

  let page;
  if (ViewerState.reversed) {
    const revEnd   = total - (currentPage - 1) * pageSize;
    const revStart = Math.max(0, revEnd - pageSize);
    page = filteredRows.slice(revStart, revEnd).reverse();
  } else {
    const start = (currentPage - 1) * pageSize;
    const end   = Math.min(start + pageSize, total);
    page = filteredRows.slice(start, end);
  }
  const visibleCols = getVisibleCols().map(c => c.key);

  const frag = document.createDocumentFragment();

  page.forEach((row) => {
    const tr = document.createElement('tr');

    // Click to highlight / un-highlight the row
    tr.addEventListener('click', () => tr.classList.toggle('row-highlighted'));

    visibleCols.forEach((key) => {
      const td  = document.createElement('td');
      const str = cellStr(row[key]);
      td.textContent = str;
      td.title       = str;
      tr.appendChild(td);
    });
    frag.appendChild(tr);
  });

  body.appendChild(frag);
  updatePaginationBar();
}

// ── Pagination ────────────────────────────────────────────────────────────────

function updatePaginationBar() {
  const { filteredRows, currentPage, pageSize } = ViewerState;
  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));

  document.getElementById('pageInfo').textContent =
    `Page ${currentPage} of ${totalPages}  (${filteredRows.length.toLocaleString()} rows)`;

  document.getElementById('prevPageBtn').disabled = currentPage <= 1;
  document.getElementById('nextPageBtn').disabled = currentPage >= totalPages;
}

function goToPage(delta) {
  const totalPages = Math.max(1, Math.ceil(ViewerState.filteredRows.length / ViewerState.pageSize));
  ViewerState.currentPage = Math.max(1, Math.min(ViewerState.currentPage + delta, totalPages));
  renderPage();
}

// ── Column panel ──────────────────────────────────────────────────────────────

function renderColumnPanel() {
  const list = document.getElementById('columnList');
  list.innerHTML = '';

  let panelDragSrcIdx = null;

  ViewerState.columnOrder.forEach((key, idx) => {
    const col = ViewerState.columns.find(c => c.key === key);
    if (!col) return;

    const li = document.createElement('li');
    li.className   = 'column-item';
    if (needsSpan2(displayKey(key))) li.classList.add('span-2');
    li.dataset.key = key;
    li.draggable   = true;

    // Visibility checkbox
    const cb = document.createElement('input');
    cb.type    = 'checkbox';
    cb.id      = 'col-cb-' + idx;
    cb.checked = col.visible;
    cb.addEventListener('change', () => {
      col.visible = cb.checked;
      renderTableHeader();
      renderPage();
    });

    // Label
    const lbl = document.createElement('label');
    lbl.htmlFor     = cb.id;
    lbl.className   = 'column-item-label';
    lbl.textContent = displayKey(key);
    lbl.title       = displayKey(key);

    // Drag handle icon
    const handle = document.createElement('span');
    handle.className   = 'col-drag-handle';
    handle.textContent = '\u2630';   // ☰
    handle.title       = 'Drag to reorder';

    li.appendChild(handle);
    li.appendChild(cb);
    li.appendChild(lbl);
    list.appendChild(li);

    // Panel drag-and-drop (reorder within the panel list)
    li.addEventListener('dragstart', (e) => {
      panelDragSrcIdx = idx;
      li.classList.add('col-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', key);
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('col-dragging');
      list.querySelectorAll('li').forEach(el => el.classList.remove('col-drag-over'));
    });
    li.addEventListener('dragover', (e) => {
      if (panelDragSrcIdx !== null && panelDragSrcIdx !== idx) {
        e.preventDefault();
        list.querySelectorAll('li').forEach(el => el.classList.remove('col-drag-over'));
        li.classList.add('col-drag-over');
      }
    });
    li.addEventListener('dragleave', () => li.classList.remove('col-drag-over'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('col-drag-over');
      if (panelDragSrcIdx === null || panelDragSrcIdx === idx) return;
      const srcKey = ViewerState.columnOrder[panelDragSrcIdx];
      reorderColumn(srcKey, key);   // reorderColumn handles full re-render
      panelDragSrcIdx = null;
    });
  });
}

// ── Reset ─────────────────────────────────────────────────────────────────────

function resetViewer() {
  ViewerState.allRows      = [];
  ViewerState.filteredRows = [];
  ViewerState.columns      = [];
  ViewerState.columnOrder  = [];
  ViewerState.filters      = {};
  ViewerState.currentPage  = 1;
  ViewerState.reversed     = true;
  dragSrcKey = null;

  document.getElementById('fileInput').value                = '';
  document.getElementById('uploadError').style.display      = 'none';
  document.getElementById('columnPanel').style.display      = 'none';
  document.getElementById('reverseOrderBtn').textContent    = 'Oldest First';
  document.getElementById('viewerApp').style.display        = 'none';
  document.getElementById('uploadZone').style.display       = '';
}

// ── Event listeners ───────────────────────────────────────────────────────────

function initEventListeners() {
  document.getElementById('prevPageBtn').addEventListener('click', () => goToPage(-1));
  document.getElementById('nextPageBtn').addEventListener('click', () => goToPage(+1));

  document.getElementById('pageSizeSelect').addEventListener('change', (e) => {
    ViewerState.pageSize    = parseInt(e.target.value, 10);
    ViewerState.currentPage = 1;
    renderPage();
  });

  document.getElementById('resetFileBtn').addEventListener('click', resetViewer);

  document.getElementById('reverseOrderBtn').addEventListener('click', () => {
    ViewerState.reversed    = !ViewerState.reversed;
    ViewerState.currentPage = 1;
    document.getElementById('reverseOrderBtn').textContent =
      ViewerState.reversed ? 'Oldest First' : 'Newest First';
    renderPage();
    updatePaginationBar();
  });

  document.getElementById('toggleColumnsBtn').addEventListener('click', () => {
    const panel = document.getElementById('columnPanel');
    panel.style.display = panel.style.display === 'none' ? '' : 'none';
  });
}

// ── Entry point ───────────────────────────────────────────────────────────────

initUpload();
initEventListeners();
