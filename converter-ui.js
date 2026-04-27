// ─── Converter UI module ──────────────────────────────────────────────────────

// Cached preference: open tabs in foreground (active) or background
let _openInForeground = false;
if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  chrome.storage.local.get([OPEN_FOREGROUND_KEY], r => {
    _openInForeground = !!r[OPEN_FOREGROUND_KEY];
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && OPEN_FOREGROUND_KEY in changes) {
      _openInForeground = !!changes[OPEN_FOREGROUND_KEY].newValue;
    }
  });
}

const ConverterUI = {

  flashBtn(btn, tempText, tempClass, delay = 1500) {
    const original = btn.textContent;
    btn.style.minWidth = btn.offsetWidth + 'px';
    btn.classList.add(tempClass);
    btn.textContent = tempText;
    setTimeout(() => {
      btn.classList.remove(tempClass);
      btn.textContent = original;
      btn.style.minWidth = '';
    }, delay);
  },

  openURL(url) {
    if (!url) return;
    const full = /^https?:\/\//i.test(url) ? url : 'https://' + url;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url: full, active: _openInForeground });
    } else {
      window.open(full, '_blank');
    }
  },

  openInForeground() { return _openInForeground; },

  makeLinkRow(label, url, validationPassed, truncate = 0) {
    if (!url) return null;

    const row = document.createElement('div');
    row.className = 'kv';

    const k = document.createElement('div');
    k.className = 'key';
    k.textContent = label + ':';

    const v = document.createElement('div');
    v.className = 'value';
    v.textContent = (truncate && url.length > truncate) ? url.substring(0, truncate) + '...' : url;

    const copyBtn = document.createElement('button');
    copyBtn.className = 'actionBtn copyBtn';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(url);
      ConverterUI.flashBtn(copyBtn, 'Copied', 'copied');
    });

    const openBtn = document.createElement('button');
    openBtn.className = 'actionBtn openBtn';
    openBtn.textContent = 'Open';
    if (!validationPassed) openBtn.disabled = true;
    openBtn.addEventListener('click', () => ConverterUI.openURL(url));

    row.appendChild(k);
    row.appendChild(v);
    row.appendChild(copyBtn);
    row.appendChild(openBtn);
    return row;
  },

};
