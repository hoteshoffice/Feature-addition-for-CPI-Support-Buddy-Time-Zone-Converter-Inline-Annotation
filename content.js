// ============================================================
//  SAP CPI Timezone Converter — content.js
//  Injected into CPI tenant pages to annotate timestamps inline
// ============================================================

(function () {
  "use strict";

  // ── State
  let annotationEnabled = false;
  let annotationTz = "UTC";
  let observer = null;
  const BADGE_CLASS = "cpi-tz-badge";
  const PROCESSED_CLASS = "cpi-tz-done";

  // Robust Regex to match CPI dates like "Apr 24, 2026, 18:20:14" or "Apr 24, 2026, 6:20:14 PM"
  const DATE_REGEX = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4},\s+\d{1,2}:\d{2}:\d{2}(?:\s*[AP]M)?\b/gi;

  // ── Load initial state from storage
  if (typeof chrome !== "undefined" && chrome.storage) {
    chrome.storage.local.get(["inlineEnabled", "annotationTz"], (data) => {
      annotationEnabled = !!data.inlineEnabled;
      annotationTz = data.annotationTz || "UTC";
      if (annotationEnabled) startAnnotating();
    });

    // Listen for toggle events from the popup
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "TOGGLE_INLINE") {
        annotationTz = msg.annotationTz || "UTC";
        if (msg.enabled && !annotationEnabled) {
          annotationEnabled = true;
          startAnnotating();
        } else if (!msg.enabled && annotationEnabled) {
          annotationEnabled = false;
          stopAnnotating();
          removeAllBadges();
        } else if (msg.enabled && annotationEnabled) {
          removeAllBadges();
          annotateAll();
        }
      }
    });
  }

  // ── Time Conversion Logic
  function convertTime(dateString, tz) {
    try {
      const d = new Date(dateString);
      if (isNaN(d.getTime())) return null;
      
      // Format to the target timezone
      return new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      }).format(d) + " " + tz;
    } catch (e) {
      return null;
    }
  }

  // ── Annotation Logic
  function annotateTextNode(node) {
    if (!node.nodeValue || !node.parentNode) return;
    
    let parent = node.parentNode;
    if (parent.nodeName === "SCRIPT" || parent.nodeName === "STYLE") return;
    if (parent.classList && (parent.classList.contains(BADGE_CLASS) || parent.classList.contains(PROCESSED_CLASS))) return;

    const matches = node.nodeValue.match(DATE_REGEX);
    if (!matches) return;

    // Prevent duplicate badges on the same element
    if (parent.querySelector("." + BADGE_CLASS)) return;

    matches.forEach(matchStr => {
      const converted = convertTime(matchStr, annotationTz);
      if (converted) {
        let badge = document.createElement("span");
        badge.className = BADGE_CLASS;
        badge.innerText = converted;
        
        // Safely insert the badge right after the timestamp
        if (parent.lastChild === node) {
             parent.appendChild(badge);
        } else {
             parent.insertBefore(badge, node.nextSibling);
        }
        parent.classList.add(PROCESSED_CLASS);
      }
    });
  }

  function walkAndAnnotate(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    let node;
    const textNodes = [];
    // Collect nodes first to avoid DOM mutation conflicts while walking
    while ((node = walker.nextNode())) {
      textNodes.push(node);
    }
    textNodes.forEach(annotateTextNode);
  }

  function annotateAll() {
    walkAndAnnotate(document.body);
  }

  function removeAllBadges() {
    document.querySelectorAll("." + BADGE_CLASS).forEach(el => el.remove());
    document.querySelectorAll("." + PROCESSED_CLASS).forEach(el => el.classList.remove(PROCESSED_CLASS));
  }

  // ── Observers (Handle dynamic SAP UI5 table loading)
  function startAnnotating() {
    annotateAll();
    if (observer) observer.disconnect();
    
    observer = new MutationObserver((mutations) => {
      if (!annotationEnabled) return;
      
      let shouldAnnotate = false;
      for (let mut of mutations) {
        if (mut.addedNodes.length > 0 || mut.type === "characterData") {
          shouldAnnotate = true;
          break;
        }
      }
      
      // Debounce the scan to prevent lagging the browser when CPI renders a huge table
      if (shouldAnnotate) {
        clearTimeout(window._cpiTzDebounce);
        window._cpiTzDebounce = setTimeout(() => {
          annotateAll();
        }, 400); 
      }
    });
    
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    
    // Also catch virtual scrolling events
    window.addEventListener("scroll", () => {
      clearTimeout(window._cpiTzDebounceScroll);
      window._cpiTzDebounceScroll = setTimeout(() => {
        if (annotationEnabled) annotateAll();
      }, 400);
    }, true);
  }

  function stopAnnotating() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }
})();