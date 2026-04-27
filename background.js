// background.js
// Track the CPI Support Buddy popup window to ensure only one is open at a time.

console.log('background service worker initializing');

function getStoredWindowId() {
  return new Promise(resolve =>
    chrome.storage.local.get('converterWindowId', r =>
      resolve(r.converterWindowId ?? null)));
}

function setStoredWindowId(id) {
  chrome.storage.local.set({ converterWindowId: id });
}

function clearStoredWindowId() {
  chrome.storage.local.remove('converterWindowId');
}

async function ensureSingleWindow() {
  const storedId = await getStoredWindowId();

  if (storedId !== null) {
    try {
      await chrome.windows.update(storedId, { focused: true });
      console.log('window exists, focusing it', storedId);
      return;
    } catch {
      console.log('stored window id stale, clearing');
      clearStoredWindowId();
    }
  }

  // Fallback: scan all popup windows for an orphan with our URL
  const allWindows = await chrome.windows.getAll({ populate: true });
  const ourUrl = chrome.runtime.getURL('sidebar.html');
  for (const win of allWindows) {
    if (win.type === 'popup' && win.tabs?.some(t => t.url === ourUrl)) {
      console.log('found orphaned popup window, adopting', win.id);
      setStoredWindowId(win.id);
      await chrome.windows.update(win.id, { focused: true });
      return;
    }
  }

  // No existing window — create one
  chrome.windows.create({
    url: chrome.runtime.getURL('sidebar.html'),
    type: 'popup',
    width: 500,
    height: 500
  }, (win) => {
    setStoredWindowId(win.id);
    console.log('CPI buddy window created with id', win.id);
  });
}

// Post-mortem cleanup: if rapid clicks caused duplicate windows to slip through,
// close all but the earliest (lowest id) on every click.
async function closeDuplicateWindows() {
  const ourUrl = chrome.runtime.getURL('sidebar.html');
  const allWindows = await chrome.windows.getAll({ populate: true });
  const buddyWindows = allWindows.filter(
    w => w.type === 'popup' && w.tabs?.some(t => t.url === ourUrl)
  );
  if (buddyWindows.length <= 1) return;

  // Keep the earliest (lowest id) — it has been open longest and may have state loaded
  buddyWindows.sort((a, b) => a.id - b.id);
  const [keep, ...extras] = buddyWindows;
  console.log(`Closing ${extras.length} duplicate buddy window(s), keeping`, keep.id);
  setStoredWindowId(keep.id);
  for (const win of extras) {
    chrome.windows.remove(win.id).catch(() => {});
  }
  chrome.windows.update(keep.id, { focused: true }).catch(() => {});
}

chrome.action.onClicked.addListener(() => {
  console.log('action clicked - toggling CPI buddy window');
  ensureSingleWindow().then(() => closeDuplicateWindows());
});

// Clean up the tracked ID when the window is closed
chrome.windows.onRemoved.addListener(async (windowId) => {
  const storedId = await getStoredWindowId();
  if (windowId === storedId) {
    console.log('CPI buddy window was closed');
    clearStoredWindowId();
    // If a fetch was in progress, clear the lock and close the results tab
    const lock = await chrome.storage.session.get('iFlowsFetchInProgress');
    if (lock.iFlowsFetchInProgress && lock.iFlowsFetchInProgress > Date.now()) {
      chrome.storage.session.remove('iFlowsFetchInProgress');
      const tabData = await chrome.storage.session.get('iFlowsResultTabId');
      if (tabData.iFlowsResultTabId) {
        chrome.tabs.remove(tabData.iFlowsResultTabId).catch(() => {});
      }
    }
  }
});

// Clean up the results tab ID when the results tab is closed, and cancel any running fetch
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const data = await chrome.storage.session.get('iFlowsResultTabId');
  if (data.iFlowsResultTabId === tabId) {
    chrome.storage.session.remove('iFlowsResultTabId');
    // Notify the sidebar popup to cancel the in-progress fetch.
    // The sidebar lives in a popup window — query all tabs to find it.
    const ourUrl = chrome.runtime.getURL('sidebar.html');
    const allTabs = await chrome.tabs.query({});
    for (const tab of allTabs) {
      if (tab.url === ourUrl) {
        chrome.tabs.sendMessage(tab.id, { type: 'iflows-cancel' }).catch(() => {});
      }
    }
  }
});
