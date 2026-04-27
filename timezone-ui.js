// ============================================================
//  SAP CPI Time Zone Converter Module
// ============================================================

const TimezoneUI = {
  TIMEZONE_LIST: [
    { label: "UTC",                        value: "UTC" },
    { label: "IST — India (+05:30)",       value: "Asia/Kolkata" },
    { label: "EST — New York (−05:00)",    value: "America/New_York" },
    { label: "CST — Chicago (−06:00)",     value: "America/Chicago" },
    { label: "MST — Denver (−07:00)",      value: "America/Denver" },
    { label: "PST — Los Angeles (−08:00)", value: "America/Los_Angeles" },
    { label: "GMT — London (±00:00)",      value: "Europe/London" },
    { label: "CET — Frankfurt (+01:00)",   value: "Europe/Berlin" },
    { label: "EET — Helsinki (+02:00)",    value: "Europe/Helsinki" },
    { label: "MSK — Moscow (+03:00)",      value: "Europe/Moscow" },
    { label: "GST — Dubai (+04:00)",       value: "Asia/Dubai" },
    { label: "PKT — Karachi (+05:00)",     value: "Asia/Karachi" },
    { label: "BST — Dhaka (+06:00)",       value: "Asia/Dhaka" },
    { label: "ICT — Bangkok (+07:00)",     value: "Asia/Bangkok" },
    { label: "CST — Shanghai (+08:00)",    value: "Asia/Shanghai" },
    { label: "JST — Tokyo (+09:00)",       value: "Asia/Tokyo" },
    { label: "AEST — Sydney (+10:00)",     value: "Australia/Sydney" },
    { label: "NZST — Auckland (+12:00)",   value: "Pacific/Auckland" },
    { label: "BRT — São Paulo (−03:00)",   value: "America/Sao_Paulo" },
    { label: "CAT — Johannesburg (+02:00)",value: "Africa/Johannesburg" },
    { label: "SGT — Singapore (+08:00)",   value: "Asia/Singapore" },
    { label: "HKT — Hong Kong (+08:00)",   value: "Asia/Hong_Kong" },
    { label: "KST — Seoul (+09:00)",       value: "Asia/Seoul" },
  ],

  init() {
    this.fromTzEl = document.getElementById("tzFrom");
    this.toTzEl = document.getElementById("tzTo");
    this.annotTzEl = document.getElementById("tzAnnotTz");
    this.timeInputEl = document.getElementById("tzInput");
    this.resultEl = document.getElementById("tzResult");
    this.inlineToggle = document.getElementById("tzInlineToggle");
    this.inlineBadge = document.getElementById("tzInlineBadge");

    this.populateSelects();
    this.startClocks();
    this.bindEvents();
    this.loadState();
  },

  populateSelects() {
    const systemTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const matchedSystem = this.TIMEZONE_LIST.find(t => t.value === systemTz);

    this.TIMEZONE_LIST.forEach(tz => {
      [this.fromTzEl, this.toTzEl, this.annotTzEl].forEach(sel => {
        const opt = document.createElement("option");
        opt.value = tz.value;
        opt.textContent = tz.label;
        sel.appendChild(opt);
      });
    });

    this.fromTzEl.value = matchedSystem ? systemTz : "Asia/Kolkata";
    this.toTzEl.value = "UTC";
    this.annotTzEl.value = "UTC";
  },

  startClocks() {
    const update = () => {
      const now = new Date();
      const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const sysTimeEl = document.getElementById("tzSysTime");
      const utcTimeEl = document.getElementById("tzUtcTime");
      if (sysTimeEl) sysTimeEl.textContent = now.toLocaleTimeString("en-US", { timeZone: sysTz, hour12: false });
      if (utcTimeEl) utcTimeEl.textContent = now.toISOString().slice(11,19);
    };
    update();
    setInterval(update, 1000);
  },

  bindEvents() {
    document.getElementById("tzConvertBtn").addEventListener("click", () => this.doConvert());
    this.timeInputEl.addEventListener("keydown", e => { if(e.key === "Enter") this.doConvert(); });
    document.getElementById("tzSwapBtn").addEventListener("click", () => {
      const tmp = this.fromTzEl.value;
      this.fromTzEl.value = this.toTzEl.value;
      this.toTzEl.value = tmp;
      if (this.timeInputEl.value) this.doConvert();
    });

    this.inlineToggle.addEventListener("change", () => this.handleToggle());
    this.annotTzEl.addEventListener("change", () => this.handleToggle());
  },

  loadState() {
    chrome.storage.local.get(["inlineEnabled", "annotationTz"], (data) => {
      const enabled = !!data.inlineEnabled;
      this.inlineToggle.checked = enabled;
      this.updateBadge(enabled);
      if (data.annotationTz) this.annotTzEl.value = data.annotationTz;
    });
  },

  handleToggle() {
    const enabled = this.inlineToggle.checked;
    this.updateBadge(enabled);
    chrome.storage.local.set({ inlineEnabled: enabled, annotationTz: this.annotTzEl.value });

    // FIX: Broadcast to all normal browser windows, not just the floating popup window
    chrome.tabs.query({ windowType: "normal" }, tabs => {
      tabs.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, {
          type: "TOGGLE_INLINE",
          enabled,
          annotationTz: this.annotTzEl.value
        }).catch(() => {}); // Catch safely ignores non-CPI tabs that don't have the script loaded
      });
    });
  },

  updateBadge(enabled) {
    this.inlineBadge.textContent = enabled ? "ON" : "OFF";
    this.inlineBadge.style.background = enabled ? "#e5f5ec" : "#f0f2f4";
    this.inlineBadge.style.color = enabled ? "#107e3e" : "#556b82";
  },

  doConvert() {
    const raw = this.timeInputEl.value.trim();
    if (!raw) {
      this.resultEl.textContent = "Enter date to convert";
      this.resultEl.style.color = "#556b82";
      return;
    }

    const parsed = this.parseDateTime(raw, this.fromTzEl.value);
    if (!parsed || isNaN(parsed)) {
      this.resultEl.textContent = "⚠ Invalid format";
      this.resultEl.style.color = "#d10000";
      return;
    }

    const converted = this.formatInTz(parsed, this.toTzEl.value);
    this.resultEl.textContent = converted;
    this.resultEl.style.color = "#107e3e";
  },

  parseDateTime(input, fromTz) {
    const MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5, jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
    let year, month, day, hours=0, minutes=0, seconds=0;

    // FIX: Match just a time format (e.g., "00:35:50" or "9:30 PM") and assume "today"
    const mTime = input.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (mTime) {
      const now = new Date();
      year = now.getFullYear();
      month = now.getMonth();
      day = now.getDate();
      hours = +mTime[1]; 
      minutes = +mTime[2]; 
      seconds = mTime[3] ? +mTime[3] : 0;
      if (mTime[4] && mTime[4].toUpperCase()==="PM" && hours!==12) hours+=12;
      if (mTime[4] && mTime[4].toUpperCase()==="AM" && hours===12) hours=0;
      return this.buildDateInTz(year, month, day, hours, minutes, seconds, fromTz);
    }

    const m0 = input.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (m0) {
      month = MONTHS[m0[1].toLowerCase().slice(0,3)];
      if (month === undefined) return null;
      year=+m0[3]; day=+m0[2]; hours=+m0[4]; minutes=+m0[5]; seconds=m0[6]?+m0[6]:0;
      if (m0[7] && m0[7].toUpperCase()==="PM" && hours!==12) hours+=12;
      if (m0[7] && m0[7].toUpperCase()==="AM" && hours===12) hours=0;
      return this.buildDateInTz(year,month,day,hours,minutes,seconds,fromTz);
    }

    const m1 = input.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m1) {
      year=+m1[1];month=+m1[2]-1;day=+m1[3]; hours=+m1[4];minutes=+m1[5];seconds=m1[6]?+m1[6]:0;
      return this.buildDateInTz(year,month,day,hours,minutes,seconds,fromTz);
    }

    const m2 = input.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (m2) {
      let d, mo;
      if (+m2[1] > 12) { d=+m2[1]; mo=+m2[2]-1; } else { d=+m2[1]; mo=+m2[2]-1; }
      year=+m2[3]; day=d; month=mo; hours=+m2[4];minutes=+m2[5];seconds=m2[6]?+m2[6]:0;
      if (m2[7] && m2[7].toUpperCase()==="PM" && hours!==12) hours+=12;
      if (m2[7] && m2[7].toUpperCase()==="AM" && hours===12) hours=0;
      return this.buildDateInTz(year,month,day,hours,minutes,seconds,fromTz);
    }

    try { const d = new Date(input); if (!isNaN(d)) return d; } catch(e) {}
    return null;
  },

  buildDateInTz(year,month,day,hours,minutes,seconds,tz) {
    const pad = n => String(n).padStart(2,'0');
    const isoStr = `${year}-${pad(month+1)}-${pad(day)}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    const approx = new Date(isoStr + 'Z'); 
    const tzFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12: false });
    const ref = new Date(approx);
    const parts = tzFmt.formatToParts(ref);
    const p = {}; parts.forEach(({type,value}) => p[type]=value);
    
    let tzHour = +p.hour;  if(tzHour===24) tzHour=0;
    const tzMs = Date.UTC(+p.year,+p.month-1,+p.day,tzHour,+p.minute,+p.second);
    const inputMs = Date.UTC(year,month,day,hours,minutes,seconds);
    return new Date(ref.getTime() + (inputMs - tzMs));
  },

  formatInTz(date, tz) {
    const opts = { timeZone: tz, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };
    const parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date);
    const p = {}; parts.forEach(({type,value}) => p[type]=value);
    let hr = +p.hour; if(hr===24)hr=0;
    const H = String(hr).padStart(2,'0');
    
    let abbr = tz;
    try {
      const tp = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(date);
      const tzn = tp.find(x=>x.type==='timeZoneName');
      if (tzn) abbr = tzn.value;
    } catch(e) {}
    
    return `${p.month} ${p.day}, ${p.year} ${H}:${p.minute}:${p.second} (${abbr})`;
  }
};

document.addEventListener('DOMContentLoaded', () => {
  TimezoneUI.init();
});