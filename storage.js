// ─── Storage key constants (window-scoped) ────────────────────────────────────

const STORAGE_KEY       = 'converterInput';
const SELECTED_TEXT_KEY = 'selectedTextForConversion';
const PARSED_VARS_KEY   = 'converterParsedVars';
const ACTIVE_TAB_KEY    = 'activeTab';
const KBA_INPUT_KEY     = 'kbaInput';
const XSEARCH_KEY       = 'xsearchInput';
const COMPONENT_KEY     = 'componentInput';
const SECTIONS_STATE_KEY = 'sectionCollapseState';
const SECTIONS_ORDER_KEY = 'sectionOrder';
const CUSTOM_DATA_KEY   = 'customLinksData';
const SNAPSHOT_KEY      = 'customLinksDataSnapshot';
const OPEN_FOREGROUND_KEY = 'openInForeground';
const HIDDEN_COLS_KEY   = 'hiddenColumnPatterns';

// ─── Storage module ───────────────────────────────────────────────────────────

const Storage = {

  saveState(rawInput) {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    chrome.storage.local.set({ [STORAGE_KEY]: rawInput, [PARSED_VARS_KEY]: state });
  },

  loadState(callback) {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      callback('', {});
      return;
    }
    chrome.storage.session.get([KBA_INPUT_KEY, XSEARCH_KEY, COMPONENT_KEY], (session) => {
      if (session[KBA_INPUT_KEY]) document.getElementById('kbaInput').value = session[KBA_INPUT_KEY];
      if (session[XSEARCH_KEY])  document.getElementById('xsearchInput').value = session[XSEARCH_KEY];
      if (session[COMPONENT_KEY]) document.getElementById('componentInput').value = session[COMPONENT_KEY];
    });
    chrome.storage.local.get([SELECTED_TEXT_KEY, STORAGE_KEY, PARSED_VARS_KEY, ACTIVE_TAB_KEY], (result) => {
      const parsed = result[PARSED_VARS_KEY] || {};
      let raw = '';
      if (result[SELECTED_TEXT_KEY]) {
        raw = result[SELECTED_TEXT_KEY];
        chrome.storage.local.remove([SELECTED_TEXT_KEY]);
      } else {
        raw = result[STORAGE_KEY] || '';
      }
      const savedTab = result[ACTIVE_TAB_KEY];
      if (savedTab) {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        const tabBtn = document.querySelector(`.tab[data-tab="${savedTab}"]`);
        const tabPanel = document.getElementById('tab-' + savedTab);
        if (tabBtn) tabBtn.classList.add('active');
        if (tabPanel) tabPanel.classList.add('active');
        const debugVars = document.getElementById('debugVars');
        if (savedTab !== 'converter' && debugVars) debugVars.style.display = 'none';
      }
      callback(raw, parsed);
    });
  },

  saveSectionOrder(orderedNames) {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    chrome.storage.local.set({ [SECTIONS_ORDER_KEY]: orderedNames });
  },

  saveCustomData(data) {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    chrome.storage.local.set({ [CUSTOM_DATA_KEY]: data });
    chrome.storage.local.remove([SNAPSHOT_KEY]);
  },

  applySectionOrder(data, savedOrder) {
    if (!savedOrder || !savedOrder.length) return data;
    const orderMap = new Map(savedOrder.map((name, i) => [name, i]));
    const MAX = savedOrder.length;
    return [...data].sort((a, b) => {
      const ia = orderMap.has(a.section) ? orderMap.get(a.section) : MAX;
      const ib = orderMap.has(b.section) ? orderMap.get(b.section) : MAX;
      if (ia !== ib) return ia - ib;
      return data.indexOf(a) - data.indexOf(b);
    });
  },

};
