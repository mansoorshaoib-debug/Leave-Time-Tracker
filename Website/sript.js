/* =========================================================
   OTHTECH Leave Portal
   - Data comes from Google Sheet via Apps Script (API_URL)
   - Annual leaves: 10 per person
   - Extra leaves: off-day work (sheet) + overtime (every 8h = 1, monthly)
   - Two sections: Leaves · Working Hours (Daily / Weekly / Monthly)
   ========================================================= */

const API_URL = "https://script.google.com/macros/s/AKfycbx-whgnAdu_84LhUL879oUYJ0q5grGgHSHreq4UCMnrCvWmvApuBcU_MRdSV5URX3513Q/exec";
const ANNUAL_LEAVES = 10;
const OT_HISTORY_WEEKS = 9;   // Overtime history: ~2 months of weeks (server sends the same)

let data = {};      // admin: sab employees (passwords ke baghair)
let adminIssues = [];
const $ = id => document.getElementById(id);

/* ---------------- helpers ---------------- */
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
const parseDate = d => {
  if(d == null || d === "") return null;
  const s = String(d).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);                 // 2026-02-14
  if(m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]+)[-\s/,]*(\d{4})$/);        // 14-Feb-2026, 01-June-2026
  if(m){ const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()); if(mi > -1) return new Date(+m[3], mi, +m[1]); }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);                    // 14/02/2026 (day first)
  if(m) return new Date(+m[3], +m[2] - 1, +m[1]);
  const p = new Date(s);
  return Number.isNaN(p.getTime()) ? null : p;
};
const sortByDate = (a, b) => (parseDate(a.date)?.getTime() || 0) - (parseDate(b.date)?.getTime() || 0);
const fmtLong = d => { const p = parseDate(d); return p ? p.toLocaleDateString("en-GB", { weekday:"long", day:"numeric", month:"long", year:"numeric" }) : (d || "—"); };
const initials = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase();
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

/* Pick the first key that exists on an object (case/format tolerant) */
function pick(obj, keys){
  if(!obj) return undefined;
  const map = {};
  Object.keys(obj).forEach(k => map[k.toLowerCase().replace(/[\s_-]/g, "")] = obj[k]);
  for(const k of keys){
    const v = map[k.toLowerCase().replace(/[\s_-]/g, "")];
    if(v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

const EXTRA_KEYS = ["extraLeaves", "extra", "extraLeave", "extraLeavesList", "offDays", "offDayWork", "offDayWorked", "compLeaves", "compensatoryLeaves", "earnedLeaves", "bonusLeaves"];
const isExtraType = t => /extra|off\s*day|comp|earn|bonus/i.test(String(t || ""));

/* Turn any shape of extra-leave data into { count, items[] }
   Supports: a number (3), a string ("3"), an array of dates,
   an array of {date, reason, days}, or leaves tagged type:"extra". */
function getExtra(emp){
  const raw = pick(emp, EXTRA_KEYS);
  let items = [];
  let count = 0;

  if(Array.isArray(raw)){
    items = raw.map(x => (typeof x === "object" && x !== null)
      ? { date: pick(x, ["date", "offDay", "workedOn", "day"]), reason: pick(x, ["reason", "note", "remarks", "description", "work"]), days: num(pick(x, ["days", "count", "qty", "leaves"])) || 1 }
      : { date: x, reason: "", days: 1 });
    count = items.reduce((s, i) => s + i.days, 0);
  } else if(raw !== undefined){
    count = num(raw);
  }

  // leaves tagged as extra inside the normal list
  (emp.leaves || []).filter(l => isExtraType(l.type)).forEach(l => {
    items.push({ date: l.date, reason: l.reason, days: num(l.days) || 1 });
    count += num(l.days) || 1;
  });

  // explicit count column wins if the sheet sends one
  const explicit = pick(emp, ["extraCount", "extraTotal", "totalExtra", "extraLeavesCount"]);
  if(explicit !== undefined) count = num(explicit);

  items.sort(sortByDate);

  // plain number typed in the Leaves tab "Extra Leaves" column (no date)
  const manual = num(pick(emp, ["extraManual"]));
  if(manual){
    items.push({ date: null, reason: "Added by admin", days: manual, noDate: true });
    count += manual;
  }

  return { count, items };
}

function getUsed(emp){
  return (emp.leaves || []).filter(l => !isExtraType(l.type)).slice().sort(sortByDate);
}

function summary(emp){
  const L = ledgerOf(emp);
  if(L){                                                              // server ka saal wala hisaab (Leaves.gs) — sirf is saal ka
    const c = L.current, its = c.items || [];
    const used = its.filter(i => i.kind === "taken").map(i => ({ date: i.date, reason: i.label, emergency: !!i.emergency }));
    const extraItems = its.filter(i => i.kind === "extra").map(i => ({ date: i.date || null, reason: i.label, days: i.delta, noDate: !i.date }));
    return { ledger: L, year: c.year, opening: c.opening, carried: c.carried, used, usedCount: c.taken,
      extra: { count: c.extra, items: extraItems }, otRewards: c.earned, otCut: c.cut, extraAll: c.extra + c.earned,
      total: c.opening + c.extra + c.earned - c.cut, remaining: c.closing, pending: c.pending, emUsed: c.emergencyUsed, emLeft: c.emergencyLeft };
  }
  const used = getUsed(emp);
  const usedCount = used.reduce((s, l) => s + (num(l.days) || 1), 0);
  const extra = getExtra(emp);
  const mm = attModel(emp);
  const otRewards = mm.rewards.reduce((t, r) => t + r.days, 0);   // har 8h overtime = +1 leave
  const otCut = mm.cuts.length;                                    // har 8h short = −1 paid leave
  const extraAll = extra.count + otRewards;
  const total = ANNUAL_LEAVES + extraAll - otCut;
  return { used, usedCount, extra, otRewards, otCut, extraAll, total, remaining: total - usedCount };
}

/* ---------------- data ----------------
   Password ab server (Apps Script) par check hota hai.
   Browser ko sirf login karne wale ka data milta hai. */
const NET_ERR = "Could not connect. Check your internet and try again.";
async function api(body, waitMs){
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), waitMs || 40000) : null;     // atka hua request refresh na rok de
  try{
    const r = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },   // simple request: CORS preflight nahi
      body: JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined
    });
    const j = await r.json();
    if(j && j.holidays && typeof ATT !== "undefined") ATT.HOLIDAYS = j.holidays;       // Holidays tab (public chuttiyan)
    return j;
  }catch(err){
    console.error("API error", err);
    return { ok:false, net:true, error: NET_ERR };
  }finally{ if(timer) clearTimeout(timer); }
}

/* ---------------- icons ---------------- */
const I = {
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7z"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.9 17.9A10.4 10.4 0 0 1 12 19c-6.4 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9M9.9 5.2A9.6 9.6 0 0 1 12 5c6.4 0 10 7 10 7a18.6 18.6 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M2 2l20 20"/></svg>`,
  cal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  hour: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 2h12M6 22h12M7 2v4l5 6-5 6v4M17 2v4l-5 6 5 6v4"/></svg>`,
  users: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/></svg>`,
  chev: `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`,
};

/* =========================================================
   LIVE WALLPAPER + THEME
   ========================================================= */
(function setupChrome(){
  const wall = document.createElement("div");
  wall.className = "wallpaper";
  wall.innerHTML = `<div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div><div class="blob b4"></div><div class="blob b5"></div>`;
  const grain = document.createElement("div");
  grain.className = "grain";
  document.body.prepend(grain);
  document.body.prepend(wall);

  // parallax: wallpaper follows the mouse / phone tilt (like iOS depth effect)
  const move = (x, y) => {
    wall.style.setProperty("--px", `${x * -28}px`);
    wall.style.setProperty("--py", `${y * -28}px`);
  };
  window.addEventListener("pointermove", e => move(e.clientX / innerWidth - .5, e.clientY / innerHeight - .5), { passive:true });
  window.addEventListener("deviceorientation", e => {
    if(e.gamma == null) return;
    move(Math.max(-1, Math.min(1, e.gamma / 30)) / 2, Math.max(-1, Math.min(1, (e.beta - 45) / 30)) / 2);
  }, { passive:true });

  // theme toggle
  const bar = document.createElement("div");
  bar.className = "topbar";
  bar.innerHTML = `<button class="icon-btn" id="themeBtn" aria-label="Toggle light / dark"></button>`;
  document.body.appendChild(bar);

  const root = document.documentElement;
  const sysDark = matchMedia("(prefers-color-scheme: dark)");
  let saved = null;
  try{ saved = localStorage.getItem("ot-theme"); }catch(e){}
  if(saved) root.dataset.theme = saved;

  const isDark = () => root.dataset.theme ? root.dataset.theme === "dark" : sysDark.matches;
  const paint = () => { $("themeBtn").innerHTML = isDark() ? I.sun : I.moon; };
  paint();
  sysDark.addEventListener?.("change", paint);
  $("themeBtn").onclick = () => {
    root.dataset.theme = isDark() ? "light" : "dark";
    try{ localStorage.setItem("ot-theme", root.dataset.theme); }catch(e){}
    paint();
  };

  // lock-screen clock
  const clock = document.querySelector(".lock-clock");
  if(clock){
    const tick = () => {
      const n = new Date();
      clock.querySelector(".date").textContent = n.toLocaleDateString("en-GB", { weekday:"long", day:"numeric", month:"long" });
      const h = n.getHours() % 12 || 12, mm = String(n.getMinutes()).padStart(2, "0");      // 12 ghante wali ghari
      clock.querySelector(".time").innerHTML = `${h}:${mm}<span class="ampm">${n.getHours() < 12 ? "AM" : "PM"}</span>`;
    };
    tick(); setInterval(tick, 1000);
  }

  // password eye icon
  const t = $("togglePass");
  if(t) t.innerHTML = I.eye;
})();

function togglePassword(){
  const input = $("code"), toggle = $("togglePass");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  toggle.classList.toggle("active", show);
  toggle.innerHTML = show ? I.eyeOff : I.eye;
}

/* ---------------- UI pieces ---------------- */
const notice = msg => `<div class="notice"><span class="dot"></span>${esc(msg)}</div>`;

async function withLoading(btn, label, fn){
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span>${label}`;
  try{ await fn(); } finally { btn.disabled = false; btn.innerHTML = old; }
}

function calBadge(date, green){
  const p = parseDate(date);
  const m = p ? MONTHS[p.getMonth()] : "—";
  const d = p ? p.getDate() : "?";
  return `<div class="cal${green ? " green" : ""}"><span class="m">${m}</span><span class="d">${d}</span></div>`;
}

function leaveList(items, kind){
  if(!items.length){
    return `<div class="list"><p class="empty-note">${kind === "extra" ? "No extra leaves earned yet." : "No leaves taken yet."}</p></div>`;
  }
  return `<div class="list">${items.map((l, i) => `
    <div class="list-item" style="animation-delay:${i * 40}ms">
      ${l.noDate ? `<div class="cal green"><span class="m">Extra</span><span class="d">+</span></div>` : calBadge(l.date, kind === "extra")}
      <div class="li-body">
        <div class="li-title">${esc(l.reason) || (kind === "extra" ? "Worked on off day" : "Leave")}</div>
        <div class="li-sub">${l.noDate ? "Extra leaves added in sheet" : esc(fmtLong(l.date))}</div>
      </div>
      ${kind === "extra" ? `<span class="badge">+${l.days || 1}</span>` : (num(l.days) > 1 ? `<span class="badge red">${num(l.days)} days</span>` : "")}
    </div>`).join("")}</div>`;
}

function ring(s){
  const R = 52, C = 2 * Math.PI * R;
  const usedPct = s.total ? Math.min(1, s.usedCount / s.total) : 0;
  const extraPct = s.total ? s.extraAll / s.total : 0;
  return `
    <div class="ring">
      <svg viewBox="0 0 120 120">
        <defs>
          <linearGradient id="gUsed" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--blue)"/><stop offset="1" stop-color="var(--purple)"/></linearGradient>
        </defs>
        <circle class="track" cx="60" cy="60" r="${R}" fill="none" stroke-width="12"/>
        <circle class="prog" cx="60" cy="60" r="${R}" fill="none" stroke="var(--green)" stroke-opacity=".35" stroke-width="12" stroke-linecap="round"
          stroke-dasharray="${C}" stroke-dashoffset="${C}" data-target="${C * (1 - Math.min(extraPct, 1 - usedPct))}"
          style="transform:rotate(${usedPct * 360}deg); transform-origin:60px 60px; ${extraPct ? "" : "display:none"}"/>
        <circle class="prog" cx="60" cy="60" r="${R}" fill="none" stroke="${s.remaining < 0 ? "var(--red)" : "url(#gUsed)"}" stroke-width="12" stroke-linecap="round"
          stroke-dasharray="${C}" stroke-dashoffset="${C}" data-target="${C * (1 - usedPct)}"/>
      </svg>
      <div class="center"><div><b class="count-up${s.remaining < 0 ? " neg" : ""}" data-to="${s.remaining}">0</b><small>${s.remaining < 0 ? "Over limit" : "Left"}</small></div></div>
    </div>`;
}

function animateNumbers(scope){
  requestAnimationFrame(() => requestAnimationFrame(() => {
    scope.querySelectorAll(".prog[data-target]").forEach(c => c.style.strokeDashoffset = c.dataset.target);
    scope.querySelectorAll(".bar i[data-w], .pbar i[data-w]").forEach(b => b.style.width = b.dataset.w);
  }));
  scope.querySelectorAll(".count-min").forEach(el => {          // "+8h 13m" bhi gin kar barhe
    const to = num(el.dataset.min), start = performance.now(), dur = 1400;
    const step = t => { const k = Math.min(1, (t - start) / dur), e = 1 - Math.pow(1 - k, 3), v = Math.round(to * e);
      el.textContent = v ? signed(v) : "0m"; if(k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  scope.querySelectorAll(".count-up").forEach(el => {
    const to = num(el.dataset.to), start = performance.now(), dur = 1100;
    const step = t => {
      const k = Math.min(1, (t - start) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(to * e * 10) / 10;
      if(k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/* segmented control: 2 ya zyada tabs */
function segmented(id, ...labels){
  return `
    <div class="segmented" id="${id}" data-active="0" style="--n:${labels.length}">
      <span class="thumb"></span>
      ${labels.map((l, i) => `<button type="button" class="${i ? "" : "on"}" data-i="${i}">${l}</button>`).join("")}
    </div>`;
}
function wireSegmented(id, panes){
  const seg = $(id);
  seg.querySelectorAll("button").forEach(btn => btn.onclick = () => {
    const i = btn.dataset.i;
    seg.dataset.active = i;
    seg.style.setProperty("--i", i);
    seg.querySelectorAll("button").forEach(b => b.classList.toggle("on", b === btn));
    panes.forEach((p, idx) => $(p).hidden = String(idx) !== i);
  });
}

/* =========================================================
   EMPLOYEE LOGIN
   ========================================================= */
function login(){
  const btn = document.querySelector("button.primary");
  if(btn.disabled) return;                       // Enter do dafa daba diya
  withLoading(btn, "Signing in…", async () => {
    const id = $("empId").value.trim();
    const pass = $("code").value.trim();
    if(!id || !pass) return ($("result").innerHTML = notice("Enter your ID and password"));
    const res = await api({ action:"login", id, pass });
    if(!res.ok){ forgetLogin("ot-emp"); return ($("result").innerHTML = notice(res.error || "Login failed")); }
    rememberLogin("ot-emp", { id, pass });
    rememberLogin("ot-emp-data", res.employee);
    showEmployee(res.employee);
    startAutoRefresh(id, pass, res.employee);
  });
}

/* ---------- Refresh par sign out na ho ----------
   Login sirf is browser TAB mein yaad rehta hai (sessionStorage): tab band = sign out.
   "Sign out" dabane par bhi mit jata hai. */
function rememberLogin(key, v){ try{ sessionStorage.setItem(key, JSON.stringify(v)); }catch(e){} }
function forgetLogin(key){ try{ sessionStorage.removeItem(key); }catch(e){} }
function savedLogin(key){ try{ return JSON.parse(sessionStorage.getItem(key) || "null"); }catch(e){ return null; } }
function signOut(){ ["ot-emp", "ot-emp-data", "ot-admin", "ot-admin-data", "ot-view"].forEach(forgetLogin); if(location.hash) history.replaceState(null, "", location.pathname); location.reload(); }

/* Refresh par wahi screen: kaun sa tab khula tha + kahan tak scroll kiya tha */
function saveView(){
  if(!savedLogin("ot-emp") && !savedLogin("ot-admin")) return;
  const tabs = ["mainNav", "hrNav", "otSeg", "lvSeg", "lvYear", "adNav", "ahNav", "alSeg", "alYear", "adHome"].map(id => [id, $(id) ? $(id).dataset.active : "0"]);
  rememberLogin("ot-view", { tabs, hash: location.hash, y: window.scrollY });
}
function restoreView(){
  const v = savedLogin("ot-view"); if(!v) return;
  (v.tabs || []).forEach(([id, i]) => { if(i && i !== "0" && $(id)) $(id).querySelector(`button[data-i="${i}"]`)?.click(); });
  requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, v.y || 0)));
}
window.addEventListener("beforeunload", saveView);
window.addEventListener("pagehide", saveView);

window.addEventListener("DOMContentLoaded", () => {
  const e = savedLogin("ot-emp"), a = savedLogin("ot-admin");
  if(e && $("empId")){                                     // employee: login screen dikhaye baghair wapas
    document.querySelectorAll(".login-only").forEach(el => el.hidden = true);
    const cached = savedLogin("ot-emp-data");
    if(cached){
      showEmployee(cached); restoreView();
      startAutoRefresh(e.id, e.pass, cached);
      refreshEmployee();                                    // peeche se taaza data
    } else {
      $("result").innerHTML = `<p class="empty-note"><span class="spinner"></span>Loading…</p>`;
      api({ action:"login", id: e.id, pass: e.pass }).then(res => {
        if(!res.ok && res.net){ $("result").innerHTML = `<p class="empty-note">${esc(NET_ERR)} <button type="button" class="logout" onclick="location.reload()">Retry</button></p>`; return; }
        if(!res.ok){ signOut(); return; }
        rememberLogin("ot-emp-data", res.employee);
        showEmployee(res.employee); restoreView(); startAutoRefresh(e.id, e.pass, res.employee);
      });
    }
  } else if(a && $("adminUser")){                          // admin: same
    document.querySelectorAll(".login-only").forEach(el => el.hidden = true);
    const cached = savedLogin("ot-admin-data");
    const show = d => { data = d.employees || {}; adminIssues = d.issues || []; showAdminData(); restoreView(); };
    if(cached) startAdminRefresh(a.user, a.pass, cached);
    if(cached) show(cached);
    else $("adminResult").innerHTML = `<p class="empty-note"><span class="spinner"></span>Loading…</p>`;
    api({ action:"admin", user: a.user, pass: a.pass }).then(res => {
      if(!res.ok){
        if(!cached && res.net) $("adminResult").innerHTML = `<p class="empty-note">${esc(NET_ERR)} <button type="button" class="logout" onclick="location.reload()">Retry</button></p>`;
        else if(!cached) signOut();
        return;
      }
      const fresh = { employees: res.employees || {}, issues: res.issues || [] };
      startAdminRefresh(a.user, a.pass, fresh);
      if(!cached || JSON.stringify(fresh) !== JSON.stringify(cached)){
        saveView(); rememberLogin("ot-admin-data", fresh); show(fresh);
      }
    });
  }
});

/* ---------- Auto refresh: har 30 second check, naya Slack data aaye to screen update ----------
   (Slack message -> ~1 minute mein Sheet -> 30 second mein yahan) */
const REFRESH_MS = 30 * 1000;      // har 30 second naya data check
let session = null;
const sigOf = e => JSON.stringify([e.attendance, e.overtime, e.leaves, e.extraLeaves, e.extraManual, e.requests, e.ledger && e.ledger.years, ATT.HOLIDAYS, e.trips]);
function startAutoRefresh(id, pass, emp){
  const first = !session;
  session = { id, pass, sig: sigOf(emp) };          // sirf memory mein, kahin save nahi hota
  if(!first) return;
  setInterval(refreshEmployee, REFRESH_MS);
  document.addEventListener("visibilitychange", () => { if(!document.hidden) refreshEmployee(); });
}
async function refreshEmployee(){
  if(!session || document.hidden || session.busy) return;
  session.busy = true;
  try{
    const res = await api({ action:"login", id: session.id, pass: session.pass, refresh: true });
    if(!res.ok || !res.employee) return;
    const sig = sigOf(res.employee);
    if(sig === session.sig) return;                  // kuch naya nahi
    if(apply.open) return;                           // leave form khula hai: likhte waqt screen na badle (band karne ke baad agla check update karega)
    session.sig = sig;
    rememberLogin("ot-emp-data", res.employee);
    const tabs = ["mainNav", "hrNav", "otSeg", "lvSeg", "lvYear"].map(id => [id, $(id) ? $(id).dataset.active : "0"]);
    const y = window.scrollY;
    showEmployee(res.employee);
    tabs.forEach(([id, i]) => { if(i && i !== "0" && $(id)) $(id).querySelector(`button[data-i="${i}"]`)?.click(); });
    window.scrollTo(0, y);
  } finally { session.busy = false; }
}

function showEmployee(emp){
  const s = summary(emp), m = attModel(emp);
  document.querySelector(".lock-clock")?.classList.add("compact");
  document.querySelectorAll(".login-only").forEach(el => el.hidden = true);
  document.querySelector(".card").classList.add("wide");

  const first = String(emp.name || "").split(" ")[0] || "there";
  $("result").innerHTML = `
    <div class="dash">
      <div class="dash-head">
        <div>
          <div class="hello">Hi,</div>
          <h3>${esc(first)}</h3>
        </div>
        ${(() => { const t = todayInfo(m); return `<span class="chip ${t.cls} me-chip"><i></i>${esc(t.text)}</span>`; })()}
      </div>

      ${otNotice()}
      ${segmented("mainNav", "Leaves", "Working Hours")}
      <div id="vLeaves">${viewLeaves(emp, s, m)}</div>
      <div id="vHours" hidden></div>

      <button class="logout" onclick="signOut()">Sign out</button>
    </div>`;
  mountHours(m, $("vHours"));
  wireLeaves(emp);
  const views = ["vLeaves", "vHours"];
  wireSegmented("mainNav", views);
  $("mainNav").querySelectorAll("button").forEach(b => b.addEventListener("click", () => animateNumbers($(views[b.dataset.i]))));
  animateNumbers($("vLeaves"));
}

/* =========================================================
   ADMIN
   ========================================================= */
function checkAdmin(){
  const btn = document.querySelector("button.primary");
  if(btn.disabled) return;
  withLoading(btn, "Checking…", async () => {
    const user = $("adminUser").value.trim(), pass = $("adminPass").value.trim();
    const res = await api({ action:"admin", user, pass });
    if(!res.ok){ forgetLogin("ot-admin"); return ($("adminResult").innerHTML = notice(res.error || "Invalid admin credentials")); }
    rememberLogin("ot-admin", { user, pass });
    const d = { employees: res.employees || {}, issues: res.issues || [] };
    rememberLogin("ot-admin-data", d);
    data = d.employees; adminIssues = d.issues;
    startAdminRefresh(user, pass, d);                 // pehle session, phir screen (Duty timing / Edit page isi se data mangte hain)
    showAdminData();
  });
}

/* ---------------------------------------------------------
   ADMIN PANEL
   - Home: sab employees (aaj ka haal, leaves, overtime, loan)
   - Kisi naam par click: sirf usi ka poora data (#emp/Naam)
   - "All employees" / phone ka Back: wapas list
   --------------------------------------------------------- */
const adminRoute = () => { let h = location.hash.replace(/^#/, ""); try{ h = decodeURIComponent(h); }catch(e){ return ""; } return h.indexOf("emp/") === 0 ? h.slice(4) : ""; };
let listScroll = 0, openedFromList = false;
let adminEditId = "";                     // admin kis employee ka page dekh raha hai (din edit ke liye)

function showAdminData(){
  document.querySelectorAll(".login-only").forEach(el => el.hidden = true);
  document.querySelector(".card").classList.add("wide", "admin");
  renderAdmin();
}
function renderAdmin(){
  const id = adminRoute();
  if(id && data[id]) adminEmployee(id); else adminHome();
}
const AD_TABS = ["ov", "at", "dt", "rq", "lv", "tm", "fd", "is"];
const adminTabFromHash = () => { const h = location.hash.replace(/^#/, ""); return AD_TABS.includes(h) ? h : "ov"; };
let adminGo = null;                       // adminHome ka tab badalne wala function (poora page dobara nahi banta)
window.addEventListener("hashchange", () => {
  if(!document.querySelector(".card.admin")) return;
  keep.day = keep.month = "";
  const id = adminRoute();
  if(!id && adminGo && $("adSide")){ adminGo(adminTabFromHash()); window.scrollTo(0, 0); return; }
  renderAdmin();
  if(id) window.scrollTo(0, 0);
  else requestAnimationFrame(() => window.scrollTo(0, listScroll));
});
function openEmp(id){
  keep.day = keep.month = "";
  listScroll = window.scrollY; openedFromList = true;
  location.hash = "emp/" + encodeURIComponent(id);
}
function backToList(){
  if(openedFromList){ openedFromList = false; history.back(); }
  else location.hash = "";
}

/* Aaj ka haal ek chhoti chip mein */
function todayInfo(m){
  const t = m.todayDay;
  const late = t.late === "Y" ? " · Late" : t.late === "Informed" ? " · Late (informed)" : t.late === "Approved" ? " · Late (approved)" : "";
  if(t.kind === "live"){
    const s = t.liveStatus || "Working";
    const cls = /break|namaz/i.test(s) ? "warn" : /half/i.test(s) ? "info" : "ok";
    return { text: s + (t.firstIn ? ` · since ${t.firstIn}` : "") + late, cls, key: cls === "warn" ? "away" : cls === "ok" ? "in" : "out" };
  }
  if(t.final) return { text: `Checked out${t.lastOut ? " · " + t.lastOut : ""}${late}`, cls: "info", key: "out" };
  if(t.kind === "leave") return { text: "On leave", cls: "mute", key: "leave" };
  if(t.kind === "off") return { text: t.trip ? "Trip · " + t.trip : t.holiday ? "Holiday · " + t.holiday : "Weekly off", cls: "mute", key: "off" };
  if(t.kind === "notyet") return { text: "Not checked in" + (t.late === "Informed" ? " · Late (informed)" : t.late === "Approved" ? " · Late (approved)" : ""), cls: "bad", key: "notin" };
  return { text: "No record", cls: "mute", key: "notin" };
}
const chip = i => `<span class="chip ${i.cls}"><i></i>${esc(i.text)}</span>`;

/* ---------- Loan ---------- */
const money = n => "Rs " + Math.round(Math.abs(n)).toLocaleString("en-US");
function loanInfo(emp){
  const today = workToday();
  const mk = d => d.getFullYear() * 12 + d.getMonth();
  const rows = (emp.loans || []).map(l => {
    const t = String(l.type || "").toLowerCase();
    const kind = /skip/.test(t) ? "skip" : /inst|qist/.test(t) ? "inst" : /paid|pay|wapas|return|deduct|kat|cut/.test(t) ? "paid" : "loan";
    return { ...l, kind, d: parseDate(l.date), fd: kind === "loan" ? parseDate(l.firstDue) : null, amount: Math.abs(num(l.amount)) };
  }).filter(l => l.d).sort((a, b) => a.d - b.d || (a.row || 0) - (b.row || 0));
  const empty = { list: [], taken: 0, paid: 0, remaining: 0, inst: 0, has: false, next: 0, months: 0, extra: 0, auto: false };
  if(!rows.length) return empty;

  const loans = rows.filter(l => l.kind === "loan");
  const starts = loans.filter(l => l.fd).map(l => l.fd).sort((a, b) => a - b);
  const autoStart = starts[0] || null, dueDay = autoStart ? autoStart.getDate() : 5;
  const dueOf = m => { const y = Math.floor(m / 12), mo = m % 12; return new Date(y, mo, Math.min(dueDay, new Date(y, mo + 1, 0).getDate())); };
  const instAt = d => {                                   // us waqt ki mahana qist
    let v = 0;
    rows.forEach(l => { if(l.d <= d && ((l.kind === "loan" && num(l.installment)) || l.kind === "inst")) v = l.kind === "inst" ? l.amount : Math.abs(num(l.installment)); });
    return v;
  };
  const manual = new Map();                               // mahina -> Paid / Skip rows (auto ki jagah)
  rows.filter(l => l.kind === "paid" || l.kind === "skip").forEach(l => { const k = mk(l.d); if(!manual.has(k)) manual.set(k, []); manual.get(k).push(l); });

  let taken = 0, paid = 0;
  const hist = [];
  const first = mk(rows[0].d), last = mk(today);
  for(let m = first; m <= last; m++){
    rows.filter(l => mk(l.d) === m && (l.kind === "loan" || l.kind === "inst")).forEach(l => {
      if(l.kind === "loan") taken += l.amount;
      hist.push(l);
    });
    if(manual.has(m)){
      manual.get(m).forEach(l => { if(l.kind === "paid") paid += l.amount; hist.push(l); });
    } else if(autoStart && m >= mk(autoStart)){
      const due = dueOf(m), bal = taken - paid, inst = instAt(due);
      if(due <= today && bal > 0 && inst > 0){
        const amt = Math.min(inst, bal);
        paid += amt;
        hist.push({ kind: "auto", d: due, date: ymd(due), amount: amt });
      }
    }
  }
  hist.sort((a, b) => a.d - b.d);
  const remaining = Math.max(0, taken - paid);
  const inst = instAt(today);
  // agli qist: is mahine (agar abhi nahi kati) ya agle mahine
  let nextDate = null;
  if(remaining && inst){
    let m = mk(today);
    if(dueOf(m) <= today || manual.has(m)) m++;
    while(manual.has(m) && m < mk(today) + 24) m++;
    if(autoStart && m < mk(autoStart)) m = mk(autoStart);
    nextDate = dueOf(m);
  }
  const lastPaid = hist.filter(h => h.kind === "paid" || h.kind === "auto").pop() || null;
  return { list: hist, taken, paid, remaining, inst, has: true, lastPaid,
    next: remaining ? Math.min(inst || remaining, remaining) : 0, nextDate, auto: !!autoStart, dueDay,
    months: inst && remaining ? Math.ceil(remaining / inst) : 0,
    extra: Math.max(0, paid - taken) };
}

function viewLoan(emp){
  const L = loanInfo(emp);
  if(!L.has) return `
    <div class="list"><p class="empty-note">No loan recorded.</p></div>
    <p class="att-note">To add a loan: Google Sheet → "Loans" tab → Employee ID · Date · Type "Loan" · Amount · Monthly Installment · First Installment date.</p>`;
  const pct = L.taken ? Math.min(1, L.paid / L.taken) : 1;
  const done = !L.remaining;
  return `
    <div class="apanel">
      <div class="ph"><span>${done ? "Loan fully paid back" : "Loan paid back"}</span><b class="${done ? "pos" : ""}">${Math.round(pct * 100)}%</b></div>
      <div class="pbar"><i style="width:0" data-w="${Math.round(pct * 100)}%"></i></div>
      <div class="sum3">
        <div><small>Total loan</small><b>${money(L.taken)}</b></div>
        <div><small>Paid back</small><b class="pos">${money(L.paid)}</b></div>
        <div><small>Remaining</small><b class="${L.remaining ? "neg" : "pos"}">${money(L.remaining)}</b></div>
      </div>
      <div class="bal">
        <div><span>Monthly installment<br><small>${L.auto ? `Auto — cut on the ${ordinal(L.dueDay)} of every month` : "Manual — only Paid rows are counted"}</small></span><b>${L.inst ? money(L.inst) : "Not set"}</b></div>
        ${L.remaining ? `<div class="hl"><span>Next installment${L.nextDate && L.auto ? `<br><small>${esc(L.nextDate.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }))}</small>` : ""}</span><b>${money(L.next)}</b></div>` : ""}
        ${L.months ? `<div><span>Installments left (approx.)</span><b>${L.months} month${L.months > 1 ? "s" : ""}</b></div>` : ""}
        <div><span>Last installment</span><b>${L.lastPaid ? `${money(L.lastPaid.amount)} · ${esc(shortDateOf(L.lastPaid.date))}` : "—"}</b></div>
        ${L.extra ? `<div><span>Paid more than loan</span><b class="pos">${money(L.extra)}</b></div>` : ""}
      </div>
    </div>
    <div class="sub-h">History <span class="pill">${L.list.length}</span></div>
    <div class="list">${L.list.slice().reverse().map((l, i) => `
      <div class="list-item" style="animation-delay:${Math.min(i, 12) * 30}ms">
        ${calBadge(l.date, l.kind === "paid" || l.kind === "auto")}
        <div class="li-body">
          <div class="li-title">${{ loan: "Loan given", paid: "Installment paid (manual)", auto: "Installment cut (auto)", skip: "No installment this month", inst: "Installment changed" }[l.kind]}</div>
          <div class="li-sub">${esc(fmtLong(l.date))}${l.kind === "loan" && num(l.installment) ? ` · ${money(l.installment)} / month` : ""}${l.kind === "loan" && l.fd ? ` · first cut ${esc(shortDateOf(l.firstDue))}` : ""}${l.note ? " · " + esc(l.note) : ""}</div>
        </div>
        <span class="badge ${l.kind === "loan" ? "red" : l.kind === "paid" || l.kind === "auto" ? "" : "neutral"}">${l.kind === "skip" ? "Skipped" : `${l.kind === "paid" || l.kind === "auto" ? "−" : l.kind === "loan" ? "+" : ""}${money(l.amount)}${l.kind === "inst" ? "/mo" : ""}`}</span>
      </div>`).join("")}</div>
    <p class="att-note">From Google Sheet → "Loans" tab. Auto installments are cut every month from the first installment date. A "Paid" or "Skip" row replaces that month's auto installment.</p>`;
}
const ordinal = n => n + ([11, 12, 13].includes(n % 100) ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
const shortDateOf = d => { const p = parseDate(d); return p ? p.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : (d || "—"); };

/* ---------- Mahine ke poore required ghante (Mon–Sat × 8h) + kam kyun gine gaye ---------- */
function monthReq(m, mo){
  const c = { days: 0, counted: 0, leave: 0, incomplete: 0, absent: 0, today: 0, upcoming: 0, nodata: 0 };
  if(!mo) return c;
  for(let d = new Date(mo.start); d <= mo.end; d = addDays(d, 1)){
    const x = dayAt(m, d);
    if(x.off) continue;                                       // Sunday / holiday / us ka company trip
    c.days++;
    if(x.final) c.counted++;
    else if(x.kind === "leave") c.leave++;
    else if(x.kind === "incomplete") c.incomplete++;
    else if(x.kind === "absent") c.absent++;
    else if(x.kind === "live" || x.kind === "notyet") c.today++;
    else if(x.kind === "upcoming") c.upcoming++;
    else c.nodata++;
  }
  c.required = c.days * ATT.TARGET;
  return c;
}
const dd = n => `${n} day${n === 1 ? "" : "s"}`;
/* chhota sa sabab: kyun kam gine gaye */
const reqReason = c => [c.incomplete ? `${c.incomplete} no check-out` : "", c.absent ? `${c.absent} absent` : "",
  c.leave ? `${c.leave} leave` : "", c.nodata ? `${c.nodata} before system` : ""].filter(Boolean).join(" · ");
function reqPanel(c){
  const rows = [
    `<div><span>Counted (check in + check out)</span><b>${dd(c.counted)} · ${fmtMin(c.counted * ATT.TARGET)}</b></div>`,
    c.leave ? `<div><span>Leave</span><b>${dd(c.leave)}</b></div>` : "",
    c.incomplete ? `<div><span>No check-out — not counted</span><b class="neg">${dd(c.incomplete)}</b></div>` : "",
    c.absent ? `<div><span>Absent — no check-in, no leave</span><b class="neg">${dd(c.absent)}</b></div>` : "",
    c.nodata ? `<div><span>Before system started</span><b class="muted">${dd(c.nodata)}</b></div>` : "",
    c.today ? `<div><span>Today (still running)</span><b>${dd(c.today)}</b></div>` : "",
    c.upcoming ? `<div><span>Days still to come</span><b class="muted">${dd(c.upcoming)}</b></div>` : ""
  ].filter(Boolean).join("");
  const why = reqReason(c);
  return `
    <div class="bal reqbox">
      <div class="hl"><span>Required this month<br><small>${dd(c.days)} × ${fmtMin(ATT.TARGET)} (Mon–Sat)</small></span><b>${fmtMin(c.required)}</b></div>
      ${rows}
    </div>
    ${why ? `<p class="pnote">Less hours counted because: <b class="neg">${esc(why)}</b>.</p>` : ""}`;
}

/* ---------- Home: sab employees (HRPro style dashboard) ----------
   Sidebar (icons) · upar search + bell · Welcome + date · 4 KPI cards (sparkline) ·
   Attendance analytics (30 din) · Overtime trend (30 din) · Team activity · Team statistics ·
   neeche: leaves used (ghoomta donut, naam ke sath) · overtime by person · waiting · agle saal */
const HXI = {
  dash: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11.3 3.3a1 1 0 0 1 1.4 0l8 7.4A1 1 0 0 1 20 12.4h-1V20a1 1 0 0 1-1 1h-4v-5h-4v5H6a1 1 0 0 1-1-1v-7.6H4a1 1 0 0 1-.7-1.7z"/></svg>`,
  req: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1z"/><path d="M8 6H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-2"/><path d="M8.5 13.5l2.2 2.2 4.8-4.8"/></svg>`,
  leave: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/></svg>`,
  team: `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="8" r="3.6"/><path d="M2 19.5C2 15.9 5.1 13.5 9 13.5s7 2.4 7 6v.5H2z"/><circle cx="17" cy="9" r="2.8" opacity=".75"/><path d="M17.5 13.6c2.7.3 4.5 2.2 4.5 5V20h-4.5v-.5c0-2.3-.8-4.3-2.3-5.6.7-.2 1.5-.3 2.3-.3z" opacity=".75"/></svg>`,
  fired: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="8" r="3.6"/><path d="M3 20c0-3.6 3.1-6 7-6 1.6 0 3 .4 4.2 1.1M16 16l5 5M21 16l-5 5"/></svg>`,
  issue: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.2"/></svg>`,
  out: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l4-4-4-4M14 12H4"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  duty: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="13" height="14" rx="2.5"/><path d="M3 9.5h13M7 3v4M12 3v4"/><circle cx="17.5" cy="16.5" r="4.5" fill="var(--hx-side,#0b1230)"/><path d="M17.5 14.6v2l1.4.9"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>`,
  chart: `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="12" width="4" height="9" rx="1.5"/><rect x="10" y="7" width="4" height="14" rx="1.5"/><rect x="17" y="3" width="4" height="18" rx="1.5"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`
};

/* pichle n din (sirf kaam ke din): kitne present / absent / leave, aur team ka overtime */
function hxSeries(act, n){
  const today = pkToday(), out = [];
  for(let i = n - 1; i >= 0; i--){
    const d = addDays(today, -i);
    if(isOffDate(d)) continue;
    const r = { d, key: ymd(d), tot: 0, pres: 0, abs: 0, lv: 0, ot: 0, short: 0, today: i === 0 };
    act.forEach(x => {
      const y = dayAt(x.m, d);
      if(!y || y.kind === "nodata" || y.kind === "upcoming" || y.kind === "off") return;
      r.tot++;
      if(y.kind === "leave") r.lv++;
      else if(y.kind === "absent" || y.kind === "notyet") r.abs++;
      else r.pres++;
      if(y.final){ r.ot += num(y.ot); r.short += num(y.short); }
    });
    if(r.tot) out.push(r);
  }
  return out;
}
const hxPct = (a, b) => b ? Math.round(a / b * 100) : 0;
/* chhoti sparkline (0..1 values) */
function hxSpark(vals, cls){
  if(vals.length < 2) vals = [0, 0];
  const mx = Math.max(...vals), mn = Math.min(...vals), sp = mx - mn || 1;
  const pts = vals.map((v, i) => [i / (vals.length - 1) * 120, 34 - (v - mn) / sp * 28]);
  let p = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for(let i = 1; i < pts.length; i++){ const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2; p += ` C${cx.toFixed(1)} ${y0.toFixed(1)} ${cx.toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`; }
  return `<svg class="hx-spark ${cls}" viewBox="-2 -2 124 42" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="${p} L120 40 L0 40 Z"/><path class="ln" pathLength="100" d="${p}"/><circle cx="${pts[pts.length - 1][0].toFixed(1)}" cy="${pts[pts.length - 1][1].toFixed(1)}" r="2.6"/></svg>`;
}
/* hamwar line (Catmull-Rom jaisa) */
function hxSmooth(pts){
  if(!pts.length) return "";
  let p = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for(let i = 1; i < pts.length; i++){ const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2; p += ` C${cx.toFixed(1)} ${y0.toFixed(1)} ${cx.toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`; }
  return p;
}
const hxTrend = (now, before, unit) => {
  if(before == null) return "";
  const d = Math.round(now - before);
  const up = d > 0, txt = unit === "%" ? `${up ? "+" : d < 0 ? "−" : "+"}${Math.abs(d)}%` : unit === "min" ? (d ? signed(d) : "0m") : `${up ? "+" : d < 0 ? "−" : "+"}${Math.abs(d)}`;
  return `<span class="hx-trend ${d > 0 ? "up" : d < 0 ? "dn" : ""}">${d > 0 ? "↑" : d < 0 ? "↓" : "→"} ${txt} <em>vs last week</em></span>`;
};
const avg = a => a.length ? a.reduce((t, v) => t + v, 0) / a.length : 0;

function adminHome(){
  const box = $("adminResult");
  const ids = Object.keys(data).sort((a, b) => String(data[a].name || a).localeCompare(String(data[b].name || b)));
  if(!ids.length) return (box.innerHTML = `<div class="list"><p class="empty-note">No employee data loaded yet.</p></div>`);

  const all = ids.map(id => {
    const emp = data[id], m = attModel(emp), s = summary(emp);
    const cur = m.months.length ? m.months[m.months.length - 1] : null;
    return { id, emp, m, s, today: todayInfo(m), cur, L: loanInfo(emp), rq: monthReq(m, cur), fired: emp.status === "Fired" };
  });
  const act = all.filter(x => !x.fired && !x.emp.ignore), fired = all.filter(x => x.fired);   // Ignore (Usman / owner): panel mein nahi · Fired: sab (Ignore wale bhi)
  const waiting = act.reduce((t, x) => t + (x.emp.requests || []).filter(r => r.status === "Waiting").length, 0);
  const yr = (act.find(x => x.s.year) || {}).s?.year || pkToday().getFullYear();
  const issuesN = (adminIssues || []).length;
  const today = pkToday();
  const who = (adminSess && adminSess.user) || "Admin";
  const nav = (k, icon, label, badge) => `<button type="button" data-go="${k}"><span class="ic">${icon}</span><span class="tx">${label}</span>${badge ? `<i class="sbn">${badge}</i>` : ""}</button>`;

  const stars = [...Array(34)].map((_, i) => { const r = (n => { const x = Math.sin(i * 97.3 + n) * 10000; return x - Math.floor(x); }); return `<i style="left:${(r(1) * 100).toFixed(1)}%;top:${(r(2) * 100).toFixed(1)}%;--s:${(1 + r(3) * 2.4).toFixed(1)}px;--d:${(6 + r(4) * 10).toFixed(1)}s;--w:${(-r(5) * 12).toFixed(1)}s"></i>`; }).join("");
  box.innerHTML = `
    <div class="hx-sky" aria-hidden="true"><span class="au a1"></span><span class="au a2"></span><span class="au a3"></span>${stars}</div>
    <div class="hx-bg" aria-hidden="true"><svg viewBox="0 0 900 420" preserveAspectRatio="xMaxYMin slice">
      <defs><linearGradient id="hxw1" x1="0" x2="1"><stop offset="0" stop-color="#3b2bd8" stop-opacity="0"/><stop offset=".55" stop-color="#7b4dff"/><stop offset="1" stop-color="#2fb8ff"/></linearGradient>
      <linearGradient id="hxw2" x1="0" x2="1"><stop offset="0" stop-color="#2546ff" stop-opacity="0"/><stop offset=".6" stop-color="#4f7bff"/><stop offset="1" stop-color="#b44dff"/></linearGradient></defs>
      <g class="w1"><path d="M60 330 C260 360 380 120 560 150 S760 330 900 120" stroke="url(#hxw1)"/><path d="M40 350 C250 380 400 150 570 175 S770 350 900 150" stroke="url(#hxw1)" opacity=".5"/></g>
      <g class="w2"><path d="M140 400 C320 300 420 60 620 90 S820 210 900 40" stroke="url(#hxw2)"/><path d="M160 420 C340 320 440 90 640 115 S830 240 900 70" stroke="url(#hxw2)" opacity=".45"/></g>
    </svg></div>
    <div class="shell hx">
      <nav class="side" id="adSide" aria-label="Admin sections">
        <div class="brand"><span class="logo-sq">${HXI.team}</span><span><b>OTHTECH <em>HR</em></b><small>People · Hours · Leaves</small></span></div>
        ${nav("ov", HXI.dash, "Dashboard")}
        ${nav("at", HXI.clock, "Edit attendance")}
        ${nav("dt", HXI.duty, "Duty timing")}
        ${nav("rq", HXI.req, "Leave requests", waiting)}
        ${nav("lv", HXI.leave, `Leave balances`)}
        ${nav("tm", HXI.team, "Employees")}
        ${nav("fd", HXI.fired, "Fired")}
        ${nav("is", HXI.issue, "Attendance issues", issuesN)}
        <div class="side-foot">
          <div class="me"><span class="avatar">${esc(initials(who))}</span><span><b>${esc(who)}</b><small>Admin</small></span></div>
          <button type="button" class="side-out" onclick="signOut()"><span class="ic">${HXI.out}</span><span class="tx">Sign out</span></button>
        </div>
      </nav>
      <div class="dash">
        <div class="hx-top">
          <label class="search">${I.search}<input id="empSearch" type="search" placeholder="Search employees…" autocomplete="off"></label>
          <div class="hx-tr">
            <button type="button" class="hx-bell" id="hxBell" aria-label="Requests waiting">${HXI.bell}${waiting ? `<i>${waiting}</i>` : ""}</button>
            <span class="hx-sep"></span>
            <span class="hx-me"><span class="avatar">${esc(initials(who))}</span><b>${esc(who)}</b></span>
          </div>
        </div>
        <div id="ahOverview">${adminViz(act, yr, waiting)}</div>
        <div id="ahPending">${pendingBlock(act)}</div>
        <div id="ahTeam">
          <div class="sub-h">Employees</div>
          <div class="elist" id="empList">
            <div class="ehead" aria-hidden="true"><span></span><span>Employee · today</span><span>Leaves left</span><span>Overtime</span><span>This month</span><span>Loan left</span><span></span></div>
            ${act.map(({ id, emp, m, s, today, cur, L, rq }, i) => `
              <button type="button" class="erow" data-id="${esc(id)}" data-q="${esc(((emp.name || "") + " " + id).toLowerCase())}" style="animation-delay:${Math.min(i, 14) * 30}ms">
                <span class="avatar">${esc(initials(emp.name || id))}</span>
                <span class="ename"><b>${esc(emp.name || id)}</b>${chip(today)}</span>
                <span class="emet"><small>Leaves left</small><b class="${s.remaining < 0 ? "neg" : ""}">${s.remaining}<i> / ${s.total}</i></b></span>
                <span class="emet"><small>Overtime</small><b class="${tone(m.balance)}">${Math.round(m.balance) ? signed(m.balance) : "0m"}</b></span>
                <span class="emet"><small>This month</small><b>${cur ? fmtMin(cur.t.work) : "—"}${cur ? `<i> / ${fmtMin(rq.required)}</i>` : ""}</b>${reqReason(rq) ? `<em class="why">${esc(reqReason(rq))}</em>` : ""}</span>
                <span class="emet"><small>Loan left</small><b class="${L.remaining ? "neg" : "muted"}">${L.has ? (L.remaining ? money(L.remaining) : "Paid") : "—"}</b></span>
                ${I.chev}
              </button>`).join("")}
            <p class="empty-note" id="noMatch" hidden>No employee found.</p>
          </div>
        </div>
        <div id="ahLeaves" hidden><div class="sub-h">Leave balances ${yr}</div>${teamLeaves(act, yr)}</div>
        <div id="ahFired" hidden><div class="sub-h">Fired employees</div>${firedList(fired)}</div>
        <div id="ahEdit" hidden></div>
        <div id="ahDuty" hidden></div>
        <div id="ahIssues">${issuesBlock(adminIssues) || `<div class="list"><p class="empty-note">No attendance issues.</p></div>`}</div>
      </div>
    </div>`;

  box.querySelectorAll(".erow, .preq, .uprow, .hx-row").forEach(r => r.onclick = () => openEmp(r.dataset.id));
  /* sidebar: har button ek hissa dikhata hai */
  const views = { ov: ["ahOverview"], at: ["ahEdit"], dt: ["ahDuty"], rq: ["ahPending"], lv: ["ahLeaves"], tm: ["ahTeam"], fd: ["ahFired"], is: ["ahIssues"] };
  const all6 = ["ahOverview", "ahEdit", "ahDuty", "ahPending", "ahTeam", "ahLeaves", "ahFired", "ahIssues"];
  const go = k => {
    adminTab = k;
    all6.forEach(id => { const el = $(id); if(el) el.hidden = !views[k].includes(id); });
    if(k === "rq" && !$("ahPending").textContent.trim()) $("ahPending").innerHTML = `<div class="sub-h">Requests waiting for a decision</div><div class="list"><p class="empty-note">No request is waiting. 🎉</p></div>`;
    box.querySelectorAll("#adSide [data-go]").forEach(b => b.classList.toggle("on", b.dataset.go === k));
    box.classList.toggle("hx-home", k === "ov");
    if(k === "at") edPage($("ahEdit"), all);
    if(k === "dt") dutyPage($("ahDuty"));
    animateNumbers(box);
  };
  /* har tab ka apna #pata: browser / phone ka Back pichle tab par le jata hai */
  const goTab = k => { if(k === adminTab && location.hash.replace(/^#/, "") === k) return; location.hash = k; };
  box.querySelectorAll("#adSide [data-go], [data-goto]").forEach(b => b.onclick = () => goTab(b.dataset.go || b.dataset.goto));
  $("hxBell").onclick = () => goTab("rq");
  adminGo = go;
  go(adminRoute() ? adminTab : adminTabFromHash());
  $("empSearch").oninput = e => {
    const q = e.target.value.trim().toLowerCase();
    if(q && adminTab !== "tm"){ history.replaceState(null, "", "#tm"); go("tm"); }
    let shown = 0;
    box.querySelectorAll("#empList .erow").forEach(el => { el.hidden = q && !el.dataset.q.includes(q); if(!el.hidden) shown++; });
    $("noMatch").hidden = shown > 0;
  };
  hxWireCharts(box);
  wireIssues($("ahIssues"));
  animateNumbers(box);
}
let adminTab = "ov";

/* Dashboard (sab asal data se) */
const VIZ_COLORS = ["#7b6bff", "#4b7bff", "#38d6ff", "#4fe3b0", "#b49bff", "#8f9bc4", "#ffb547", "#ff8597"];
function adminViz(act, yr, waiting){
  const today = pkToday(), offToday = isOffDate(today);
  const who = (adminSess && adminSess.user) || "Admin";
  const ser = hxSeries(act, 30);
  const last = ser[ser.length - 1] && ser[ser.length - 1].today ? ser[ser.length - 1] : null;
  const prevWeek = ser.filter(r => !r.today && r.d >= addDays(today, -7)), weekBefore = ser.filter(r => r.d < addDays(today, -7) && r.d >= addDays(today, -14));

  /* aaj */
  const k = key => act.filter(x => x.today.key === key).length;
  const inNow = k("in"), away = k("away"), outN = k("out"), onLeave = k("leave"), notIn = k("notin");
  const present = inNow + away + outN;
  const activeToday = offToday ? 0 : act.filter(x => !["off"].includes(x.m.todayDay.kind)).length;
  const team = act.reduce((t, x) => t + x.m.balance, 0);

  /* KPI sparklines (pichle 14 kaam ke din) */
  const s14 = ser.slice(-14);
  const presPctNow = hxPct(present, activeToday);
  const pw = avg(prevWeek.map(r => hxPct(r.pres, r.tot))), wb = weekBefore.length ? avg(weekBefore.map(r => hxPct(r.pres, r.tot))) : null;
  const otW = prevWeek.reduce((t, r) => t + r.ot - r.short, 0), otWB = weekBefore.length ? weekBefore.reduce((t, r) => t + r.ot - r.short, 0) : null;
  const lvW = prevWeek.reduce((t, r) => t + r.lv, 0), lvWB = weekBefore.length ? weekBefore.reduce((t, r) => t + r.lv, 0) : null;

  /* Attendance analytics chart */
  const W = 640, H = 200, padL = 30, padB = 22, cw = W - padL - 6, ch = H - padB - 10;
  const xs = i => padL + (ser.length > 1 ? i / (ser.length - 1) * cw : cw / 2), ys = p => 10 + ch - p / 100 * ch;
  const pP = ser.map((r, i) => [xs(i), ys(hxPct(r.pres, r.tot))]), pA = ser.map((r, i) => [xs(i), ys(hxPct(r.abs, r.tot))]), pL = ser.map((r, i) => [xs(i), ys(hxPct(r.lv, r.tot))]);
  const lineP = hxSmooth(pP);
  const xLabels = ser.map((r, i) => ({ i, r })).filter((o, j, a) => j === 0 || j === a.length - 1 || j % Math.max(1, Math.round(a.length / 5)) === 0);
  const attPct = last ? hxPct(last.pres, last.tot) : (ser.length ? hxPct(ser[ser.length - 1].pres, ser[ser.length - 1].tot) : 0);
  const attData = ser.map(r => ({ d: r.d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }), p: hxPct(r.pres, r.tot), a: hxPct(r.abs, r.tot), l: hxPct(r.lv, r.tot), np: r.pres, na: r.abs, nl: r.lv, today: r.today }));

  /* Overtime trend (team ka net overtime har din, ghanton mein) */
  const otv = ser.map(r => Math.max(0, r.ot)), otMax = Math.max(60, ...otv);
  const topH = Math.ceil(otMax / 240) * 240;                 // 4 hisse = poore ghante
  const W2 = 440, cw2 = W2 - padL - 6, bw = cw2 / Math.max(1, ser.length);
  const lastFinal = [...ser].reverse().find(r => !r.today) || null;

  /* team statistics donut (aaj) */
  const stTot = Math.max(1, present + onLeave + notIn);
  const segs = [["Present", present, "#38a8ff"], ["On leave", onLeave, "#9b6bff"], ["Not in", notIn, "#ffb547"]];
  let accS = 0;
  const donutSegs = segs.map(([n, v, c], i) => { const p = v / stTot * 100; const s = `<circle cx="80" cy="80" r="60" fill="none" stroke="${c}" stroke-width="18" pathLength="100" stroke-linecap="${p > 3 ? "round" : "butt"}" stroke-dasharray="${Math.max(0, p - (p > 3 ? 4 : 0)).toFixed(2)} ${(100 - Math.max(0, p - (p > 3 ? 4 : 0))).toFixed(2)}" stroke-dashoffset="${(-accS - (p > 3 ? 2 : 0)).toFixed(2)}" transform="rotate(-90 80 80)" style="animation-delay:${.4 + i * .15}s"></circle>`; accS += p; return v ? s : ""; }).join("");

  /* team activity rows */
  const stPill = x => {
    const t = x.m.todayDay, k = x.today.key;
    if(k === "in") return `<span class="hx-pill ok">Working</span>`;
    if(k === "away") return `<span class="hx-pill warn">${/namaz/i.test(t.liveStatus || "") ? "At namaz" : "On break"}</span>`;
    if(k === "out") return `<span class="hx-pill info">Checked out</span>`;
    if(k === "leave") return `<span class="hx-pill lv">On leave</span>`;
    if(k === "off") return `<span class="hx-pill mute">Off</span>`;
    return `<span class="hx-pill bad">Not in</span>`;
  };
  const ord = { in: 0, away: 1, out: 2, leave: 3, notin: 4, off: 5 };
  const rows = act.slice().sort((a, b) => (ord[a.today.key] ?? 9) - (ord[b.today.key] ?? 9) || String(a.emp.name || a.id).localeCompare(String(b.emp.name || b.id)));

  /* purane cards: leaves used donut (naam ke sath, ghoomta), overtime by person, waiting, agla saal */
  const used = act.reduce((t, x) => t + (x.s.usedCount || 0), 0);
  const byUse = act.filter(x => x.s.usedCount > 0).sort((a, b) => b.s.usedCount - a.s.usedCount);
  let acc = 0;
  const arcs = [], labels = [];
  byUse.forEach((x, i) => {
    const p = x.s.usedCount / Math.max(1, used) * 100, col = VIZ_COLORS[i % VIZ_COLORS.length];
    arcs.push(`<circle cx="150" cy="150" r="92" fill="none" stroke="${col}" stroke-width="26" pathLength="100" stroke-dasharray="${Math.max(0, p - .6).toFixed(2)} ${(100 - Math.max(0, p - .6)).toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}" transform="rotate(-90 150 150)" style="animation-delay:${.3 + i * .12}s"></circle>`);
    const ang = ((acc + p / 2) / 100) * 2 * Math.PI - Math.PI / 2, lx = 150 + 128 * Math.cos(ang), ly = 150 + 128 * Math.sin(ang);
    labels.push(`<g transform="translate(${lx.toFixed(1)} ${ly.toFixed(1)})"><g class="unspin"><text text-anchor="middle" y="-2" fill="${col}">${esc(x.emp.name || x.id)}</text><text text-anchor="middle" y="13" class="dl-n">${x.s.usedCount}</text></g></g>`);
    acc += p;
  });
  const byOt = act.slice().sort((a, b) => b.m.balance - a.m.balance);
  const maxAbs = Math.max(1, ...act.map(x => Math.abs(x.m.balance)));
  const next = act.filter(x => x.s.ledger).map(x => ({ name: x.emp.name || x.id, n: LVR_ANNUAL() + x.s.ledger.current.closing })).sort((a, b) => b.n - a.n);
  const pend = []; act.forEach(x => (x.emp.requests || []).forEach(r => { if(r.status === "Waiting") pend.push({ ...r, id: x.id, name: x.emp.name || x.id, left: x.s.remaining }); }));

  const dateTxt = today.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const dayTxt = today.toLocaleDateString("en-US", { weekday: "long" });
  return `
    <div class="hx-hello">
      <div><h2>Welcome back, <span>${esc(who)}!</span> <i class="wave-hand">👋</i></h2><p>Here's what's happening with your team today.</p></div>
      <div class="hx-date"><span class="ic">${I.cal}</span><span><b>${esc(dateTxt)}</b><small>${esc(dayTxt)}</small></span></div>
    </div>

    <div class="hx-kpis">
      <div class="hx-kpi c1">
        <span class="hx-ico">${HXI.team}</span>
        <div class="hx-kb"><small>Total employees</small><b class="count-up" data-to="${act.length}">0</b>
          <span class="hx-trend">${away || inNow ? `<i class="dot"></i>${inNow} working now` : "Active team"}</span></div>
        ${hxSpark(s14.map(r => r.tot), "s1")}
      </div>
      <div class="hx-kpi c2">
        <span class="hx-ico">${HXI.check}</span>
        <div class="hx-kb"><small>Present today</small><b><span class="count-up" data-to="${present}">0</span>${activeToday ? `<i> / ${activeToday}</i>` : ""}</b>
          ${offToday ? `<span class="hx-trend">Today is off</span>` : hxTrend(pw, wb, "%")}</div>
        ${hxSpark(s14.map(r => hxPct(r.pres, r.tot)), "s2")}
      </div>
      <div class="hx-kpi c3">
        <span class="hx-ico">${HXI.leave}</span>
        <div class="hx-kb"><small>On leave today</small><b class="count-up" data-to="${onLeave}">0</b>
          ${hxTrend(lvW, lvWB, "")}</div>
        ${hxSpark(s14.map(r => r.lv), "s3")}
      </div>
      <div class="hx-kpi c4">
        <span class="hx-ico">${HXI.clock}</span>
        <div class="hx-kb"><small>Overtime balance</small><b class="${tone(team)}"><span class="count-min" data-min="${Math.round(team)}">${Math.round(team) ? signed(team) : "0m"}</span></b>
          ${hxTrend(otW, 0, "min").replace("vs last week", "this week")}</div>
        ${hxSpark(s14.map(r => r.ot - r.short), "s4")}
      </div>
    </div>

    <div class="hx-charts">
      <div class="hx-card">
        <div class="hx-h"><span class="hx-hi">${HXI.chart}</span><b>Attendance analytics</b><span class="hx-tag">Last 30 days</span></div>
        <div class="hx-legend"><em class="hx-badge"><b><span class="count-up" data-to="${attPct}">0</span>%</b> ${last ? "present today" : "present (last day)"}</em><span><i style="background:#38a8ff"></i>Present</span><span><i style="background:#9b6bff"></i>Absent</span><span><i style="background:#2fe0a0"></i>On leave</span></div>
        <div class="hx-chartbox" id="hxAtt" data-pts='${esc(JSON.stringify(attData))}'>
          <svg class="hx-att" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
            <defs><linearGradient id="hxAf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82ff" stop-opacity=".55"/><stop offset="1" stop-color="#3b82ff" stop-opacity="0"/></linearGradient></defs>
            ${[0, 25, 50, 75, 100].map(v => `<line class="grid" x1="${padL}" x2="${W - 6}" y1="${ys(v).toFixed(1)}" y2="${ys(v).toFixed(1)}"/><text class="ax" x="${padL - 6}" y="${(ys(v) + 3).toFixed(1)}" text-anchor="end">${v}</text>`).join("")}
            ${xLabels.map(o => `<text class="ax" x="${xs(o.i).toFixed(1)}" y="${H - 5}" text-anchor="${o.i === 0 ? "start" : o.i === ser.length - 1 ? "end" : "middle"}">${esc(o.r.d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }))}</text>`).join("")}
            ${ser.length ? `<path class="area" d="${lineP} L${pP[pP.length - 1][0].toFixed(1)} ${ys(0).toFixed(1)} L${pP[0][0].toFixed(1)} ${ys(0).toFixed(1)} Z" fill="url(#hxAf)"/>
            <path class="l lp" pathLength="100" d="${lineP}" id="hxLp"/>
            <path class="l lflow" d="${lineP}"/>
            <circle class="hx-run" r="4"><animateMotion dur="7s" begin="2s" repeatCount="indefinite" rotate="auto"><mpath href="#hxLp"/></animateMotion></circle>
            <path class="l la" pathLength="100" d="${hxSmooth(pA)}"/>
            <path class="l ll" pathLength="100" d="${hxSmooth(pL)}"/>
            ${pP.map((p, i) => `<circle class="pt" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" style="animation-delay:${(.8 + i * .03).toFixed(2)}s"/>`).join("")}
            <line class="hx-now" x1="${pP[pP.length - 1][0].toFixed(1)}" x2="${pP[pP.length - 1][0].toFixed(1)}" y1="${pP[pP.length - 1][1].toFixed(1)}" y2="${ys(0).toFixed(1)}"/>
            <circle class="pt-now" cx="${pP[pP.length - 1][0].toFixed(1)}" cy="${pP[pP.length - 1][1].toFixed(1)}" r="5"/>` : ""}
            <line class="hx-cross" x1="0" x2="0" y1="10" y2="${ys(0).toFixed(1)}" style="opacity:0"/>
          </svg>
          <div class="hx-tip" hidden></div>
        </div>
      </div>
      <div class="hx-card">
        <div class="hx-h"><span class="hx-hi o">${HXI.clock}</span><b>Overtime trend</b><span class="hx-tag">Last 30 days</span></div>
        <div class="hx-legend">${lastFinal ? `<em class="hx-badge"><b>${fmtMin(Math.max(0, lastFinal.ot))}</b> on ${esc(lastFinal.d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }))}</em>` : ""}<span><i style="background:linear-gradient(#2fa8ff,#6b4dff)"></i>Team overtime per day</span></div>
        <div class="hx-chartbox" id="hxOt">
          <svg class="hx-ot" viewBox="0 0 ${W2} ${H}" preserveAspectRatio="none">
            <defs><linearGradient id="hxScan" x1="0" x2="1"><stop offset="0" stop-color="#7fc4ff" stop-opacity="0"/><stop offset=".5" stop-color="#7fc4ff" stop-opacity=".16"/><stop offset="1" stop-color="#7fc4ff" stop-opacity="0"/></linearGradient><linearGradient id="hxBf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2fb8ff"/><stop offset="1" stop-color="#5a2bd8"/></linearGradient></defs>
            ${[0, .25, .5, .75, 1].map(f => { const v = topH * f, y = 10 + ch - f * ch; return `<line class="grid" x1="${padL}" x2="${W2 - 6}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="ax" x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end">${Math.round(v / 60)}h</text>`; }).join("")}
            ${ser.map((r, i) => { const v = Math.max(0, r.ot), h = v / topH * ch, x = padL + i * bw + bw * .22, w = bw * .56; return `<rect class="hxb${r.today ? " today" : ""}" x="${x.toFixed(1)}" y="${(10 + ch - h).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(h, v ? 2 : 0).toFixed(1)}" rx="${Math.min(4, w / 2).toFixed(1)}" style="animation-delay:${(.3 + i * .03).toFixed(2)}s, ${(i * .12).toFixed(2)}s"><title>${esc(r.d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }))}: ${r.today ? "today (not counted yet)" : fmtMin(v) + " overtime" + (r.short ? " · " + fmtMin(r.short) + " short" : "")}</title></rect>`; }).join("")}
            ${xLabels.map(o => `<text class="ax" x="${(padL + o.i * bw + bw / 2).toFixed(1)}" y="${H - 5}" text-anchor="${o.i === 0 ? "start" : o.i === ser.length - 1 ? "end" : "middle"}">${esc(o.r.d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }))}</text>`).join("")}
          <rect class="hx-scan" x="0" y="10" width="60" height="${ch}" fill="url(#hxScan)"/></svg>
        </div>
      </div>
    </div>

    <div class="hx-row2">
      <div class="hx-card">
        <div class="hx-h"><span class="hx-hi">${HXI.team}</span><b>Team activity</b><button type="button" class="hx-view" data-goto="at">✎ Edit attendance</button><button type="button" class="hx-view" data-goto="tm">View all ${HXI.arrow}</button></div>
        <div class="hx-table">
          <div class="hx-th"><span>Employee</span><span>Leaves left</span><span>Status</span><span>Check in</span><span>Hours</span></div>
          ${rows.map((x, i) => { const t = x.m.todayDay; return `
          <button type="button" class="hx-row" data-id="${esc(x.id)}" style="animation-delay:${(.15 + i * .05).toFixed(2)}s">
            <span class="hx-emp"><span class="avatar a${i % 6}${x.today.key === "in" ? " nowin" : ""}">${esc(initials(x.emp.name || x.id))}</span><b>${esc(x.emp.name || x.id)}</b></span>
            <span class="hx-c"><small>Leaves left</small><b class="${x.s.remaining < 0 ? "neg" : ""}">${x.s.remaining}<i> / ${x.s.total}</i></b></span>
            <span class="hx-c">${stPill(x)}${t.late === "Y" ? `<em class="late">late</em>` : ""}</span>
            <span class="hx-c"><small>Check in</small>${t.firstIn ? esc(t.firstIn) : "—"}</span>
            <span class="hx-c"><small>Hours</small>${t.work >= 1 ? fmtMin(t.work) : "—"}</span>
          </button>`; }).join("")}
        </div>
      </div>
      <div class="hx-card hx-stat">
        <div class="hx-h"><span class="hx-hi">${HXI.chart}</span><b>Team today</b></div>
        ${offToday ? `<p class="empty-note">Today is a day off.</p>` : `
        <div class="hx-st">
          <svg class="hx-donut" viewBox="0 0 160 160"><g class="hx-orb"><circle cx="80" cy="80" r="76" fill="none" stroke="rgba(120,170,255,.35)" stroke-width="1.2" stroke-dasharray="2 7"/><circle cx="80" cy="4" r="3" fill="#7fc4ff"/></g><circle cx="80" cy="80" r="60" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="18"/>${donutSegs}
            <text x="80" y="80" text-anchor="middle" class="n">${act.length}</text><text x="80" y="99" text-anchor="middle" class="l">Total</text></svg>
          <div class="hx-sl">${segs.map(([n, v, c]) => `<div><i style="background:${c}"></i><span>${n}</span><b>${v}</b><em>${hxPct(v, stTot)}%</em></div>`).join("")}
            ${away ? `<p class="pnote">${away} on break / namaz right now</p>` : ""}</div>
        </div>`}
      </div>
    </div>

    <div class="cgrid">
      <div class="g">
        <div class="g-h"><b>Leaves used by person · ${yr}</b></div>
        ${byUse.length ? `<div class="donut-wrap">
          <svg class="donut" viewBox="0 0 300 300" role="img" aria-label="${esc("Leaves used: " + byUse.map(x => (x.emp.name || x.id) + " " + x.s.usedCount).join(", "))}">
            <g class="spin"><circle cx="150" cy="150" r="92" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="26"></circle>${arcs.join("")}${labels.join("")}</g>
            <text x="150" y="146" text-anchor="middle" class="dc-n">${used}</text><text x="150" y="168" text-anchor="middle" class="dc-l">leaves used</text>
          </svg>
        </div>` : `<p class="empty-note">No leaves used yet in ${yr}.</p>`}
      </div>
      <div class="g">
        <div class="g-h"><b>Overtime balance by person</b><span>short ← → extra</span></div>
        <div class="dbars">${byOt.map((x, i) => { const v = x.m.balance, w = Math.round(Math.abs(v) / maxAbs * 100); return `
          <div class="dbar"><span>${esc(x.emp.name || x.id)}</span>
            <span class="l">${v < 0 ? `<i class="dn" style="width:${w}%;animation-delay:${.4 + i * .06}s"></i>` : ""}</span>
            <span class="r">${v > 0 ? `<i class="up" style="width:${w}%;animation-delay:${.4 + i * .06}s"></i>` : ""}</span>
            <b class="${tone(v)}">${Math.round(v) ? signed(v) : "0m"}</b></div>`; }).join("")}</div>
      </div>
    </div>
    <div class="bgrid two">
      <div class="g">
        <div class="g-h"><b>Waiting for decision</b>${pend.length ? `<button type="button" class="hx-view" data-goto="rq">All ${pend.length} ${HXI.arrow}</button>` : ""}</div>
        ${pend.length ? pend.slice(0, 3).map(r => `<div class="wcard preq" role="button" tabindex="0" data-id="${esc(r.id)}">
          <b>${esc(r.name)} · ${esc(reqTypeLabel(r))} · ${daysTxt((r.dates || []).length)}</b>
          <span>${esc((r.dates || []).map(shortDateOf).join(", "))} · ${esc(String(r.text || "").replace(/^Emergency:\s*/i, ""))}</span>
          <span class="muted">${r.left} left now${r.over ? " · paid leaves used up" : ""} · approve in Slack</span></div>`).join("") : `<p class="empty-note">Nothing waiting. 🎉</p>`}
      </div>
      <div class="g">
        <div class="g-h"><b>1 January ${yr + 1} — they start with</b></div>
        <div class="tiles27">${next.map(n => `<div class="${n.n < LVR_ANNUAL() ? "lo" : "hi"}"><b>${n.n}</b><span>${esc(n.name)}</span></div>`).join("")}</div>
      </div>
    </div>`;
}

/* chart par mouse / ungli: us din ka haal */
function hxWireCharts(box){
  const cb = box.querySelector("#hxAtt"); if(!cb) return;
  let pts = []; try{ pts = JSON.parse(cb.dataset.pts || "[]"); }catch(e){}
  if(!pts.length) return;
  const svg = cb.querySelector("svg"), tip = cb.querySelector(".hx-tip"), cross = cb.querySelector(".hx-cross");
  const show = ev => {
    const r = svg.getBoundingClientRect(), cx = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
    const vbX = cx / r.width * 640, i = Math.max(0, Math.min(pts.length - 1, Math.round((vbX - 30) / (640 - 36) * (pts.length - 1))));
    const p = pts[i], px = 30 + (pts.length > 1 ? i / (pts.length - 1) * (640 - 36) : 0);
    cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.style.opacity = 1;
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(p.d)}${p.today ? " · today" : ""}</b><span><i style="background:#38a8ff"></i>Present ${p.np} · ${p.p}%</span><span><i style="background:#9b6bff"></i>Absent ${p.na}</span><span><i style="background:#2fe0a0"></i>On leave ${p.nl}</span>`;
    const left = px / 640 * r.width;
    tip.style.left = Math.min(Math.max(left, 70), r.width - 70) + "px";
  };
  const hide = () => { tip.hidden = true; cross.style.opacity = 0; };
  svg.addEventListener("mousemove", show); svg.addEventListener("mouseleave", hide);
  svg.addEventListener("touchstart", show, { passive: true }); svg.addEventListener("touchmove", show, { passive: true }); svg.addEventListener("touchend", () => setTimeout(hide, 1600));
}

/* Leaves tab: har employee ka is saal ka hisaab + agle saal ki shuruat, aur aane wali chuttiyan */
function teamLeaves(act, yr){
  const today = ymd(pkToday()), until = ymd(addDays(pkToday(), 30));
  const up = [];
  act.forEach(x => {
    (x.emp.leaves || []).forEach(l => { const d = parseDate(l.date); if(!d) return; const k = ymd(d); if(k >= today && k <= until) up.push({ k, id: x.id, name: x.emp.name || x.id, reason: l.reason, st: "Approved" }); });
    (x.emp.requests || []).forEach(r => { if(r.status === "Waiting" && (r.type === "Leave" || r.type === "Emergency")) (r.dates || []).forEach(k => { if(k >= today && k <= until) up.push({ k, id: x.id, name: x.emp.name || x.id, reason: r.text, st: "Waiting" }); }); });
  });
  up.sort((a, b) => a.k < b.k ? -1 : a.k > b.k ? 1 : a.name.localeCompare(b.name));
  const dec = pkToday().getMonth() === 11;
  return `
    ${dec ? `<div class="info-note"><b>New year:</b> on 1 January ${yr + 1} everyone gets ${LVR_ANNUAL()} paid leaves plus whatever is left from ${yr} (minus if they took more). The "Starts ${yr + 1}" column shows it — it changes if anything changes before 31 December.</div>` : ""}
    <div class="elist lv" id="lvList">
      <div class="ehead" aria-hidden="true"><span></span><span>Employee</span><span>Left ${yr}</span><span>Used</span><span>Emergency</span><span>Waiting</span><span>Starts ${yr + 1}</span><span></span></div>
      ${act.map(({ id, emp, s }, i) => {
        const c = s.ledger ? s.ledger.current : null;
        const next = c ? LVR_ANNUAL() + c.closing : null;
        return `
        <button type="button" class="erow" data-id="${esc(id)}" style="animation-delay:${Math.min(i, 14) * 30}ms">
          <span class="avatar">${esc(initials(emp.name || id))}</span>
          <span class="ename"><b>${esc(emp.name || id)}</b>${c && c.carried ? `<span class="chip ${c.carried < 0 ? "bad" : "info"}"><i></i>${c.carried < 0 ? "−" : "+"}${Math.abs(c.carried)} from ${yr - 1}</span>` : ""}</span>
          <span class="emet"><small>Left ${yr}</small><b class="${s.remaining < 0 ? "neg" : ""}">${s.remaining}<i> / ${s.total}</i></b></span>
          <span class="emet"><small>Used</small><b>${s.usedCount}</b></span>
          <span class="emet"><small>Emergency</small><b class="${c && c.emergencyUsed >= LVR.EMERGENCY ? "neg" : ""}">${c ? c.emergencyUsed : 0}<i> / ${LVR.EMERGENCY}</i></b></span>
          <span class="emet"><small>Waiting</small><b class="${s.pending ? "" : "muted"}">${s.pending ? daysTxt(s.pending) : "—"}</b></span>
          <span class="emet"><small>Starts ${yr + 1}</small><b class="${next != null && next < LVR_ANNUAL() ? "neg" : "pos"}">${next != null ? next : "—"}</b></span>
          ${I.chev}
        </button>`;
      }).join("")}
    </div>
    <div class="sub-h">Leaves in the next 30 days <span class="pill">${up.length}</span></div>
    ${up.length ? `<div class="list">${up.map((u, i) => `
      <div class="list-item uprow" role="button" tabindex="0" data-id="${esc(u.id)}" style="animation-delay:${Math.min(i, 12) * 25}ms;cursor:pointer">
        ${calBadge(u.k, false)}
        <div class="li-body"><div class="li-title">${esc(u.name)}</div><div class="li-sub">${esc(String(u.reason || "Leave").replace(/^Emergency:\s*/i, ""))} · ${esc(fmtLong(u.k))}</div></div>
        <span class="badge ${u.st === "Waiting" ? "neutral" : ""}">${u.st === "Waiting" ? "⏳ Waiting" : "✅ Approved"}</span>
      </div>`).join("")}</div>` : `<div class="list"><p class="empty-note">No leaves in the next 30 days.</p></div>`}`;
}

/* Fired: Slack se nikal diye gaye (Employees tab G = Fired). History safe hai — click karke dekh sakte hain */
function firedList(fired){
  if(!fired.length) return `<div class="list"><p class="empty-note">No fired employees. When someone is removed from Slack, they move here automatically (once a day).</p></div>`;
  return `
    <div class="elist fired">
      <div class="ehead" aria-hidden="true"><span></span><span>Employee</span><span>Left on</span><span>Leaves left</span><span>Overtime</span><span>Loan left</span><span></span></div>
      ${fired.map(({ id, emp, m, s, L }, i) => `
        <button type="button" class="erow" data-id="${esc(id)}" style="animation-delay:${Math.min(i, 14) * 30}ms">
          <span class="avatar">${esc(initials(emp.name || id))}</span>
          <span class="ename"><b>${esc(emp.name || id)}</b><span class="chip bad"><i></i>Fired</span></span>
          <span class="emet"><small>Left on</small><b>${emp.leftOn ? esc(shortDateOf(emp.leftOn)) : "—"}</b></span>
          <span class="emet"><small>Leaves left</small><b class="${s.remaining < 0 ? "neg" : ""}">${s.remaining}</b></span>
          <span class="emet"><small>Overtime</small><b class="${tone(m.balance)}">${Math.round(m.balance) ? signed(m.balance) : "0m"}</b></span>
          <span class="emet"><small>Loan left</small><b class="${L.remaining ? "neg" : "muted"}">${L.has ? (L.remaining ? money(L.remaining) : "Paid") : "—"}</b></span>
          ${I.chev}
        </button>`).join("")}
    </div>
    <p class="att-note">Fired = removed from Slack (checked once a day). They can no longer log in. To undo, clear the Status (column G) in the Employees tab.</p>`;
}

/* Admin home: jin requests ka faisla baqi hai */
function pendingBlock(all){
  const pend = [];
  all.forEach(x => (x.emp.requests || []).forEach(r => { if(r.status === "Waiting") pend.push({ ...r, id: x.id, name: x.emp.name || x.id }); }));
  if(!pend.length) return "";
  pend.sort((a, b) => String(a.posted) < String(b.posted) ? -1 : 1);
  return `
    <div class="sub-h">Requests waiting for a decision <span class="pill">${pend.length}</span></div>
    <div class="list">${pend.map((r, i) => `
      <div class="list-item preq" role="button" tabindex="0" data-id="${esc(r.id)}" style="animation-delay:${Math.min(i, 12) * 30}ms;cursor:pointer">
        <div class="li-body">
          <div class="li-title">${esc(r.name)} ${r.type === "Emergency" ? `<span class="tag red">Emergency</span>` : r.type && r.type !== "Leave" ? `<span class="tag">${esc(r.type)}</span>` : ""} <span class="li-sub">· asked ${esc(shortDateOf(String(r.posted).slice(0, 10)))}</span></div>
          <div class="li-sub">${(r.dates || []).length ? `<b>${esc(r.dates.map(shortDateOf).join(", "))}</b> · ` : ""}${esc(String(r.text || "Leave request").replace(/^Emergency:\s*/i, ""))}${r.over ? ` · <b class="neg">paid leaves used up</b>` : ""}</div>
        </div>
        <span class="badge neutral">⏳ Waiting</span>
      </div>`).join("")}</div>
    <p class="att-note">Approve / reject from the Slack DM (✅ ❌ buttons).</p>`;
}

/* ---------- Ek employee: sirf usi ka data ---------- */
function adminEmployee(id){
  adminEditId = id;
  const box = $("adminResult");
  const emp = data[id], m = attModel(emp), s = summary(emp), L = loanInfo(emp);
  const today = todayInfo(m);
  const cur = m.months.length ? m.months[m.months.length - 1] : null;
  const rq = monthReq(m, cur);
  const myIssues = adminIssues.filter(x => String(x.name || "").toLowerCase() === String(emp.name || id).toLowerCase() || x.id === id);

  box.innerHTML = `
    <div class="dash">
      <button type="button" class="backbtn" id="backBtn">‹ All employees</button>
      <div class="dash-head emp-top">
        <div class="avatar lg">${esc(initials(emp.name || id))}</div>
        <div class="grow"><h3>${esc(emp.name || id)}</h3>${emp.status === "Fired" ? `<span class="chip bad"><i></i>Fired${emp.leftOn ? " · " + esc(shortDateOf(emp.leftOn)) : ""} — removed from Slack</span>` : chip(today)}</div>
        <button type="button" class="mini-btn" id="empEdit">✎ Edit attendance</button>
      </div>

      <div class="stats-row four tiles">
        <div class="stat"><span class="label">Leaves left</span><span class="num ${s.remaining < 0 ? "neg" : ""}">${s.remaining}<small> / ${s.total}</small></span></div>
        <div class="stat"><span class="label">Overtime balance</span><span class="num ${tone(m.balance)}">${Math.round(m.balance) ? signed(m.balance) : "0m"}</span></div>
        <div class="stat"><span class="label">${cur ? esc(monthLabel(cur.start)) : "This month"}</span><span class="num">${cur ? fmtMin(cur.t.work) : "—"}${cur ? `<small> / ${fmtMin(rq.required)}</small>` : ""}</span>${reqReason(rq) ? `<span class="why">${esc(reqReason(rq))}</span>` : ""}</div>
        <div class="stat"><span class="label">Loan left</span><span class="num ${L.remaining ? "neg" : ""}">${L.has ? (L.remaining ? money(L.remaining) : "Paid") : "—"}</span></div>
      </div>

      ${segmented("adNav", "Overview", "Leaves", "Hours", "Loan")}
      <div id="aOverview"></div>
      <div id="aLeaves" hidden></div>
      <div id="aHours" hidden></div>
      <div id="aLoan" hidden></div>

      <button type="button" class="backbtn bottom" id="backBtn2">‹ All employees</button>
    </div>`;

  /* Overview */
  const lastLeaves = s.used.slice().reverse().slice(0, 3);
  $("aOverview").innerHTML = `
    <div class="ov-grid">
      <div>
        <div class="sub-h">Today</div>
        <div class="alist">${dayRow(m.todayDay, { click: true })}</div>
        ${cur ? `<div class="sub-h">${esc(monthLabel(cur.start))} — so far</div>
        <div class="apanel">${sumPanel(cur.t, true)}${reqPanel(rq)}${ymd(cur.end) < ATT.OT_START ? "" : statement(cur, monthShort(new Date(cur.start.getFullYear(), cur.start.getMonth() + 1, 1)))}</div>` : ""}
      </div>
      <div>
        <div class="sub-h">Overtime</div>
        ${nextLeavePanel(m)}
        <div class="sub-h">Leaves</div>
        <div class="apanel"><div class="lv-rows">
          <div><span>${s.year ? `Total ${s.year} (${s.opening} + extra − cut)` : "Total (10 + extra − cut)"}</span><b>${s.total}</b></div>
          <div><span>Used</span><b>${s.usedCount}</b></div>
          <div class="tot"><span>${s.remaining < 0 ? "Over limit" : "Left"}</span><b class="${s.remaining < 0 ? "neg" : ""}">${s.remaining}</b></div>
        </div>${lastLeaves.length ? `<p class="pnote">Last leave: ${esc(fmtLong(lastLeaves[0].date))}${lastLeaves[0].reason ? " · " + esc(lastLeaves[0].reason) : ""}</p>` : ""}</div>
        ${L.has ? `<div class="sub-h">Loan</div>
        <div class="apanel"><div class="lv-rows">
          <div><span>Total loan</span><b>${money(L.taken)}</b></div>
          <div><span>Paid back</span><b class="pos">${money(L.paid)}</b></div>
          <div class="tot"><span>Remaining</span><b class="${L.remaining ? "neg" : "pos"}">${money(L.remaining)}</b></div>
        </div>${L.remaining && L.inst ? `<p class="pnote">Next installment ${money(L.next)} · about ${L.months} month${L.months > 1 ? "s" : ""} left</p>` : ""}</div>` : ""}
      </div>
    </div>
    ${myIssues.length ? issuesBlock(myIssues) : ""}`;

  /* Leaves */
  $("aLeaves").innerHTML = adminLeaves(emp, s, m);
  if(ledgerOf(emp)) wireLeaveYears(emp, "al"); else wireSegmented("alSeg", ["alUsed", "alExtra", "alCut"]);

  /* Hours: Months & weeks · Daily · Overtime */
  $("aHours").innerHTML = `
    ${segmented("ahNav", "Monthly", "Daily", "Overtime")}
    <div id="hMonthly"></div><div id="hDaily" hidden></div><div id="hOvertime" hidden></div>
    <p class="att-note">From Slack check-in / check-out. Break (up to 1h) is not counted as work; namaz time counts as work.</p>`;
  const openDay = d => {
    if(!d) return;
    $("adNav").querySelector('button[data-i="2"]').click();
    $("ahNav").querySelector('button[data-i="1"]').click();
    $("hDaily").goTo(d);
    $("aHours").scrollIntoView({ behavior: "smooth", block: "start" });
  };
  mountMonthWeeks(m, $("hMonthly"), openDay);
  mountDaily(m, $("hDaily"));
  mountOvertime(m, $("hOvertime"), openDay);
  const hp = ["hMonthly", "hDaily", "hOvertime"];
  wireSegmented("ahNav", hp);
  $("ahNav").querySelectorAll("button").forEach(b => b.addEventListener("click", () => animateNumbers($(hp[b.dataset.i]))));

  /* Loan */
  $("aLoan").innerHTML = viewLoan(emp);

  const panes = ["aOverview", "aLeaves", "aHours", "aLoan"];
  wireSegmented("adNav", panes);
  $("adNav").querySelectorAll("button").forEach(b => b.addEventListener("click", () => animateNumbers($(panes[b.dataset.i]))));
  $("aOverview").querySelectorAll(".arow.click").forEach(r => r.onclick = () => openDay(parseDate(r.dataset.day)));
  $("backBtn").onclick = $("backBtn2").onclick = backToList;
  $("empEdit").onclick = () => { edSel.id = id; edSel.day = ymd(pkToday()); location.hash = "at"; };
  wireIssues(box);
  animateNumbers(box);
}

/* Leaves: poori history, mahine ke hisaab se */
function groupByMonth(items){
  const g = new Map();
  items.forEach(it => {
    const d = parseDate(it.date);
    const k = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : "zz";
    if(!g.has(k)) g.set(k, { label: d ? monthLabel(d) : "No date", items: [] });
    g.get(k).items.push(it);
  });
  return [...g.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(e => e[1]);
}
function adminLeaves(emp, s, m){
  if(!ledgerOf(emp)) return adminLeavesOld(emp, s, m);
  return `
    <div class="lv-top">${leaveHero(s)}${yearStatement(s.ledger.current, s.ledger.year)}</div>
    ${requestsBlock(emp.requests, false)}
    ${leaveYears(emp, "al")}`;
}
function adminLeavesOld(emp, s, m){
  const used = s.used.slice();
  const extra = s.extra.items.concat(m.rewards).sort(sortByDate);
  const cuts = m.cuts.map(c => ({ date: c.date, reason: "Cut — 8h short time", days: 1 }));
  const groups = (list, kind) => list.length
    ? groupByMonth(list).map(g => `<div class="sub-h">${esc(g.label)} <span class="pill">${g.items.reduce((t, x) => t + (num(x.days) || 1), 0)}</span></div>${leaveList(g.items.slice().reverse(), kind)}`).join("")
    : leaveList([], kind);
  return `
    <div class="lv-top"><div class="widget">
      ${ring(s)}
      <div class="legend">
        <div class="legend-row"><span class="sw" style="background:linear-gradient(135deg,var(--blue),var(--purple))"></span><span class="lbl">Used</span><span class="val">${s.usedCount}</span></div>
        <div class="legend-row"><span class="sw" style="background:var(--green)"></span><span class="lbl">Extra earned</span><span class="val">${s.extraAll ? "+" + s.extraAll : 0}</span></div>
        ${s.otCut ? `<div class="legend-row"><span class="sw" style="background:var(--red)"></span><span class="lbl">Cut (short time)</span><span class="val">−${s.otCut}</span></div>` : ""}
        <div class="legend-row"><span class="sw" style="background:color-mix(in srgb,var(--text) 25%,transparent)"></span><span class="lbl">Total available</span><span class="val">${s.total}</span></div>
      </div>
    </div>
    <div class="apanel">
      <div class="lv-rows">
        <div><span>Annual leaves</span><b>${ANNUAL_LEAVES}</b></div>
        <div><span>Extra — worked on off day</span><b class="pos">+${s.extra.count}</b></div>
        <div><span>Extra — from overtime</span><b class="pos">+${s.otRewards}</b></div>
        ${s.otCut ? `<div><span>Cut — short time (8h each)</span><b class="neg">−${s.otCut}</b></div>` : ""}
        <div><span>Leaves used</span><b>${s.usedCount ? "−" + s.usedCount : 0}</b></div>
        <div class="tot"><span>${s.remaining < 0 ? "Over limit" : "Leaves available"}</span><b class="${s.remaining < 0 ? "neg" : ""}">${s.remaining}</b></div>
      </div>
    </div></div>
    ${requestsBlock(emp.requests)}
    ${segmented("alSeg", `Taken <span class="pill">${s.usedCount}</span>`, `Extra <span class="pill">${s.extraAll}</span>`, `Cut <span class="pill">${s.otCut}</span>`)}
    <div id="alUsed">${groups(used, "used")}</div>
    <div id="alExtra" hidden>${extra.length || !s.extraAll ? groups(extra, "extra") : `<div class="list"><p class="empty-note">+${s.extraAll} extra leave(s).</p></div>`}</div>
    <div id="alCut" hidden>${cuts.length ? groups(cuts, "used") : `<div class="list"><p class="empty-note">No paid leave cut.</p></div>`}</div>`;
}

/* Mahina -> us ke saare haftay -> din */
function mountMonthWeeks(m, el, openDay){
  if(!m.months.length){
    el.innerHTML = `<div class="alist"><p class="empty-note">Working hours will appear here once Slack check-ins are synced.</p></div>`;
    return;
  }
  let idx = m.months.length - 1, openWk = null;
  if(keep.month){ const f = m.months.findIndex(x => x.key === keep.month); if(f >= 0) idx = f; }
  const render = () => {
    const mo = m.months[idx];
    keep.month = idx === m.months.length - 1 ? "" : mo.key;
    const nextName = monthShort(new Date(mo.start.getFullYear(), mo.start.getMonth() + 1, 1));
    const weeks = [];
    for(let ws = weekStart(mo.start), n = 1; ws <= mo.end && ws <= m.today; ws = addDays(ws, 7), n++){
      const from = ws < mo.start ? mo.start : ws, we = addDays(ws, 6), to = we > mo.end ? mo.end : we;
      const days = [];
      for(let d = new Date(from); d <= to && d <= m.today; d = addDays(d, 1)) days.push(dayAt(m, d));
      const t = totals(days);
      const hasToday = m.today >= from && m.today <= to;
      weeks.push({ n, from, to, days, t, hasToday, key: ymd(from) });
    }
    if(openWk == null){ const w = weeks.find(x => x.hasToday) || weeks[weeks.length - 1]; openWk = w ? w.key : ""; }
    const net = t => ATT.SHORT_REDUCES_OVERTIME ? t.ot - t.short : t.ot;
    el.innerHTML = `
      <div class="navrow">
        <button type="button" class="nb" data-d="-1" aria-label="Previous month" ${idx <= 0 ? "disabled" : ""}>‹</button>
        <label class="msel">
          <select id="mPick" aria-label="Choose month">${m.months.map((x, i) => `<option value="${i}" ${i === idx ? "selected" : ""}>${monthLabel(x.start)}</option>`).slice().reverse().join("")}</select>
          <small>${mo.status === "Final" ? "Final · saved" : mo.current ? "This month — so far" : "Closing — final in a few days"}</small>
        </label>
        <button type="button" class="nb" data-d="1" aria-label="Next month" ${idx >= m.months.length - 1 ? "disabled" : ""}>›</button>
      </div>
      <div class="mw-grid">
        <div class="apanel">
          ${sumPanel(mo.t, true)}
          ${reqPanel(monthReq(m, mo))}
          ${ymd(mo.end) < ATT.OT_START
            ? `<p class="pnote">Overtime and short time are counted from <b>${otStartLabel()}</b>. This month is shown for record only.</p>`
            : statement(mo, nextName)}
        </div>
        <div>
          <div class="sub-h">Weeks in ${esc(monthLabel(mo.start))}</div>
          <div class="wklist">${weeks.map(w => `
            <div class="wk${w.key === openWk ? " open" : ""}" data-k="${w.key}">
              <button type="button" class="wk-head">
                <span class="wk-n"><b>Week ${w.n}</b><small>${shortDate(w.from)}${+w.from === +w.to ? "" : " – " + shortDate(w.to)}${w.hasToday ? " · now" : ""}</small></span>
                <span class="wk-mid"><b>${fmtMin(w.t.work)}</b><small> / ${fmtMin(w.t.required)}</small>
                  <em>${w.t.worked} day${w.t.worked === 1 ? "" : "s"}${w.t.ot ? ` · OT +${fmtMin(w.t.ot)}` : ""}${w.t.short ? ` · Short −${fmtMin(w.t.short)}` : ""}${w.t.leave ? ` · ${w.t.leave} leave` : ""}</em></span>
                ${w.t.worked && w.t.pre === w.t.worked ? `<span class="anet muted">Not counted</span>` : `<span class="anet ${tone(net(w.t))}">${Math.round(net(w.t)) ? signed(net(w.t)) : "0m"}</span>`}
                ${I.chev}
              </button>
              <div class="wk-body"><div><div class="alist">${w.days.map(x => dayRow(x, { click: x.kind !== "upcoming" && x.kind !== "nodata" })).join("")}</div></div></div>
            </div>`).join("") || `<div class="alist"><p class="empty-note">No weeks yet.</p></div>`}</div>
          <p class="att-note">Tap a week to see its days, and a day to see how it was calculated.</p>
        </div>
      </div>
      <div class="sub-h">All months</div>
      <div class="alist">${m.months.map((x, i) => ({ x, i })).reverse().map(({ x, i }) => `
        <div class="arow click mrow${i === idx ? " is-today" : ""}" data-i="${i}">
          <div class="adate"><small class="mo">${x.start.getFullYear()}</small><b>${monthShort(x.start)}</b><small>${x.current ? "so far" : ""}</small></div>
          <div class="abody"><div class="amain">${fmtMin(x.t.work)}<span class="of"> / ${fmtMin(x.t.required)}</span></div>
            <div class="asub">${ymd(x.end) < ATT.OT_START ? "Before overtime tracking" : `Overtime +${fmtMin(x.ot)}${x.short && ATT.SHORT_REDUCES_OVERTIME ? ` · Short −${fmtMin(x.short)}` : ""} · Carried ${signed(x.carryOut)}`}</div></div>
          <div class="aright">${ymd(x.end) < ATT.OT_START ? `<span class="ast">Not counted</span>` : x.leaves ? `<span class="badge">+${x.leaves} leave${x.leaves > 1 ? "s" : ""}</span>` : `<span class="ast">No leave</span>`}</div>
        </div>`).join("")}</div>`;
    el.querySelectorAll(".nb").forEach(bt => bt.onclick = () => { idx += +bt.dataset.d; openWk = null; render(); animateNumbers(el); });
    $("mPick").onchange = e => { idx = +e.target.value; openWk = null; render(); animateNumbers(el); };
    el.querySelectorAll(".wk-head").forEach(h => h.onclick = () => {
      const wk = h.parentElement, on = !wk.classList.contains("open");
      el.querySelectorAll(".wk.open").forEach(x => x.classList.remove("open"));
      wk.classList.toggle("open", on); openWk = on ? wk.dataset.k : "";
    });
    el.querySelectorAll(".arow.mrow").forEach(r => r.onclick = () => { idx = +r.dataset.i; openWk = null; render(); animateNumbers(el); el.scrollIntoView({ behavior: "smooth", block: "start" }); });
    el.querySelectorAll(".wk .arow.click").forEach(r => r.onclick = () => openDay(parseDate(r.dataset.day)));
  };
  render();
}

/* ---------- Admin auto refresh (har 60 second) — wahi screen, wahi tab ---------- */
const ADMIN_TABS = ["adNav", "ahNav", "alSeg", "otSeg"];
let adminSess = null;
function startAdminRefresh(user, pass, d){
  const first = !adminSess;
  adminSess = { user, pass, sig: JSON.stringify(d) };
  if(!first) return;
  setInterval(refreshAdmin, 60 * 1000);
  document.addEventListener("visibilitychange", () => { if(!document.hidden) refreshAdmin(); });
}
async function refreshAdmin(){
  if(!adminSess || document.hidden || adminSess.busy) return;
  adminSess.busy = true;
  try{
    const res = await api({ action:"admin", user: adminSess.user, pass: adminSess.pass, refresh: true });
    if(!res.ok) return;
    const d = { employees: res.employees || {}, issues: res.issues || [] };
    const sig = JSON.stringify(d);
    if(sig === adminSess.sig) return;
    adminSess.sig = sig;
    rememberLogin("ot-admin-data", d);
    const tabs = ADMIN_TABS.map(id => [id, $(id) ? $(id).dataset.active : "0"]);
    const q = $("empSearch") ? $("empSearch").value : "";
    const y = window.scrollY;
    data = d.employees; adminIssues = d.issues;
    if(edDirty && !adminSess.keepEdit && document.querySelector(".apanel.ed, .dt-form")) return;   // admin abhi edit kar raha hai: naya data rakh lo, screen baad mein
    renderAdmin();
    tabs.forEach(([id, i]) => { if(i && i !== "0" && $(id)) $(id).querySelector(`button[data-i="${i}"]`)?.click(); });
    if(q && $("empSearch")){ $("empSearch").value = q; $("empSearch").dispatchEvent(new Event("input")); }
    window.scrollTo(0, y);
  } finally { adminSess.busy = false; }
}


/* =========================================================
   WORKING HOURS  (Slack check in / check out se — koi nayi entry nahi)
   Server data: emp.attendance = [{date, firstIn, lastOut, work, brk, namaz,
                ot, short, required, status, final, openSince}]  (minutes)
                -> Google Sheet "Daily Summary" tab (Attendance.gs banata hai)

   Hisaab (Attendance.gs ke runMonth jaisa — dono same rakhein):
   - Worked   = check in se check out tak ka waqt (break nahi, namaz kaam mein ginti hai)
   - Required = 8h har Mon–Sat din jis ka check in + check out poora ho
                Sunday weekly off: required 0, saara kaam overtime
   - Din ka overtime = worked − 8h (agar zyada) · short = 8h − worked (agar kam)
   - Check out na ho to din nahi gina jata (admin Raw Log mein theek kare)
   - Balance = Carried in + Overtime − Short (din-ba-din)
     Jis din balance 8h ho: 1 extra leave, −8h. Baqi agle din / mahine.
   - Permanent record Google Sheet mein: "Overtime Months" + "Earned Leaves".
     "Overtime History" mein sirf aakhri 2 haftay.
   ========================================================= */
const ATT = {
  TARGET: 480,                    // 8h
  OFF_DAYS: [0],                  // 0 = Sunday
  HOLIDAYS: {},                   // { 'yyyy-mm-dd': 'Reason' } — Google Sheet "Holidays" tab: us din sab ke liye off, saara kaam overtime
  PER_LEAVE: 480,                 // 8h overtime = 1 extra leave
  ALLOWED_BREAK: 60,              // Attendance.gs ALLOWED_BREAK_MINUTES (sirf dikhane ke liye)
  GRACE: 10,                      // Attendance.gs GRACE_MINUTES: 1h 10m tak break = 1h
  OT_START: "2026-10-24",         // overtime / short ISI DIN se (Attendance.gs OVERTIME_START_DATE jaisa)
  NAMAZ_COUNTS_AS_WORK: true,     // Attendance.gs CONFIG ke sath same rakhein (9h office = 8h kaam + 1h break)
  SHORT_REDUCES_OVERTIME: true,   // Attendance.gs CONFIG ke sath same rakhein
  LATE_RELIEF: 60,                // "Late" likha -> jitna late aaya utna maaf, max 1h (Attendance.gs LATE_RELIEF_MINUTES)
  LATE_RELIEF_PER_MONTH: 3,       // mahine mein 3 dafa (Attendance.gs LATE_RELIEF_PER_MONTH)
  DAY_START_HOUR: 5,
  TZ_OFFSET: 300,                 // Pakistan UTC+5 (Attendance.gs TZ_OFFSET_MINUTES) — browser ka timezone kuch bhi ho
  LIVE_MAX_MIN: 14 * 60
};

const otStartLabel = () => { const d = parseDate(ATT.OT_START); return d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : ATT.OT_START; };
const otNotice = () => `<div class="info-note"><b>Note:</b> Overtime and short time are counted from <b>${otStartLabel()}</b>. Hours worked before this date are shown, but not counted as overtime or short time.</div>`;

const fmtMin = m => {
  m = Math.round(Math.abs(num(m)));
  const h = Math.floor(m / 60), mm = m % 60;
  return h ? `${h}h${mm ? " " + String(mm).padStart(2, "0") + "m" : ""}` : `${mm}m`;
};
const signed = m => (Math.round(m) > 0 ? "+" : Math.round(m) < 0 ? "−" : "") + fmtMin(m);
const tone = m => (Math.round(m) > 0 ? "pos" : Math.round(m) < 0 ? "neg" : "");
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const isOffDate = d => ATT.OFF_DAYS.includes(d.getDay()) || !!ATT.HOLIDAYS[ymd(d)];
const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const weekStart = d => addDays(startOfDay(d), -((d.getDay() + 6) % 7));            // Monday
const workToday = () => {                                                      // 5 AM (Pakistan time) tak pichla din
  const p = new Date(Date.now() + (ATT.TZ_OFFSET - ATT.DAY_START_HOUR * 60) * 60000);
  return new Date(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
};
const dayName = (d, len) => d.toLocaleDateString("en-GB", { weekday: len || "short" });
const shortDate = d => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const longDate = d => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const monthLabel = d => d.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const monthShort = d => { const x = MONTHS[d.getMonth()]; return x[0].toUpperCase() + x.slice(1); };
const leavesTxt = n => `${n} extra leave${n === 1 ? "" : "s"}`;

/* "9:05 AM" -> minutes since midnight */
function clockMin(s){
  const m = String(s || "").match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if(!m) return null;
  let h = +m[1] % 12; if(/pm/i.test(m[3])) h += 12;
  return h * 60 + +m[2];
}

/* Ek mahine ka hisaab, din-ba-din — Attendance.gs runMonth() jaisa.
   (Server ka "Overtime Months" / "Earned Leaves" data mile to wohi use hota hai.) */
function runMonth(carryIn, days){
  const red = ATT.SHORT_REDUCES_OVERTIME;
  let bal = carryIn, ot = 0, short = 0;
  const events = [];
  days.forEach(x => {
    if(!x.final) return;
    ot += x.ot; short += x.short;
    bal += x.ot - (red ? x.short : 0);
    while(bal >= ATT.PER_LEAVE){ bal -= ATT.PER_LEAVE; events.push({ date: x.key, after: bal, type: "Earned" }); }
    while(bal <= -ATT.PER_LEAVE){ bal += ATT.PER_LEAVE; events.push({ date: x.key, after: bal, type: "Cut" }); }
  });
  const leaves = events.filter(e => e.type === "Earned").length;
  return { carryIn, ot, short, total: carryIn + ot - (red ? short : 0), leaves, cut: events.length - leaves, carryOut: bal, events };
}

const KIND = {
  done: "Completed", half: "Half day", offWorked: "Sunday · Worked", live: "In progress", incomplete: "No check-out",
  leave: "Leave", off: "Weekly off", absent: "No check-in", notyet: "Not checked in", upcoming: "", nodata: ""
};
/* Label when no hours are required that day: Holiday / Sunday / Leave (never "Sunday" on a weekday) */
const zeroLabel = d => d.trip ? "Trip" : d.holiday ? "Holiday" : d.off ? "Sunday" : d.kind === "leave" ? "Leave" : d.halfDay ? "Half day" : "Off";
const kindText = d => d.trip && d.kind === "off" ? "Trip" : d.trip && d.kind === "offWorked" ? "Trip · Worked" : d.holiday && d.kind === "off" ? "Holiday" : d.holiday && d.kind === "offWorked" ? "Holiday · Worked" : KIND[d.kind];
const LIVE_TEXT = { "Working now": "Working", "On break": "On break", "At namaz": "At namaz", "Half day": "Half day (checked out)" };

/* Ek din ka record banao (attendance, leave, off, absent…) */
function makeDay(d, r, leave, flags){
  const hol = ATT.HOLIDAYS[ymd(d)] || "", trip = hol ? "" : (flags.trip || "");   // company trip: sirf us employee ke liye off
  const off = isOffDate(d) || !!trip;
  const day = { d, key: ymd(d), off, holiday: hol || trip, trip, r, leave, isToday: !!flags.today, preStart: ymd(d) < ATT.OT_START,
    work: 0, brk: 0, namaz: 0, ot: 0, short: 0, required: 0, net: 0, final: false };
  if(r){
    Object.assign(day, { work: r.work, brk: r.brk, namaz: r.namaz, firstIn: r.firstIn, lastOut: r.lastOut, late: r.late || "",
      startGrace: num(r.startGrace), breakGrace: num(r.breakGrace), lateRelief: num(r.lateRelief), lateNo: num(r.lateNo), lateBy: num(r.lateBy) });
    day.required = off ? 0 : r.required != null ? r.required : ATT.TARGET;     // off din (Sunday / holiday): required hamesha 0
    if(r.final){
      day.final = true;
      if(!day.preStart){ day.ot = r.ot; day.short = r.short; day.net = r.ot - r.short; }   // start se pehle: 0
      day.halfDay = !!r.halfDay; day.relief = day.preStart ? 0 : num(r.relief);
      day.kind = off ? "offWorked" : day.halfDay ? "half" : "done";
      if(/final check out/i.test(r.status || "")) day.note = "Last check-out was for a break";
    } else if(flags.today){
      day.kind = "live"; day.halfDay = !!r.halfDay;
      day.liveStatus = LIVE_TEXT[r.status] || r.status || "In progress";
      day.workingNow = !!(r.openSince && r.status === "Working now");
      if(r.openSince && r.status === "Working now"){
        const extra = (Date.now() - r.openSince) / 60000;            // abhi chal raha session
        if(extra > 0 && extra < ATT.LIVE_MAX_MIN) day.work += extra;
      }
    } else day.kind = "incomplete";
  }
  else if(flags.nodata) day.kind = "nodata";
  else if(flags.future) day.kind = off ? "off" : "upcoming";
  else if(leave) day.kind = "leave";
  else if(off) day.kind = "off";
  else if(flags.today){ day.kind = "notyet"; day.required = ATT.TARGET; }
  else day.kind = "absent";
  if(day.kind === "live" || day.kind === "notyet"){
    const diff = day.work - day.required;
    // "Late" likha (mahine ke pehle 3): aaj 1h tak kam kaam bhi chalega — din khatam hone par short se katega
    const canRelief = !day.halfDay && (day.late === "Approved" || (day.late === "Informed" && day.lateNo && day.lateNo <= ATT.LATE_RELIEF_PER_MONTH));   // Approved = #absence late arrival (exam): hamesha
    day.liveRelief = canRelief ? Math.min(ATT.LATE_RELIEF, day.lateBy || 0) : 0;   // jitna late, utna (max 1h) — poora din fixed
    day.remaining = Math.max(-diff - day.liveRelief, 0); day.extraNow = Math.max(diff + day.liveRelief, 0);   // relief ghanton mein judta hai
  }
  return day;
}

/* Sirf poore (final) din gine jate hain — is liye Worked − Required = Overtime − Short hamesha */
function totals(days){
  const t = { required: 0, work: 0, brk: 0, namaz: 0, ot: 0, short: 0, worked: 0, absent: 0, leave: 0, offWorked: 0, incomplete: 0, pre: 0, half: 0, relief: 0, lateRel: 0, lateDays: 0 };
  days.forEach(x => {
    if(x.final){
      t.required += x.required; t.work += x.work; t.brk += x.brk; t.namaz += x.namaz;
      t.ot += x.ot; t.short += x.short; t.worked++;
      if(x.preStart) t.pre++;
      if(x.halfDay){ t.half++; t.relief += x.relief || 0; }
      if(x.lateRelief >= 1){ t.lateRel += x.lateRelief; t.lateDays++; }
    }
    if(x.kind === "absent") t.absent++;
    if(x.kind === "leave") t.leave++;
    if(x.kind === "offWorked") t.offWorked++;
    if(x.kind === "incomplete") t.incomplete++;
  });
  t.net = t.ot - t.short;
  return t;
}

/* Data refresh hone par employee/admin ka chuna hua din / mahina na badle */
const keep = { day: "", month: "" };
const _models = new WeakMap();
function attModel(emp){
  if(_models.has(emp)) return _models.get(emp);
  const recs = new Map();
  (emp.attendance || []).forEach(r => {
    const d = parseDate(r.date); if(!d) return;
    recs.set(ymd(d), { ...r, work: num(r.work), brk: num(r.brk), namaz: num(r.namaz), ot: num(r.ot), short: num(r.short),
      required: r.required == null || r.required === "" ? null : num(r.required), openSince: num(r.openSince) });
  });
  const trips = emp.trips || {};
  const leaveMap = new Map();
  getUsed(emp).forEach(l => { const d = parseDate(l.date); if(d) leaveMap.set(ymd(d), l); });

  const today = workToday(), tk = ymd(today);
  const keys = [...recs.keys()].sort();
  const first = keys.length ? parseDate(keys[0]) : null;
  const days = [], byKey = new Map();
  if(first){
    for(let d = new Date(first); d <= today; d = addDays(d, 1)){
      const k = ymd(d);
      const day = makeDay(d, recs.get(k), leaveMap.get(k), { today: k === tk, trip: trips[k] });
      days.push(day); byKey.set(k, day);
    }
  }

  // Mahine ka statement (bank statement jaisa): carry in -> leaves -> carry forward
  const months = [];
  let earned = [];
  const monthOf = key => { const [y, mo] = key.split("-").map(Number); return new Date(y, mo - 1, 1); };
  const srv = emp.overtime && Array.isArray(emp.overtime.months) ? emp.overtime : null;   // Google Sheet (permanent)
  const firstMonth = [first, ...(srv ? srv.months.map(x => monthOf(x.month)) : [])].filter(Boolean).sort((a, b) => a - b)[0];
  if(firstMonth){
    let carry = 0;
    for(let ms = new Date(firstMonth.getFullYear(), firstMonth.getMonth(), 1); ms <= today; ms = new Date(ms.getFullYear(), ms.getMonth() + 1, 1)){
      const me = new Date(ms.getFullYear(), ms.getMonth() + 1, 0), key = ymd(ms).slice(0, 7);
      const inside = days.filter(x => x.d >= ms && x.d <= me);
      const sv = srv && srv.months.find(x => x.month === key);
      const r = sv ? { carryIn: sv.carryIn, ot: sv.ot, short: sv.short, total: sv.total, leaves: sv.leaves, cut: num(sv.cut), carryOut: sv.carryOut, events: [] }
                   : runMonth(carry, inside);
      if(!sv && !inside.length && !carry) continue;
      const current = today <= me;
      months.push({ key, start: ms, end: me, days: inside, t: totals(inside), current,
        status: sv ? sv.status : (current ? "Running" : "Final"), ...r });
      if(!srv) r.events.forEach(e => earned.push({ date: e.date, month: key, used: ATT.PER_LEAVE, after: e.after, final: !current, type: e.type }));
      carry = r.carryOut;
    }
  }
  if(srv) earned = (srv.earned || []).map(e => ({ date: e.date, month: e.month, used: num(e.used) || ATT.PER_LEAVE, after: num(e.after), final: e.status === "Final",
    type: e.type === "Cut" || num(e.leaves) < 0 ? "Cut" : "Earned" }));
  earned.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // earned = poori leave history (+1 mili / −1 kati); rewards = sirf +1 wali
  const rewards = earned.filter(e => e.type !== "Cut").map(e => ({ date: e.date, reason: `From overtime (8h) — ${monthLabel(monthOf(e.month))}`, days: 1 }));
  const cuts = earned.filter(e => e.type === "Cut");

  // Overtime history: sirf aakhri 2 haftay (server "Overtime History" tab, warna yahin se)
  const histFrom = addDays(weekStart(today), -7 * (OT_HISTORY_WEEKS - 1));
  const otHistory = srv && Array.isArray(srv.history)
    ? srv.history.map(h => ({ d: parseDate(h.date), work: num(h.work), required: num(h.required), ot: num(h.ot), short: num(h.short), adj: !!h.adj, note: h.note || "" })).filter(h => h.d)
    : days.filter(x => x.final && !x.preStart && x.d >= histFrom).map(x => ({ d: x.d, work: x.work, required: x.required, ot: x.ot, short: x.short }));

  const m = { emp, trips, days, byKey, recs, leaveMap, months, earned, rewards, cuts, otHistory, first, today,
    balance: months.length ? months[months.length - 1].carryOut : 0,
    todayDay: byKey.get(tk) || makeDay(today, null, leaveMap.get(tk), { today: true, trip: trips[tk] }) };
  _models.set(emp, m);
  return m;
}

/* Kisi bhi date ka din */
function dayAt(m, d){
  const k = ymd(d);
  if(m.byKey.has(k)) return m.byKey.get(k);
  if(d > m.today) return makeDay(d, null, m.leaveMap.get(k), { future: true, trip: (m.trips || {})[k] });
  if(k === ymd(m.today)) return m.todayDay;
  return makeDay(d, null, m.leaveMap.get(k), { nodata: true, trip: (m.trips || {})[k] });
}

/* ---------- shared UI ---------- */
function sumPanel(t, admin){
  const extra = [
    t.pre ? `${t.pre} before ${otStartLabel()} (overtime not counted)` : "",
    t.half ? `<span class="pos">Half day relief: ${t.half} day${t.half > 1 ? "s" : ""}</span>` : "",
    t.lateRel ? `<span class="pos">Late relief: +${fmtMin(t.lateRel)} (${t.lateDays} day${t.lateDays > 1 ? "s" : ""})</span>` : "",
    t.leave ? `${t.leave} leave` : "",
    t.incomplete ? `<span class="neg">${t.incomplete} day${t.incomplete > 1 ? "s" : ""} not counted (no check-out)</span>` : ""
  ].filter(Boolean).join(" · ");
  return `
    <div class="sum4">
      <div><small>${admin ? "Required (counted days)" : "Required"}</small><b>${fmtMin(t.required)}</b></div>
      <div><small>Worked</small><b>${fmtMin(t.work)}</b></div>
      <div><small>Overtime</small><b class="pos">${t.ot ? "+" + fmtMin(t.ot) : "0m"}</b></div>
      <div><small>Short</small><b class="${t.short ? "neg" : ""}">${t.short ? "−" + fmtMin(t.short) : "0m"}</b></div>
    </div>
    ${breakNamaz(t.brk, t.namaz, t.worked, false)}
    <div class="sum-sub">${t.worked} day${t.worked === 1 ? "" : "s"} counted${extra ? " · " + extra : ""}</div>`;
}

/* Break aur Namaz — alag saaf boxes */
function breakNamaz(brk, namaz, days, single, grace, offDay){
  const avg = v => !single && days ? `<small class="bn-sub">avg ${fmtMin(v / days)} / day</small>` : "";
  const over = !single ? ""
    : offDay ? `<small class="bn-sub">Off day — break rule does not apply</small>`
    // grace sirf tab jab server ne di ho (wapsi 1h 10m ke andar, clock minute se) — warna poora break kat-ta hai
    : brk > ATT.ALLOWED_BREAK && grace >= 1 ? `<small class="bn-sub">counted as ${fmtMin(ATT.ALLOWED_BREAK)} (${ATT.GRACE}m grace — back within ${fmtMin(ATT.ALLOWED_BREAK + ATT.GRACE)} by the Slack clock)</small>`
    : brk > ATT.ALLOWED_BREAK ? `<small class="bn-sub neg">${fmtMin(brk - ATT.ALLOWED_BREAK)} over ${fmtMin(ATT.ALLOWED_BREAK)} allowed — no grace (not back within ${fmtMin(ATT.ALLOWED_BREAK + ATT.GRACE)} by the Slack clock)</small>`
    : `<small class="bn-sub">${fmtMin(ATT.ALLOWED_BREAK)} allowed</small>`;
  return `
    <div class="bn2">
      <div><span class="bn-dot brk"></span><small>${single ? "Break" : "Total break"}</small><b>${fmtMin(brk)}</b>${over || avg(brk)}</div>
      <div><span class="bn-dot nmz"></span><small>${single ? "Namaz" : "Total namaz"}</small><b>${fmtMin(namaz)}</b>${avg(namaz)}</div>
    </div>`;
}

/* Bank-statement style: kahan se aaya, kahan gaya */
function statement(mo, next){
  const prevName = monthShort(new Date(mo.start.getFullYear(), mo.start.getMonth() - 1, 1));
  return `
    <div class="bal">
      <div><span>Carried in from ${prevName}</span><b class="${tone(mo.carryIn)}">${signed(mo.carryIn)}</b></div>
      <div><span>Overtime earned</span><b class="pos">+${fmtMin(mo.ot)}</b></div>
      ${ATT.SHORT_REDUCES_OVERTIME ? `<div><span>Short time</span><b class="${mo.short ? "neg" : ""}">${mo.short ? "−" + fmtMin(mo.short) : "0m"}</b></div>` : ""}
      <div class="hl"><span>Total overtime</span><b class="${tone(mo.total)}">${signed(mo.total)}</b></div>
      <div><span>Extra leaves (each 8h overtime = +1)</span><b class="${mo.leaves ? "pos" : ""}">${mo.leaves ? `+${mo.leaves} · −${mo.leaves * 8}h` : "0"}</b></div>
      ${mo.cut ? `<div><span>Paid leaves cut (each 8h short = −1)</span><b class="neg">−${mo.cut} · +${mo.cut * 8}h</b></div>` : ""}
      <div class="hl"><span>Carried forward to ${next}</span><b class="${tone(mo.carryOut)}">${signed(mo.carryOut)}</b></div>
    </div>`;
}

function nextLeavePanel(m){
  const pool = m.balance, neg = pool < 0;
  const pct = Math.min(1, Math.abs(pool) / ATT.PER_LEAVE);
  return `
    <div class="apanel">
      <div class="ph"><span>${neg ? "Short time towards losing a paid leave" : "Overtime towards next extra leave"}</span>
        <b class="${tone(pool)}">${neg ? "−" + fmtMin(pool) : fmtMin(pool)} / 8h</b></div>
      <div class="pbar${neg ? " red" : ""}"><i style="width:0" data-w="${Math.round(pct * 100)}%"></i></div>
      <div class="pnote">${neg
        ? `<b class="neg">${fmtMin(ATT.PER_LEAVE + pool)}</b> more short time and <b>1 paid leave</b> will be cut. Overtime fills this back first — save your paid leave.`
        : `<b>${fmtMin(ATT.PER_LEAVE - pool)}</b> more overtime for your next extra leave.`}</div>
    </div>`;
}

function rightPart(day){
  if(day.kind === "live") return day.remaining
    ? `<span class="anet">${fmtMin(day.remaining)} left</span>`
    : `<span class="anet pos">+${fmtMin(day.extraNow)}</span>`;
  if(day.final && day.preStart) return `<span class="anet muted">Not counted</span>`;
  if(day.final && day.halfDay && day.relief) return `<span class="anet pos">Relief</span>`;
  if(day.final) return `<span class="anet ${tone(day.net)}">${day.net ? signed(day.net) : "On target"}</span>`;
  return "";
}

function dayRow(day, opts = {}){
  const d = day.d;
  const status = day.kind === "live" ? day.liveStatus : kindText(day);
  let main, sub = "";
  if(day.r){
    main = `${fmtMin(day.work)}<span class="of"> / ${day.required ? fmtMin(day.required) : zeroLabel(day)}</span>`;
    const time = day.firstIn ? `${esc(day.firstIn)} – ${esc(day.lastOut || "…")}` : "";
    sub = [time, day.brk ? `Break ${fmtMin(day.brk)}` : "", day.namaz ? `Namaz ${fmtMin(day.namaz)}` : ""].filter(Boolean).join(" · ");
    if(day.kind === "incomplete") sub += ` · <span class="neg">Not counted</span>`;
    if(day.halfDay) sub += ` · <span class="pos">Half day — worked ${fmtMin(day.work)}</span>`;
    if(day.late === "Y") sub += ` · <span class="neg">Late</span>`;
    if(day.late === "Approved") sub += ` · <span class="muted">Late (approved in #absence)</span>`;
    if(day.late === "Informed") sub += ` · <span class="muted">Late (informed${day.lateNo ? (day.lateNo <= ATT.LATE_RELIEF_PER_MONTH ? ` ${day.lateNo}/${ATT.LATE_RELIEF_PER_MONTH}` : ` · ${ordinal(day.lateNo)}, no relief`) : ""})</span>`;
    const lr = day.final ? day.lateRelief : day.liveRelief;
    if(lr >= 1) sub += ` · <span class="pos">Late relief +${fmtMin(lr)}</span>`;
  } else if(day.kind === "leave"){
    main = `<span class="muted-main">Leave</span>`;
    sub = esc(day.leave.reason || "");
  } else if(day.kind === "upcoming" || day.kind === "nodata"){
    main = `<span class="muted-main">—</span>`;
  } else {
    main = `<span class="muted-main${day.kind === "absent" ? " neg" : ""}">${kindText(day)}</span>`;
  }
  return `
    <div class="arow k-${day.kind}${day.isToday ? " is-today" : ""}${opts.click ? " click" : ""}" data-day="${day.key}">
      <div class="adate">${opts.month ? `<small class="mo">${MONTHS[d.getMonth()]}</small>` : ""}<b>${d.getDate()}</b><small>${dayName(d)}</small></div>
      <div class="abody"><div class="amain">${main}</div>${sub ? `<div class="asub">${sub}</div>` : ""}</div>
      <div class="aright">${rightPart(day)}${status && !["absent", "off", "leave", "notyet"].includes(day.kind) ? `<small class="ast">${status}</small>` : ""}</div>
    </div>`;
}

function progressRing(pct, color, centerTop, centerSub, live){
  const R = 52, C = 2 * Math.PI * R, p = Math.max(0, Math.min(1, pct));
  return `
    <div class="ring sm${live ? " live" : ""}">
      <svg viewBox="0 0 120 120">
        ${live ? `<g class="orbit"><circle cx="60" cy="60" r="58.5" fill="none" stroke-width="1.2" stroke-dasharray="1.5 6"/></g>
        <g class="sweep"><circle cx="60" cy="60" r="${R}" fill="none" stroke-width="11" stroke-linecap="round" pathLength="100" stroke-dasharray="7 93"/></g>` : ""}
        <circle class="track" cx="60" cy="60" r="${R}" fill="none" stroke-width="11"/>
        <circle class="prog" cx="60" cy="60" r="${R}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round"
          stroke-dasharray="${C}" stroke-dashoffset="${C}" data-target="${C * (1 - p)}"/>
      </svg>
      <div class="center"><div><b>${centerTop}</b><small>${centerSub}</small></div></div>
    </div>`;
}

/* Break ki line: 1h allowed + (agar grace se zyada) extra break alag saaf line mein */
function breakRows(t, rows, label){
  if(!t.brk) return;
  const extra = t.required > 0 && !(t.breakGrace >= 1) && t.brk >= ATT.ALLOWED_BREAK + 1 ? t.brk - ATT.ALLOWED_BREAK : 0;   // off din: break ka rule nahi
  if(extra >= 1){
    rows.push(`<div><span>${label} allowed (${fmtMin(ATT.ALLOWED_BREAK)}) — not counted</span><b>−${fmtMin(ATT.ALLOWED_BREAK)}</b></div>`);
    rows.push(`<div><span>Extra break (not back within ${fmtMin(ATT.ALLOWED_BREAK + ATT.GRACE)}) — also not counted</span><b class="neg">−${fmtMin(extra)}</b></div>`);
  } else rows.push(`<div><span>${label} (not counted)</span><b>−${fmtMin(t.brk)}</b></div>`);
}

/* Ek din ka hisaab, line by line */
function dayCalc(t){
  if(!t.r){
    const msg = t.kind === "leave" ? "On leave — no hours required."
      : t.kind === "off" ? (t.trip ? `Company trip (${t.trip}) — an off day, no leave is cut.` : t.holiday ? `Public holiday (${t.holiday}). If you work today, all hours count as overtime.` : "Sunday is the weekly off. If you work on Sunday, all hours count as overtime.")
      : t.kind === "notyet" ? "No check-in on Slack yet today."
      : t.kind === "upcoming" ? "This day has not come yet."
      : "No check-in found on Slack for this day.";
    return `<p class="pnote">${msg}</p>`;
  }
  const rows = [];
  const a = clockMin(t.firstIn), b = clockMin(t.lastOut);
  if(t.kind !== "live" && a != null && b != null){
    const span = b >= a ? b - a : b + 1440 - a;
    rows.push(`<div><span>From first check-in to last check-out<br><small>${esc(t.firstIn)} → ${esc(t.lastOut)}</small></span><b>${fmtMin(span)}</b></div>`);
    breakRows(t, rows, "Break");
    if(t.namaz && !ATT.NAMAZ_COUNTS_AS_WORK) rows.push(`<div><span>Namaz (not counted)</span><b>−${fmtMin(t.namaz)}</b></div>`);
    const grace = Math.round(t.startGrace || 0) + Math.round(t.breakGrace || 0);
    const away = span + grace - Math.round(t.work) - Math.round(t.brk) - (ATT.NAMAZ_COUNTS_AS_WORK ? 0 : Math.round(t.namaz));
    if(away >= 3) rows.push(`<div><span>Other time checked out</span><b>−${fmtMin(away)}</b></div>`);
    else if(away) rows.push(`<div><span>Seconds rounding<br><small>older days were counted to the second</small></span><b>${away > 0 ? "−" : "+"}${fmtMin(Math.abs(away))}</b></div>`);   // purane (locked) din seconds se gine gaye the
  } else if(t.kind === "live"){
    rows.push(`<div><span>Checked in at</span><b>${esc(t.firstIn || "—")}</b></div>`);
    breakRows(t, rows, "Break so far");
    if(t.namaz && !ATT.NAMAZ_COUNTS_AS_WORK) rows.push(`<div><span>Namaz so far (not counted)</span><b>−${fmtMin(t.namaz)}</b></div>`);
  }
  if(t.startGrace >= 1){
    const fm = clockMin(t.firstIn), st = fm == null ? null : fm - Math.round(t.startGrace);
    const startTxt = st == null ? "" : `${(Math.floor(st / 60) % 12) || 12}:${String(st % 60).padStart(2, "0")} ${st < 720 ? "AM" : "PM"}`;
    rows.push(`<div><span>Grace: arrived ${esc(t.firstIn)}, counted from ${startTxt}</span><b class="pos">+${fmtMin(t.startGrace)}</b></div>`);
  }
  if(t.breakGrace >= 1) rows.push(`<div><span>Break grace: ${fmtMin(t.brk)} break counted as ${fmtMin(ATT.ALLOWED_BREAK)}</span><b class="pos">+${fmtMin(t.breakGrace)}</b></div>`);
  rows.push(`<div class="hl"><span>Worked${t.kind === "live" ? " so far" : ""}${t.namaz && ATT.NAMAZ_COUNTS_AS_WORK ? `<br><small>includes namaz ${fmtMin(t.namaz)}</small>` : ""}</span><b>${fmtMin(t.work)}</b></div>`);
  rows.push(`<div><span>Required${t.off ? (t.trip ? " (company trip — " + esc(t.trip) + ")" : t.holiday ? " (holiday — " + esc(t.holiday) + ")" : " (Sunday — weekly off)") : ""}</span><b>−${fmtMin(t.required)}</b></div>`);
  if(t.lateRelief >= 1) rows.push(`<div><span>Late relief — ${t.late === "Approved" ? "approved late arrival (#absence, not counted in the 3)" : `posted "Late" (${t.lateNo} of ${ATT.LATE_RELIEF_PER_MONTH} this month)`}<br><small>Arrived ${fmtMin(t.lateBy)} late · added to hours (max ${fmtMin(ATT.LATE_RELIEF)})</small></span><b class="pos">+${fmtMin(t.lateRelief)}</b></div>`);
  else if(t.lateNo > ATT.LATE_RELIEF_PER_MONTH && t.final) rows.push(`<div><span>Posted "Late" — ${ordinal(t.lateNo)} time this month<br><small>Only ${ATT.LATE_RELIEF_PER_MONTH} late reliefs per month</small></span><b class="muted">No relief</b></div>`);
  let end, note = "";
  if(t.final && t.preStart){
    end = `<div class="hl"><span>Overtime / short time</span><b class="muted">Not counted</b></div>`;
    note = `Overtime and short time are counted from ${otStartLabel()}.`;
  } else if(t.final && t.halfDay && t.relief){
    rows.push(`<div><span>Half day relief (short time not counted)</span><b class="pos">+${fmtMin(t.relief)}</b></div>`);
    end = `<div class="hl"><span>Result</span><b>On target (half day)</b></div>`;
    note = `Checked out as half day after ${fmtMin(t.work)} of work. The missing ${fmtMin(t.relief)} is not counted as short time.`;
  } else if(t.final){
    end = `<div class="hl"><span>${t.net > 0 ? "Overtime" : t.net < 0 ? "Short time" : "Result"}</span><b class="${tone(t.net)}">${t.net ? signed(t.net) : "On target"}</b></div>`;
    if(t.note) note = `${t.note} — the day was closed at that check-out.`;
  } else if(t.kind === "live" && t.halfDay){
    end = `<div class="hl"><span>Half day</span><b>Checked out</b></div>`;
    note = "Checked out as half day. Short time will not be counted for today.";
  } else if(t.kind === "live"){
    if(t.liveRelief >= 1) rows.push(`<div><span>Late relief — ${t.late === "Approved" ? "approved late arrival (#absence, not counted in the 3)" : `posted "Late" (${t.lateNo} of ${ATT.LATE_RELIEF_PER_MONTH} this month)`}<br><small>Arrived ${fmtMin(t.lateBy)} late · added to hours (max ${fmtMin(ATT.LATE_RELIEF)})</small></span><b class="pos">+${fmtMin(t.liveRelief)}</b></div>`);
    // Late aaye: agar normal waqt par (start + 8h) check out karein to din ka nateeja kya hoga — seedha dikhao
    if(t.lateBy >= 1 && t.firstIn && t.required > 0){
      const mt = String(t.firstIn).match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
      if(mt){
        const fi = new Date(); fi.setHours((+mt[1] % 12) + (/pm/i.test(mt[3]) ? 12 : 0), +mt[2], 0, 0);
        const endMs = fi.getTime() + (t.required - t.lateBy) * 60000, nowMs = Date.now();
        if(endMs > nowMs){
          const proj = Math.round(t.work + (t.workingNow ? (endMs - nowMs) / 60000 : 0) + (t.liveRelief || 0) - t.required);
          const endTxt = new Date(endMs).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
          rows.push(`<div><span>If you check out at ${endTxt}<br><small>your normal end time (start + ${fmtMin(t.required)})</small></span><b class="${tone(proj)}">${proj < 0 ? "Short " + fmtMin(-proj) : proj > 0 ? "+" + fmtMin(proj) : "On target"}</b></div>`);
        }
      }
    }
    end = `<div class="hl"><span>${t.remaining ? "Still needed today" : t.extraNow >= 1 ? `Extra so far${t.liveRelief >= 1 ? " (incl. late relief)" : ""}` : t.liveRelief >= 1 ? "Done for today (with late relief)" : "Extra so far"}</span><b class="${t.remaining ? "" : "pos"}">${t.remaining ? fmtMin(t.remaining) : t.extraNow >= 1 || !(t.liveRelief >= 1) ? "+" + fmtMin(t.extraNow) : "✓"}</b></div>`;
    note = "Today is still running. Overtime is added after the day ends.";
  } else {
    end = `<div class="hl"><span>Counted</span><b class="neg">Not counted</b></div>`;
    note = "There is no check-out on Slack for this day, so it is not counted. Ask the admin to fix it.";
  }
  rows.push(end);
  return `<div class="bal calc">${rows.join("")}</div>${note ? `<p class="pnote">${note}</p>` : ""}`;
}

/* ---------- WORKING HOURS · DAILY ---------- */
function mountDaily(m, el){
  let cur = m.today;
  if(keep.day){ const k = parseDate(keep.day); if(k) cur = k > m.today ? m.today : k; }
  const render = () => {
    keep.day = ymd(cur) === ymd(m.today) ? "" : ymd(cur);
    const t = dayAt(m, cur);
    const isToday = ymd(cur) === ymd(m.today);
    const statusText = t.kind === "live" ? t.liveStatus : t.kind === "notyet" ? "Not checked in yet" : (kindText(t) || "No record");
    const req = t.required || 0, rel = t.kind === "live" ? (t.liveRelief || 0) : t.final ? (t.lateRelief || 0) : 0;
    const shown = t.work + rel;                                   // relief ghanton mein jud jata hai
    const live = t.kind === "live" && !t.halfDay && (req > 0 || t.off);      // aaj: abhi tak ka overtime / short (din khatam hone par pakka)
    const liveNet = live ? Math.round(shown - req) : 0;
    const pct = req ? shown / req : (t.work ? 1 : 0);
    const ring = t.off && !t.r
      ? progressRing(0, "var(--green)", "Off", t.trip ? "Trip" : t.holiday ? "Holiday" : "Sunday")
      : progressRing(pct, pct >= 1 ? "var(--green)" : "var(--blue)", fmtMin(shown), req ? `of ${fmtMin(req)}` : zeroLabel(t), t.kind === "live" && t.workingNow);
    el.innerHTML = `
      <div class="navrow">
        <button type="button" class="nb" data-d="-1" aria-label="Previous day">‹</button>
        <label class="daypick"><b>${isToday ? "Today" : esc(dayName(cur, "long"))}</b><small>${esc(cur.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }))}</small>
          <input type="date" id="dPick" value="${ymd(cur)}" max="${ymd(m.today)}" aria-label="Pick a date"></label>
        <button type="button" class="nb" data-d="1" aria-label="Next day" ${isToday ? "disabled" : ""}>›</button>
      </div>
      <div class="apanel today">
        <div class="t-status k-${t.kind}"><i></i>${esc(statusText)}</div>
        <div class="today-main" style="margin-top:12px">${ring}
          <div class="facts">
            <div><small>Check in</small><b>${esc(t.firstIn || "—")}</b></div>
            <div><small>Last check-out</small><b>${esc(t.lastOut || "—")}</b></div>
            <div><small>Required</small><b>${t.r || t.kind === "notyet" ? (req ? fmtMin(req) : "0h (" + zeroLabel(t) + ")") : "—"}${rel >= 1 ? ` <span class="pos rel">+${fmtMin(rel)} late relief</span>` : ""}</b></div>
            <div><small>${t.final ? (t.net < 0 ? "Short" : "Overtime") : live ? (liveNet < 0 ? "Still to work today" : "Overtime so far") : "Overtime"}</small><b class="${t.preStart ? "muted" : live && !t.final && liveNet < 0 ? "" : tone(t.final ? t.net : live ? liveNet : 0)}">${t.final ? (t.preStart ? "Not counted" : t.net ? signed(t.net) : "0m") : live ? (liveNet < 0 ? fmtMin(-liveNet) : liveNet ? signed(liveNet) : "0m") : "—"}</b></div>
          </div>
        </div>
        ${t.r ? breakNamaz(t.brk, t.namaz, 1, true, t.breakGrace, t.final && !(t.required > 0)) : ""}
      </div>
      ${adminEditId && adminSess && document.querySelector(".card.admin") && t.kind !== "upcoming" ? edButton(ymd(cur)) : ""}
      <div class="sub-h">How this day was calculated</div>
      ${dayCalc(t)}`;
    wireEdButton(el);
    el.querySelectorAll(".nb").forEach(bt => bt.onclick = () => { cur = addDays(cur, +bt.dataset.d); if(cur > m.today) cur = m.today; render(); animateNumbers(el); });
    $("dPick").onchange = e => { const d = parseDate(e.target.value); if(d){ cur = d > m.today ? m.today : d; render(); animateNumbers(el); } };
  };
  el.goTo = d => { cur = d; render(); animateNumbers(el); };
  render();
}

/* ---------- WORKING HOURS · WEEKLY ---------- */
function mountWeekly(m, el, openDay){
  let off = 0;
  const render = () => {
    const ws = addDays(weekStart(m.today), off * 7), we = addDays(ws, 6);
    const days = []; for(let i = 0; i < 7; i++) days.push(dayAt(m, addDays(ws, i)));
    const t = totals(days);
    el.innerHTML = `
      <div class="navrow">
        <button type="button" class="nb" data-d="-1" aria-label="Previous week">‹</button>
        <div><b>${off === 0 ? "This week" : off === -1 ? "Last week" : `${shortDate(ws)} – ${shortDate(we)}`}</b><small>Mon ${shortDate(ws)} – Sun ${shortDate(we)} ${we.getFullYear()}</small></div>
        <button type="button" class="nb" data-d="1" aria-label="Next week" ${off >= 0 ? "disabled" : ""}>›</button>
      </div>
      <div class="apanel">${sumPanel(t)}
        <div class="bal">
          ${t.pre ? `<div><span>${t.pre} day${t.pre > 1 ? "s" : ""} before ${otStartLabel()} — not counted</span><b class="muted">—</b></div>`
                  : `<div><span>Worked − Required</span><b>${fmtMin(t.work)} − ${fmtMin(t.required)}</b></div>`}
          ${t.relief ? `<div><span>Half day relief (${t.half} day${t.half > 1 ? "s" : ""})</span><b class="pos">+${fmtMin(t.relief)}</b></div>` : ""}
          ${t.lateRel ? `<div><span>Late relief (${t.lateDays} day${t.lateDays > 1 ? "s" : ""})</span><b class="pos">+${fmtMin(t.lateRel)}</b></div>` : ""}
          <div class="hl"><span>Overtime this week${ATT.SHORT_REDUCES_OVERTIME ? " (after short time)" : ""}</span><b class="${tone(ATT.SHORT_REDUCES_OVERTIME ? t.net : t.ot)}">${signed(ATT.SHORT_REDUCES_OVERTIME ? t.net : t.ot)}</b></div>
        </div>
      </div>
      <div class="alist">${days.map(x => dayRow(x, { click: x.kind !== "upcoming" })).join("")}</div>
      <p class="att-note">Tap a day to see how it was calculated.</p>`;
    el.querySelectorAll(".nb").forEach(bt => bt.onclick = () => { off += +bt.dataset.d; render(); animateNumbers(el); });
    el.querySelectorAll(".arow.click").forEach(r => r.onclick = () => openDay(parseDate(r.dataset.day)));
  };
  render();
}

/* ---------- WORKING HOURS · MONTHLY (statement) ---------- */
function mountMonthly(m, el, openDay){
  if(!m.months.length){
    el.innerHTML = `<div class="alist"><p class="empty-note">Working hours will appear here once Slack check-ins are synced.</p></div>`;
    return;
  }
  let idx = m.months.length - 1;
  if(keep.month){ const f = m.months.findIndex(x => x.key === keep.month); if(f >= 0) idx = f; }
  const render = () => {
    const mo = m.months[idx];
    keep.month = idx === m.months.length - 1 ? "" : mo.key;
    const nextName = monthShort(new Date(mo.start.getFullYear(), mo.start.getMonth() + 1, 1));
    const shown = mo.days.filter(x => x.kind !== "nodata" && x.kind !== "upcoming").slice().reverse();
    el.innerHTML = `
      <div class="navrow">
        <button type="button" class="nb" data-d="-1" aria-label="Previous month" ${idx <= 0 ? "disabled" : ""}>‹</button>
        <label class="msel">
          <select id="mPick" aria-label="Choose month">${m.months.map((x, i) => `<option value="${i}" ${i === idx ? "selected" : ""}>${monthLabel(x.start)}</option>`).slice().reverse().join("")}</select>
          <small>${mo.status === "Final" ? "Final · saved" : mo.current ? "This month — so far" : "Closing — final in a few days"}</small>
        </label>
        <button type="button" class="nb" data-d="1" aria-label="Next month" ${idx >= m.months.length - 1 ? "disabled" : ""}>›</button>
      </div>
      <div class="apanel">
        ${sumPanel(mo.t)}
        ${ymd(mo.end) < ATT.OT_START
          ? `<p class="pnote">Overtime and short time are counted from <b>${otStartLabel()}</b>. This month is shown for your record only.</p>`
          : statement(mo, nextName)}
        ${mo.status !== "Final" ? `<p class="pnote">This month is not final yet. It is saved for good a few days after the month ends.</p>` : ""}
      </div>
      <div class="sub-h">Days in ${monthLabel(mo.start)}</div>
      <div class="alist">${shown.map(x => dayRow(x, { click: true })).join("") || `<p class="empty-note">No working days recorded.</p>`}</div>
      <div class="sub-h">All months</div>
      <div class="alist">${m.months.map((x, i) => ({ x, i })).reverse().map(({ x, i }) => `
        <div class="arow click mrow${i === idx ? " is-today" : ""}" data-i="${i}">
          <div class="adate"><small class="mo">${x.start.getFullYear()}</small><b>${monthShort(x.start)}</b><small>${x.current ? "so far" : ""}</small></div>
          <div class="abody"><div class="amain">${fmtMin(x.t.work)}<span class="of"> / ${fmtMin(x.t.required)}</span></div>
            <div class="asub">${ymd(x.end) < ATT.OT_START ? "Before overtime tracking" : `Overtime +${fmtMin(x.ot)}${x.short && ATT.SHORT_REDUCES_OVERTIME ? ` · Short −${fmtMin(x.short)}` : ""} · Carried ${signed(x.carryOut)}`}</div></div>
          <div class="aright">${ymd(x.end) < ATT.OT_START ? `<span class="ast">Not counted</span>` : x.leaves ? `<span class="badge">+${x.leaves} leave${x.leaves > 1 ? "s" : ""}</span>` : `<span class="ast">No leave</span>`}</div>
        </div>`).join("")}</div>`;
    el.querySelectorAll(".nb").forEach(bt => bt.onclick = () => { idx += +bt.dataset.d; render(); });
    $("mPick").onchange = e => { idx = +e.target.value; render(); };
    el.querySelectorAll(".arow.mrow").forEach(r => r.onclick = () => { idx = +r.dataset.i; render(); el.scrollIntoView({ behavior: "smooth", block: "start" }); });
    el.querySelectorAll(".arow.click:not(.mrow)").forEach(r => r.onclick = () => openDay(parseDate(r.dataset.day)));
  };
  render();
}

/* ---------- WORKING HOURS · OVERTIME (2-week history + earned leaves) ---------- */
function otRow(h){
  const net = h.ot - (ATT.SHORT_REDUCES_OVERTIME ? h.short : 0);
  if(h.adj) return `
    <div class="arow">
      <div class="adate"><b>${h.d.getDate()}</b><small>${dayName(h.d)}</small></div>
      <div class="abody"><div class="amain">Adjustment</div>
        <div class="asub">${esc(h.note || "Added by admin")}</div></div>
      <div class="aright"><span class="anet ${tone(net)}">${net ? signed(net) : "0m"}</span><small class="ast">Adjustment</small></div>
    </div>`;
  return `
    <div class="arow click" data-day="${ymd(h.d)}">
      <div class="adate"><b>${h.d.getDate()}</b><small>${dayName(h.d)}</small></div>
      <div class="abody"><div class="amain">${fmtMin(h.work)}<span class="of"> / ${h.required ? fmtMin(h.required) : zeroLabel(h)}</span></div>
        <div class="asub">Worked / required</div></div>
      <div class="aright"><span class="anet ${tone(net)}">${net ? signed(net) : "0m"}</span><small class="ast">${h.short && !h.ot ? "Short" : "Overtime"}</small></div>
    </div>`;
}
function earnedRow(e){
  const cut = e.type === "Cut";
  return `
    <div class="list-item">
      ${calBadge(e.date, !cut)}
      <div class="li-body">
        <div class="li-title">${cut ? "−1 paid leave cut" : "+1 extra leave"}</div>
        <div class="li-sub">${fmtMin(e.used)} ${cut ? "short time" : "overtime"} · ${esc(monthLabel(parseDate(e.month + "-01")))}${e.final ? "" : ` · <span class="${cut ? "neg" : "pos"}">this month</span>`}</div>
      </div>
      <span class="badge${cut ? " red" : ""}">${cut ? "−1" : "+1"}</span>
    </div>`;
}
/* ---------- OVERTIME STATEMENT (bank statement jaisa) ----------
   Har mahina: opening balance (server) -> har din +/− -> 8h par leave -> closing.
   Server (Attendance.gs runMonth) jaisa hi hisaab; aakhir mein server ke closing se milaya jata hai. */
function otStatement(m, emp){
  const srv = emp && emp.overtime && Array.isArray(emp.overtime.months) ? emp.overtime : null;
  if(!srv || !srv.months.length) return [];
  const PER = ATT.PER_LEAVE, start = ATT.OT_START, today = ymd(m.today);
  const smap = new Map(srv.months.map(x => [x.month, x]));
  const adj = (srv.adj || []);
  const first = srv.months.map(x => x.month).filter(k => k >= start.slice(0, 7)).sort()[0];
  if(!first) return [];
  const out = [];
  let carry = 0;
  for(let key = first; key <= today.slice(0, 7); key = (() => { const [y, mo] = key.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; })()){
    const sv = smap.get(key);
    const opening = sv ? num(sv.carryIn) : carry;
    const items = [];
    m.days.forEach(x => {
      const k = ymd(x.d);
      if(k.slice(0, 7) !== key || k < start || k > today) return;
      if(x.final) items.push({ k, day: x, amt: Math.round(num(x.ot) - (ATT.SHORT_REDUCES_OVERTIME ? num(x.short) : 0)), counted: true });
      else if(["live", "incomplete", "absent", "leave", "notyet"].includes(x.kind)) items.push({ k, day: x, amt: 0, counted: false });
    });
    adj.filter(a => a.month === key).forEach(a => items.push({ k: a.date, adj: a, amt: Math.round(num(a.minutes)), counted: true }));
    items.sort((a, b) => a.k < b.k ? -1 : a.k > b.k ? 1 : 0);
    let bal = opening;
    const rows = [];
    items.forEach(it => {
      if(it.counted) bal += it.amt;
      rows.push({ ...it, bal });
      while(bal >= PER){ bal -= PER; rows.push({ k: it.k, event: "earned", amt: -PER, bal }); }
      while(bal <= -PER){ bal += PER; rows.push({ k: it.k, event: "cut", amt: PER, bal }); }
    });
    const srvClose = sv ? num(sv.carryOut) : null;
    if(srvClose != null && sv.status === "Final" && Math.round(srvClose - bal)){        // band mahina: office ka pakka total hi chalta hai
      const d = Math.round(srvClose - bal); bal = srvClose;
      rows.push({ k: ymd(new Date(+key.slice(0, 4), +key.slice(5, 7), 0)), closeFix: true, amt: d, counted: true, bal });
    }
    const closing = bal;
    out.push({ key, start: parseDate(key + "-01"), status: sv ? sv.status : "Running", opening, rows, closing,
      diff: srvClose == null ? 0 : Math.round(srvClose - closing),
      ot: rows.filter(r => r.counted && r.amt > 0).reduce((t, r) => t + r.amt, 0),
      short: -rows.filter(r => r.counted && r.amt < 0).reduce((t, r) => t + r.amt, 0),
      earned: rows.filter(r => r.event === "earned").length, cut: rows.filter(r => r.event === "cut").length });
    carry = srvClose == null ? closing : srvClose;
  }
  return out.reverse();                                   // naya mahina upar
}
function stRowText(r){
  if(r.event === "earned") return { t: "+1 extra leave earned", s: "8h of overtime moved to your leaves" };
  if(r.event === "cut") return { t: "−1 paid leave cut", s: "8h of short time taken from your leaves" };
  if(r.adj) return { t: "Adjustment by HR", s: r.adj.reason || "Correction" };
  if(r.closeFix) return { t: "Month-close total", s: `This month was closed and locked with this total. Today's day-by-day recount (after later minute-rounding fixes) differs by ${fmtMin(r.amt)}${r.amt > 0 ? " — in your favour" : ""}.` };
  const x = r.day;
  if(!r.counted){
    if(x.kind === "live" || x.kind === "notyet") return { t: "Today — still running", s: "Added to the balance when the day ends" };
    if(x.kind === "incomplete") return { t: "No check-out — not counted", s: "Tell HR the check-out time so this day is counted" };
    if(x.kind === "leave") return { t: "Leave", s: "No hours required" };
    return { t: "Absent — not counted", s: "No check-in and no leave" };
  }
  const bits = [`Worked ${fmtMin(x.work)}`, x.required ? `required ${fmtMin(x.required)}` : (x.off ? "off day: all of it is overtime" : "nothing required")];
  if(num(x.lateRelief) >= 1) bits.push(`late relief ${fmtMin(x.lateRelief)}`);
  if(num(x.relief) >= 1) bits.push(`half-day relief ${fmtMin(x.relief)}`);
  else if(x.halfDay) bits.push("half day");
  return { t: r.amt > 0 ? "Overtime" : r.amt < 0 ? "Short time" : "Exactly on time", s: bits.join(" · ") };
}
function statementHtml(m, emp){
  const st = otStatement(m, emp);
  if(!st.length) return `<div class="alist"><p class="empty-note">Your overtime statement will appear here once your days are counted.</p></div>`;
  return `
    <div class="stmt-top">
      <div><small>Balance now</small><b class="${tone(m.balance)}">${Math.round(m.balance) ? signed(m.balance) : "0m"}</b></div>
      <div><small>Rule</small><span>+8h = 1 extra leave · −8h = 1 paid leave cut · the rest carries to next month</span></div>
    </div>
    ${st.map((mo, i) => `
    <details class="stmt" ${i === 0 ? "open" : ""}>
      <summary>
        <span class="st-m"><b>${esc(monthLabel(mo.start))}</b><small>${mo.status === "Final" ? "Closed" : "Running"}</small></span>
        <span class="st-io"><small>Opening</small><b class="${tone(mo.opening)}">${Math.round(mo.opening) ? signed(mo.opening) : "0m"}</b></span>
        <span class="st-io"><small>Closing</small><b class="${tone(mo.closing)}">${Math.round(mo.closing) ? signed(mo.closing) : "0m"}</b></span>
        ${I.chev}
      </summary>
      <div class="st-sum"><span>Overtime <b class="pos">+${fmtMin(mo.ot)}</b></span><span>Short <b class="neg">−${fmtMin(mo.short)}</b></span>${mo.earned ? `<span>Leaves earned <b class="pos">+${mo.earned}</b></span>` : ""}${mo.cut ? `<span>Leaves cut <b class="neg">−${mo.cut}</b></span>` : ""}</div>
      <div class="st-table">
        <div class="st-row st-open"><span class="st-d">—</span><span class="st-x"><b>Opening balance</b><small>${mo === st[st.length - 1] ? "Start of overtime counting" : "Carried from last month"}</small></span><span class="st-a"></span><span class="st-b ${tone(mo.opening)}">${Math.round(mo.opening) ? signed(mo.opening) : "0m"}</span></div>
        ${mo.rows.map((r, j) => { const tx = stRowText(r), d = parseDate(r.k), click = r.day && r.counted !== undefined && !r.event && !r.adj;
          return `<div class="st-row${r.event ? " st-ev " + r.event : ""}${r.adj || r.closeFix ? " st-adj" : ""}${!r.counted && !r.event && !r.adj ? " st-nc" : ""}${click ? " click" : ""}" ${click ? `data-day="${r.k}"` : ""} style="animation-delay:${Math.min(j, 30) * 18}ms">
            <span class="st-d"><b>${d ? d.getDate() : ""}</b><small>${d ? dayName(d) : ""}</small></span>
            <span class="st-x"><b>${esc(tx.t)}</b><small>${esc(tx.s)}</small></span>
            <span class="st-a ${r.event ? "" : tone(r.amt)}">${r.event ? (r.event === "earned" ? "−8h" : "+8h") : r.counted ? (r.amt ? signed(r.amt) : "0m") : "—"}</span>
            <span class="st-b ${tone(r.bal)}">${Math.round(r.bal) ? signed(r.bal) : "0m"}</span></div>`; }).join("")}
        <div class="st-row st-close"><span class="st-d">=</span><span class="st-x"><b>Closing balance</b><small>${mo.status === "Final" ? "Carried to next month" : "So far this month"}</small></span><span class="st-a"></span><span class="st-b ${tone(mo.closing)}">${Math.round(mo.closing) ? signed(mo.closing) : "0m"}</span></div>
      </div>
      ${mo.diff ? `<p class="pnote neg">The office record for this month differs by ${signed(mo.diff)}. HR has been notified to check it.</p>` : ""}
    </details>`).join("")}
    <p class="att-note">Every counted day is listed with its effect on your balance, like a bank statement. Tap a day to see how it was calculated.</p>`;
}

function mountOvertime(m, el, openDay){
  const weeks = [];
  const ws0 = weekStart(m.today);
  Array.from({ length: OT_HISTORY_WEEKS }, (_, i) => addDays(ws0, -7 * i)).forEach((ws, i) => {
    const we = addDays(ws, 6);
    const list = m.otHistory.filter(h => h.d >= ws && h.d <= we).sort((a, b) => b.d - a.d);
    if(!list.length) return;
    const t = list.reduce((s, h) => ({ work: s.work + h.work, required: s.required + h.required, ot: s.ot + h.ot, short: s.short + h.short }), { work: 0, required: 0, ot: 0, short: 0 });
    weeks.push({ label: i === 0 ? "This week" : i === 1 ? "Last week" : "Week", ws, we, list, t });
  });
  const totalLeaves = m.earned.length;
  el.innerHTML = `
    ${nextLeavePanel(m)}
    ${segmented("otSeg", "Statement", "By week", `Leaves <span class="pill">${totalLeaves}</span>`)}
    <div id="otStmt">${statementHtml(m, m.emp)}</div>
    <div id="otHist" hidden>
      ${weeks.map(w => {
        const net = w.t.ot - (ATT.SHORT_REDUCES_OVERTIME ? w.t.short : 0);
        return `
        <div class="sub-h">${w.label} · ${shortDate(w.ws)} – ${shortDate(w.we)}</div>
        <div class="alist">${w.list.map(otRow).join("")}
          <div class="arow wtotal">
            <div class="adate"><b>Σ</b><small>Total</small></div>
            <div class="abody"><div class="amain">${fmtMin(w.t.work)}<span class="of"> / ${fmtMin(w.t.required)}</span></div>
              <div class="asub">Overtime +${fmtMin(w.t.ot)}${w.t.short && ATT.SHORT_REDUCES_OVERTIME ? ` · Short −${fmtMin(w.t.short)}` : ""}</div></div>
            <div class="aright"><span class="anet ${tone(net)}">${net ? signed(net) : "0m"}</span><small class="ast">Week total</small></div>
          </div>
        </div>`;
      }).join("") || `<div class="alist"><p class="empty-note">No completed days in the last 2 months.</p></div>`}
      <p class="att-note">Only the last 2 months are shown here. Your overtime balance and earned leaves are saved permanently.</p>
    </div>
    <div id="otEarned" hidden>
      <div class="list">${m.earned.slice().reverse().map(earnedRow).join("") || `<p class="empty-note">No extra or cut leaves yet.</p>`}</div>
      <p class="att-note">Balance +8h = 1 extra leave. Balance −8h = 1 paid leave cut. Short time is taken from overtime first. The rest carries forward. This history is saved permanently.</p>
    </div>`;
  wireSegmented("otSeg", ["otStmt", "otHist", "otEarned"]);
  el.querySelectorAll(".arow.click").forEach(r => r.onclick = () => openDay(parseDate(r.dataset.day)));
}

/* ---------- WORKING HOURS (Daily · Weekly · Monthly · Overtime) ---------- */
function mountHours(m, el){
  el.innerHTML = `
    ${segmented("hrNav", "Daily", "Weekly", "Monthly", "Overtime")}
    <div id="hDaily"></div><div id="hWeekly" hidden></div><div id="hMonthly" hidden></div><div id="hOvertime" hidden></div>
    <p class="att-note">From your Slack check-in / check-out. Break (up to 1h) is not counted as work; namaz time counts as work.</p>`;
  const openDay = d => {
    if(!d) return;
    $("hrNav").querySelector('button[data-i="0"]').click();
    $("hDaily").goTo(d);
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  mountDaily(m, $("hDaily"));
  mountWeekly(m, $("hWeekly"), openDay);
  mountMonthly(m, $("hMonthly"), openDay);
  mountOvertime(m, $("hOvertime"), openDay);
  const panes = ["hDaily", "hWeekly", "hMonthly", "hOvertime"];
  wireSegmented("hrNav", panes);
  $("hrNav").querySelectorAll("button").forEach(b => b.addEventListener("click", () => animateNumbers($(panes[b.dataset.i]))));
}

/* ---------- LEAVES ---------- */
function leaveHero(s){
  return `
    <div class="widget">
      ${ring(s)}
      <div class="legend">
        <div class="legend-row"><span class="sw" style="background:color-mix(in srgb,var(--text) 25%,transparent)"></span><span class="lbl">${s.year ? `${s.year}: ${s.carried ? `10 ${s.carried < 0 ? "−" : "+"} ${Math.abs(s.carried)} carried` : "annual"}` : "Annual"}</span><span class="val">${s.opening != null ? s.opening : ANNUAL_LEAVES}</span></div>
        <div class="legend-row"><span class="sw" style="background:var(--green)"></span><span class="lbl">Extra earned</span><span class="val">${s.extraAll ? "+" + s.extraAll : 0}</span></div>
        ${s.otCut ? `<div class="legend-row"><span class="sw" style="background:var(--red)"></span><span class="lbl">Cut (short time)</span><span class="val">−${s.otCut}</span></div>` : ""}
        <div class="legend-row"><span class="sw" style="background:linear-gradient(135deg,var(--blue),var(--purple))"></span><span class="lbl">Used${s.emUsed ? ` · ${s.emUsed} emergency` : ""}</span><span class="val">${s.usedCount}</span></div>
        ${s.pending ? `<div class="legend-row"><span class="sw" style="background:var(--orange)"></span><span class="lbl">Waiting</span><span class="val">${s.pending}</span></div>` : ""}
        ${s.ledger ? `<div class="legend-row nexty"><span class="sw" style="background:var(--teal)"></span><span class="lbl">On 1 Jan ${s.year + 1}</span><span class="val count-up" data-to="${LVR_ANNUAL() + s.ledger.current.closing}">0</span></div>` : ""}
      </div>
    </div>`;
}
function viewLeaves(emp, s, m){
  if(emp.ignore) return `<div class="list"><p class="empty-note">Leaves are not tracked for your account.</p></div>`;
  const L = ledgerOf(emp);
  return `<div class="lv-cols"><div class="lv-a">
    ${apply.ok ? `<div class="ok-note">✅ ${esc(apply.ok)}</div>` : ""}
    ${leaveHero(s)}
    ${L ? `<div class="ap-duo" id="apOpen" ${apply.open ? "hidden" : ""}>
      <button type="button" class="duo main" data-t="Leave"><b>Apply leave</b><span>${LVR.NOTICE} days notice</span></button>
      <button type="button" class="duo em" data-t="Emergency"><b>Emergency</b><span>${L.current.emergencyLeft} left this year</span></button>
    </div>
    <div id="applyBox"></div>` : ""}
    ${requestsBlock(emp.requests, true)}
    ${nextLeavePanel(m)}
    </div><div class="lv-b">
    ${L ? leaveYears(emp, "lv") : `${segmented("lvSeg", `Leaves taken <span class="pill">${s.used.length}</span>`, `Extra earned <span class="pill">${s.extraAll}</span>`)}
    <div id="paneUsed">${leaveList(s.used, "used")}</div>
    <div id="paneExtra" hidden>${leaveList(s.extra.items.concat(m.rewards).sort(sortByDate), "extra")}</div>`}
    </div></div>`;
}
function wireLeaves(emp){
  if(emp.ignore) return;
  if(!ledgerOf(emp)){ if($("lvSeg")) wireSegmented("lvSeg", ["paneUsed", "paneExtra"]); return; }
  wireLeaveYears(emp, "lv");
  const ob = $("apOpen");
  if(ob) ob.querySelectorAll("[data-t]").forEach(b => b.onclick = () => {
    Object.assign(apply, { open: true, ok: "", type: b.dataset.t, month: null, msg: "", anim: true }); apply.sel.clear();
    ob.hidden = true; const n = document.querySelector(".ok-note"); if(n) n.remove();
    renderApply(emp); $("applyBox").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  renderApply(emp);
  document.querySelectorAll("#vLeaves [data-cancel]").forEach(b => b.onclick = () => cancelRequest(emp, b.dataset.cancel, b));
}

/* Admin: attendance issues (Slack messages jo samajh nahi aaye, check out bhool gaye, etc.) */
function issuesBlock(issues){
  if(!issues || !issues.length) return "";
  const admin = !!document.querySelector(".card.admin");
  const idOf = name => { const n = String(name || "").trim().toLowerCase(); return Object.keys(data || {}).find(k => k.toLowerCase() === n || String(data[k].name || "").trim().toLowerCase() === n) || ""; };
  return `
    <div class="iss-wrap">
    <div class="sub-h iss-h">Attendance issues <span class="pill">${issues.length}</span>
      ${admin ? `<button type="button" class="mini-btn ghost iss-all" title="Mark every open issue as resolved">Ignore all</button>` : ""}</div>
    <div class="list issues">${issues.map((x, i) => { const id = idOf(x.name); return `
      <div class="list-item" data-key="${esc(x.key || "")}" style="animation-delay:${Math.min(i, 12) * 30}ms">
        <div class="li-body">
          <div class="li-title">${esc(x.name)} <span class="li-sub">· ${esc(x.date)}</span></div>
          <div class="li-sub">${esc(x.problem)}</div>
          ${x.text ? `<div class="li-sub quote">“${esc(x.text)}”</div>` : ""}
        </div>
        <div class="iss-acts">
          ${x.link ? `<a class="badge ${x.severity === "ERROR" ? "red" : "neutral"}" href="${esc(x.link)}" target="_blank" rel="noopener">Open</a>` : `<span class="badge ${x.severity === "ERROR" ? "red" : "neutral"}">${esc(x.severity)}</span>`}
          ${admin && id && /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? `<button type="button" class="mini-btn iss-fix" data-id="${esc(id)}" data-day="${esc(x.date)}">✎ Fix</button>` : ""}
          ${admin && x.key ? `<button type="button" class="mini-btn ghost iss-ign">Ignore</button>` : ""}
        </div>
      </div>`; }).join("")}</div>
    <p class="att-note">${admin ? "✎ Fix opens that day in Edit attendance. Ignore hides the issue (it is marked “Resolved” in the Issues tab — nothing is deleted)." : `Fix in Google Sheet → "Raw Log" tab (Manual Type / Manual Time), or tick “Resolved” in the "Issues" tab.`}</p>
    </div>`;
}
/* Issues: Fix / Ignore / Ignore all */
function wireIssues(root){
  if(!root) return;
  const send = async (body, btn) => {
    if(btn){ btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`; }
    const r = await api({ action: "adminIssues", user: adminSess.user, pass: adminSess.pass, ...body }, 60000);
    if(!r || !r.ok){ if(btn){ btn.disabled = false; btn.textContent = (r && r.error) || "Failed — try again"; } return; }
    adminIssues = r.issues || [];
    root.querySelectorAll(".iss-wrap").forEach(w => { const host = w.parentElement; host.innerHTML = issuesBlock(adminIssues) || `<div class="list"><p class="empty-note">No attendance issues. ${r.count ? "✅ " + r.count + " ignored." : ""}</p></div>`; wireIssues(host); });
    const sb = document.querySelector('#adSide [data-go="is"] .sbn'); if(sb){ if(adminIssues.length) sb.textContent = adminIssues.length; else sb.remove(); }
  };
  root.querySelectorAll(".iss-ign").forEach(b => b.onclick = () => send({ keys: [b.closest("[data-key]").dataset.key] }, b));
  root.querySelectorAll(".iss-fix").forEach(b => b.onclick = () => { edSel.id = b.dataset.id; edSel.day = b.dataset.day; location.hash = "at"; });
  root.querySelectorAll(".iss-all").forEach(b => b.onclick = () => {
    if(!b.dataset.armed){ b.dataset.armed = "1"; b.textContent = "Tap again to ignore all"; b.classList.add("armed"); setTimeout(() => { if(b.isConnected && b.dataset.armed){ delete b.dataset.armed; b.textContent = "Ignore all"; b.classList.remove("armed"); } }, 4000); return; }
    send({ all: true }, b);
  });
}

/* =========================================================
   LEAVES v2 — saal ba saal hisaab (server "ledger") + website se apply (calendar)
   Server (Apps Script Leaves.gs) hi hisaab karta hai; website sirf dikhati hai.
   Rules: har saal 10 + pichle saal ka bacha (minus bhi) · normal leave aaj + 7 din se ·
          emergency aaj se 3 din peeche tak, saal mein 5 (10 ke andar) · reason lazmi
   ========================================================= */
const LVR = { NOTICE: 7, BACK: 0, EMERGENCY: 5, MAX_DAYS: 15, AHEAD: 370, FIRST_YEAR: 2026 };
const ledgerOf = emp => (emp && emp.ledger && Array.isArray(emp.ledger.years) && emp.ledger.current) ? emp.ledger : null;
const pkToday = () => { const p = new Date(Date.now() + ATT.TZ_OFFSET * 60000); return new Date(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate()); };
const sgnN = n => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n);
const daysTxt = n => `${n} day${n === 1 ? "" : "s"}`;
const isWebReq = r => r && (r.web || String(r.key || "").indexOf("web-") === 0);
const reqTypeLabel = r => r.type === "Emergency" ? "Emergency leave" : r.type === "Leave" ? "Leave" : (r.type || "Leave");

/* Saal ki statement (bank statement jaisa) */
function yearStatement(r, curYear){
  const nextOpen = LVR_ANNUAL() + r.closing;
  return `
    <div class="apanel ystate">
      <div class="lv-rows">
        <div><span>Annual leaves ${r.year}</span><b>${r.annual}</b></div>
        ${r.year > LVR.FIRST_YEAR ? `<div><span>Carried from ${r.year - 1}</span><b class="${r.carried < 0 ? "neg" : r.carried > 0 ? "pos" : ""}">${sgnN(r.carried)}</b></div>` : ""}
        ${r.extra ? `<div><span>Extra — off day / added by admin</span><b class="pos">+${r.extra}</b></div>` : ""}
        ${r.earned ? `<div><span>Extra — from overtime (8h each)</span><b class="pos">+${r.earned}</b></div>` : ""}
        ${r.cut ? `<div><span>Cut — short time (8h each)</span><b class="neg">−${r.cut}</b></div>` : ""}
        <div><span>Leaves taken${r.emergencyUsed ? ` <small class="muted">· emergency ${r.emergencyUsed}/${LVR.EMERGENCY}</small>` : ""}</span><b>${r.taken ? "−" + r.taken : 0}</b></div>
        <div class="tot"><span>${r.year < curYear ? `Carried to ${r.year + 1}` : r.closing < 0 ? "Over limit" : "Leaves left"}</span><b class="${r.closing < 0 ? "neg" : ""}">${r.closing}</b></div>
      </div>
      ${r.pending ? `<p class="pnote">⏳ ${daysTxt(r.pending)} waiting for approval (not counted yet).</p>` : ""}
      ${r.year >= curYear ? `<p class="pnote">On 1 January ${r.year + 1}: ${LVR_ANNUAL()} ${r.closing < 0 ? "− " + Math.abs(r.closing) : "+ " + r.closing} = <b class="${nextOpen < LVR_ANNUAL() ? "neg" : ""}">${nextOpen} leaves</b>${r.year === curYear ? " (if nothing changes)" : ""}.</p>` : ""}
    </div>`;
}
const LVR_ANNUAL = () => 10;

/* Saal ki har entry: li hui leave, overtime se mili, kati, extra */
function yearItems(r){
  const its = (r.items || []).slice().sort((a, b) => (a.date || "0") < (b.date || "0") ? 1 : -1);
  if(!its.length) return `<div class="list"><p class="empty-note">Nothing in ${r.year} yet.</p></div>`;
  const kindTxt = { taken: "Leave taken", earned: "Earned from overtime", cut: "Cut — 8h short time", extra: "Extra leave" };
  return `<div class="list">${its.map((i, n) => {
    const em = i.kind === "taken" && i.emergency;
    const label = i.kind === "taken" ? String(i.label || "").replace(/^Emergency:\s*/i, "") : i.label;
    return `
    <div class="list-item" style="animation-delay:${Math.min(n, 14) * 25}ms">
      ${i.date ? calBadge(i.date, i.delta > 0) : `<div class="cal green"><span class="m">Extra</span><span class="d">+</span></div>`}
      <div class="li-body">
        <div class="li-title">${esc(label || kindTxt[i.kind])}</div>
        <div class="li-sub">${em ? `<b class="neg">Emergency</b> · ` : ""}${esc(kindTxt[i.kind])}${i.date ? " · " + esc(fmtLong(i.date)) : ""}</div>
      </div>
      <span class="badge ${i.delta < 0 ? "red" : ""}">${sgnN(i.delta)}</span>
    </div>`;
  }).join("")}</div>`;
}

/* Saal ke tabs: sab se naya pehle */
function leaveYears(emp, prefix){
  const L = ledgerOf(emp); if(!L) return "";
  const rows = L.years.slice().reverse();
  const id = prefix + "Year";
  return `
    <div class="sub-h">Leave history by year</div>
    ${rows.length > 1 ? segmented(id, ...rows.map(r => `${r.year}${r.year === L.year ? " · now" : ""}`)) : ""}
    ${rows.map((r, i) => `<div id="${prefix}Y${r.year}" ${i ? "hidden" : ""}>${yearStatement(r, L.year)}${yearItems(r)}</div>`).join("")}`;
}
function wireLeaveYears(emp, prefix){
  const L = ledgerOf(emp); if(!L) return;
  const rows = L.years.slice().reverse();
  if(rows.length > 1 && $(prefix + "Year")) wireSegmented(prefix + "Year", rows.map(r => prefix + "Y" + r.year));
}

/* Requests (website + purani Slack wali) */
const REQ_ST = { Approved: ["✅ Approved", ""], Rejected: ["❌ Rejected", "red"], Waiting: ["⏳ Waiting", "neutral"], Unclear: ["❓ Date unclear", "neutral"], Cancelled: ["🗑 Cancelled", "neutral"] };
function requestsBlock(list, canCancel){
  if(!list || !list.length) return "";
  return `
    <div class="sub-h">${canCancel ? "My requests" : "Leave requests"} <span class="pill">${list.length}</span></div>
    <div class="list">${list.map((r, i) => {
      const st = REQ_ST[r.status] || REQ_ST.Waiting;
      const when = shortDateOf(String(r.posted || "").slice(0, 10));
      const days = (r.dates || []).map(shortDateOf).join(", ");
      const text = String(r.text || "").replace(/^Emergency:\s*/i, "");
      const who = r.status === "Waiting" ? "Waiting for approval" : r.status === "Unclear" ? "Date not clear — edit your Slack message with the exact date"
        : r.status === "Cancelled" ? (isWebReq(r) ? "Cancelled" : "Message deleted") : `${esc(r.status)} by ${esc(r.by || "—")}`;
      const cancel = canCancel && r.status === "Waiting" && isWebReq(r) ? `<button type="button" class="mini-btn" data-cancel="${esc(r.key)}">Cancel</button>` : "";
      return `
      <div class="list-item" style="animation-delay:${Math.min(i, 12) * 30}ms">
        <div class="li-body">
          <div class="li-title">${r.type === "Emergency" ? `<span class="tag red">Emergency</span> ` : r.type && r.type !== "Leave" ? `<span class="tag">${esc(r.type)}</span> ` : ""}${esc(text || "Leave request")}</div>
          <div class="li-sub">${days ? `${esc(days)} · ` : ""}Asked ${esc(when)} · ${who}${r.over ? ` · <b class="neg">over balance</b>` : ""}</div>
        </div>
        <div class="req-side"><span class="badge ${st[1]}">${st[0]}</span>${cancel}</div>
      </div>`;
    }).join("")}</div>`;
}

/* ---------------- APPLY (calendar) ---------------- */
const apply = { open: false, type: "Leave", sel: new Set(), month: null, reason: "", msg: "", ok: "", confirm: false, busy: false };
function applyCreds(){ return session ? { id: session.id, pass: session.pass } : (savedLogin("ot-emp") || {}); }

/* kaun si date kis haal mein: off / taken / pending */
function busyDates(emp){
  const m = new Map();
  (emp.leaves || []).forEach(l => { const d = parseDate(l.date); if(d) m.set(ymd(d), "taken"); });
  (emp.requests || []).forEach(r => {
    if((r.type !== "Leave" && r.type !== "Emergency") || (r.status !== "Waiting" && r.status !== "Approved")) return;
    (r.dates || []).forEach(d => { if(!m.has(d)) m.set(d, r.status === "Waiting" ? "pending" : "taken"); });
  });
  return m;
}
function applyLimits(){
  const t = pkToday();
  return { today: t, min: apply.type === "Leave" ? addDays(t, LVR.NOTICE) : addDays(t, -LVR.BACK), max: addDays(t, LVR.AHEAD) };
}
/* chunay hue din ke baad har saal kitni bachengi */
function applyPreview(emp){
  const L = ledgerOf(emp), sel = [...apply.sel].sort();
  const byYear = {};
  sel.forEach(d => { const y = +d.slice(0, 4); byYear[y] = (byYear[y] || 0) + 1; });
  const out = [];
  let carryDelta = 0;
  (L ? L.years : []).forEach(r => {
    const n = byYear[r.year] || 0;
    const left = r.closing - r.pending + carryDelta;
    const after = left - n;
    if(n || r.year === (sel.length ? +sel[0].slice(0, 4) : L.year)) out.push({ year: r.year, n, left, after, emUsed: r.emergencyUsed });
    carryDelta -= n + r.pending;          // is saal ki li hui agle saal ki opening bhi kam karti hai
  });
  Object.keys(byYear).forEach(y => { if(!out.some(o => o.year === +y)){ const last = L && L.years[L.years.length - 1]; const left = (last ? LVR_ANNUAL() + last.closing : LVR_ANNUAL()) + carryDelta; out.push({ year: +y, n: byYear[y], left, after: left - byYear[y], emUsed: 0 }); } });
  return { sel, byYear, rows: out.sort((a, b) => a.year - b.year), over: out.some(o => o.n && o.after < 0) };
}

function calendarHtml(emp){
  const lim = applyLimits(), busy = busyDates(emp);
  if(!apply.month) apply.month = new Date(lim.min.getFullYear(), lim.min.getMonth(), 1);
  const ms = apply.month, me = new Date(ms.getFullYear(), ms.getMonth() + 1, 0);
  const canPrev = ms > new Date(lim.min.getFullYear(), lim.min.getMonth(), 1);
  const canNext = me < lim.max;
  const cells = [];
  const lead = (ms.getDay() + 6) % 7;                         // Monday pehle
  for(let i = 0; i < lead; i++) cells.push(`<span class="cd blank"></span>`);
  for(let d = new Date(ms); d <= me; d = addDays(d, 1)){
    const k = ymd(d), trip = (emp.trips || {})[k], off = isOffDate(d) || !!trip, st = busy.get(k);
    const out = d < lim.min || d > lim.max;
    const sel = apply.sel.has(k);
    const cls = ["cd", off ? "off" : "", st || "", out ? "out" : "", sel ? "sel" : "", k === ymd(lim.today) ? "today" : ""].filter(Boolean).join(" ");
    const can = !off && !st && !out;
    const title = off ? (ATT.HOLIDAYS[k] ? "Holiday: " + ATT.HOLIDAYS[k] : trip ? "Company trip: " + trip : "Sunday — off") : st === "taken" ? "Leave already taken" : st === "pending" ? "Request waiting" : out ? (d < lim.min ? (apply.type === "Leave" ? `Normal leave: from ${shortDate(lim.min)} (7 days notice)` : "Past date") : "Too far ahead") : "";
    cells.push(`<button type="button" class="${cls}" ${can ? `data-d="${k}"` : "disabled"} title="${esc(title)}"><b>${d.getDate()}</b>${st ? `<i></i>` : ""}</button>`);
  }
  return `
    <div class="calbox${apply.anim ? " anim" : ""}">
      <div class="cal-head">
        <button type="button" class="cal-nav" data-nav="-1" ${canPrev ? "" : "disabled"} aria-label="Previous month">‹</button>
        <b>${esc(monthLabel(ms))}</b>
        <button type="button" class="cal-nav" data-nav="1" ${canNext ? "" : "disabled"} aria-label="Next month">›</button>
      </div>
      <div class="cal-grid">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(x => `<span class="cw">${x}</span>`).join("")}${cells.join("")}</div>
      <div class="cal-key"><span><i class="k sel"></i>Selected</span><span><i class="k taken"></i>Leave</span><span><i class="k pending"></i>Waiting</span><span><i class="k off"></i>Off day</span></div>
    </div>`;
}

function applyHtml(emp){
  const L = ledgerOf(emp), lim = applyLimits();
  const cur = L ? L.current : null;
  const emLeft = cur ? cur.emergencyLeft : LVR.EMERGENCY;
  const pv = applyPreview(emp);
  const n = pv.sel.length;
  const emYearUsed = y => { const r = L && L.years.find(x => x.year === y); return r ? r.emergencyUsed : 0; };
  const emErr = apply.type === "Emergency" ? Object.keys(pv.byYear).map(Number).find(y => emYearUsed(y) + pv.byYear[y] > LVR.EMERGENCY) : null;
  const ready = n && apply.reason.trim().length >= 3 && !emErr && !apply.busy;
  return `
    <div class="apply-card${apply.anim ? " anim" : ""}">
      <div class="ap-head"><b>Apply for leave</b><button type="button" class="mini-btn ghost" id="apClose">Close</button></div>
      ${segmented("apType", "Leave", `Emergency <span class="pill">${emLeft} left</span>`)}
      <p class="pnote ap-rule">${apply.type === "Leave"
        ? `Normal leave must be applied at least <b>${LVR.NOTICE} days</b> in advance — first date you can pick: <b>${esc(shortDate(lim.min))}</b>. For something urgent, choose <b>Emergency</b>.`
        : `Emergency leave can be taken from <b>today</b> onward (not a past date). Only <b>${LVR.EMERGENCY} per year</b>, and they are part of your ${LVR_ANNUAL()} leaves.`}</p>
      ${calendarHtml(emp)}
      <div class="ap-sel">${n ? `<b>${daysTxt(n)} selected:</b> ${pv.sel.map(d => `<span class="dchip" data-un="${d}">${esc(shortDateOf(d))} ✕</span>`).join(" ")}` : `<span class="muted">Tap the date(s) on the calendar.</span>`}</div>
      <label class="ap-label" for="apReason">Reason <span class="neg">*</span></label>
      <textarea id="apReason" maxlength="300" rows="3" placeholder="Why do you need this leave? (required)">${esc(apply.reason)}</textarea>
      ${n ? `<div class="bal ap-bal">${pv.rows.map(o => `
        <div><span>Leaves left ${o.year}${o.n ? "" : " (now)"}</span><b>${o.left}</b></div>
        ${o.n ? `<div class="hl"><span>After this request (${daysTxt(o.n)})</span><b class="${o.after < 0 ? "neg" : ""}">${o.after}</b></div>` : ""}`).join("")}
        ${apply.type === "Emergency" ? Object.keys(pv.byYear).map(y => `<div><span>Emergency used ${y}</span><b class="${emYearUsed(+y) + pv.byYear[y] > LVR.EMERGENCY ? "neg" : ""}">${emYearUsed(+y) + pv.byYear[y]} / ${LVR.EMERGENCY}</b></div>`).join("") : ""}
      </div>` : ""}
      ${emErr ? `<div class="notice"><span class="dot"></span>Only ${LVR.EMERGENCY} emergency leaves per year (${emErr}: ${emYearUsed(emErr)} used).</div>` : ""}
      ${pv.over && n ? `<div class="warn-note">⚠️ <b>Your paid leaves are used up.</b> If you have an emergency you can still take this leave, but it will be deducted from next year's leaves — or you will have to cover it with overtime (every 8h overtime = 1 leave).</div>` : ""}
      ${apply.msg ? `<div class="notice"><span class="dot"></span>${esc(apply.msg)}</div>` : ""}
      <button type="button" class="primary" id="apSend" ${ready ? "" : "disabled"}>${apply.busy ? `<span class="spinner"></span>Sending…` : pv.over && n ? "I understand — send request" : "Send request"}</button>
      <p class="pnote">The CEO / HR get it on Slack. You will get the answer in your Slack DM and in #absence.</p>
    </div>`;
}

function renderApply(emp){
  const box = $("applyBox"); if(!box) return;
  if(!apply.open){ box.innerHTML = ""; return; }
  box.innerHTML = applyHtml(emp);
  apply.anim = false;                                  // sirf khulte waqt animation, har click par nahi
  const seg = $("apType");
  if(apply.type === "Emergency"){ seg.dataset.active = "1"; seg.style.setProperty("--i", "1"); seg.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.i === "1")); }
  seg.querySelectorAll("button").forEach(b => b.onclick = () => {
    const t = b.dataset.i === "1" ? "Emergency" : "Leave"; if(t === apply.type) return;
    apply.type = t; apply.msg = ""; apply.month = null;
    const lim = applyLimits(); [...apply.sel].forEach(k => { const d = parseDate(k); if(d < lim.min) apply.sel.delete(k); });
    renderApply(emp);
  });
  box.querySelectorAll(".cd[data-d]").forEach(b => b.onclick = () => {
    const k = b.dataset.d;
    if(apply.sel.has(k)) apply.sel.delete(k);
    else if(apply.sel.size >= LVR.MAX_DAYS){ apply.msg = `You can select at most ${LVR.MAX_DAYS} days in one request.`; renderApply(emp); return; }
    else apply.sel.add(k);
    apply.msg = ""; renderApply(emp);
  });
  box.querySelectorAll(".dchip[data-un]").forEach(c => c.onclick = () => { apply.sel.delete(c.dataset.un); renderApply(emp); });
  box.querySelectorAll(".cal-nav").forEach(b => b.onclick = () => { apply.month = new Date(apply.month.getFullYear(), apply.month.getMonth() + Number(b.dataset.nav), 1); renderApply(emp); });
  const ta = $("apReason");
  ta.oninput = () => { apply.reason = ta.value; const s = $("apSend"); const pv = applyPreview(emp); if(s && !apply.busy) s.disabled = !(pv.sel.length && ta.value.trim().length >= 3); };
  $("apClose").onclick = () => { apply.open = false; renderApply(emp); const b = $("apOpen"); if(b) b.hidden = false; };
  $("apSend").onclick = () => sendApply(emp);
}

async function sendApply(emp){
  if(apply.busy) return;
  const pv = applyPreview(emp);
  apply.busy = true; apply.msg = ""; renderApply(emp);
  const c = applyCreds();
  const res = await api({ action: "applyLeave", id: c.id, pass: c.pass, type: apply.type, dates: pv.sel, reason: apply.reason.trim(), confirmOver: pv.over || apply.confirm });
  apply.busy = false;
  if(res && res.needConfirm){ apply.confirm = true; apply.msg = "Your paid leaves are used up for " + (res.overYears || []).join(", ") + ". Press the button again to send it anyway (it will be deducted from next year's leaves, or covered by overtime)."; renderApply(emp); return; }
  if(!res || !res.ok){ apply.msg = (res && res.error) || "Could not send. Please try again."; renderApply(emp); return; }
  const sent = pv.sel.length;
  Object.assign(apply, { open: false, sel: new Set(), reason: "", msg: "", confirm: false, month: null, type: "Leave" });
  apply.ok = `Request sent (${daysTxt(sent)}). The CEO / HR will decide on Slack — you will get the answer in your DM and in #absence.`;
  if(res.employee){ rememberLogin("ot-emp-data", res.employee); if(session) session.sig = sigOf(res.employee); showEmployee(res.employee); }
}

async function cancelRequest(emp, key, btn){
  if(!btn.dataset.armed){ btn.dataset.armed = "1"; btn.textContent = "Tap again to cancel"; btn.classList.add("armed"); setTimeout(() => { if(btn.isConnected && btn.dataset.armed){ delete btn.dataset.armed; btn.textContent = "Cancel"; btn.classList.remove("armed"); } }, 4000); return; }
  btn.disabled = true; btn.textContent = "Cancelling…";
  const c = applyCreds();
  const res = await api({ action: "cancelLeave", id: c.id, pass: c.pass, key });
  if(!res || !res.ok){ btn.disabled = false; delete btn.dataset.armed; btn.textContent = (res && res.error) || "Could not cancel"; return; }
  apply.ok = "Request cancelled.";
  if(res.employee){ rememberLogin("ot-emp-data", res.employee); if(session) session.sig = sigOf(res.employee); showEmployee(res.employee); }
}




/* =========================================================
   ADMIN · EDIT ATTENDANCE
   Sidebar "Edit attendance": koi bhi employee (Ignore / Fired bhi) + koi bhi din.
   Entry ka type / time badlo, ignore karo, bhooli hui entry add karo, half day.
   "Preview" (pehle → baad) phir "Save": server Raw Log mein likhta hai, din unlock kar
   ke foran dobara ginta hai, "Admin Log" mein record, aur employee ko Slack DM.
   ========================================================= */
const ED_TYPES = [["IN", "Check in"], ["OUT_BREAK", "Out · break"], ["OUT_NAMAZ", "Out · namaz"], ["OUT_END", "Out · day end"], ["OUT_HALFDAY", "Out · half day"], ["IGNORE", "Ignore"]];
const ED_LABEL = Object.fromEntries(ED_TYPES);
const edTo24 = t => { const m = String(t || "").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i); if(!m) return ""; let h = +m[1]; if(m[3]){ h %= 12; if(/pm/i.test(m[3])) h += 12; } return String(h).padStart(2, "0") + ":" + m[2]; };
const edSel = { id: "", day: "" };
let edDirty = false;                       // editor mein bina save tabdeeli: auto-refresh screen na badle
const edMin = t => { const v = edTo24(t); if(!v) return 0; const [h, m] = v.split(":").map(Number); return (h < 5 ? h + 24 : h) * 60 + m; };

function edButton(day){
  return `<div class="ed-open"><button type="button" class="mini-btn" id="edOpen" data-day="${day}">✎ Edit this day</button><span class="muted">Fix a missing or wrong check in / out — the employee gets a Slack DM.</span></div><div id="edBox"></div>`;
}
function wireEdButton(el){
  const b = el.querySelector("#edOpen"); if(!b) return;
  b.onclick = () => { b.parentElement.hidden = true; edMount(el.querySelector("#edBox"), adminEditId, b.dataset.day); };
  const k = adminSess && adminSess.keepEdit;                       // save ke baad naya data aaya: wahi din khula rahe
  if(k && k.where === "day" && k.id === adminEditId && k.day === b.dataset.day){ adminSess.keepEdit = null; b.parentElement.hidden = true; edMount(el.querySelector("#edBox"), adminEditId, b.dataset.day, { done: k.done }); }
}

/* ---------- Sidebar page ---------- */
function edPage(box, all){
  if(!box) return;
  const today = ymd(pkToday());
  const grp = (t, list) => list.length ? `<optgroup label="${t}">${list.map(x => `<option value="${esc(x.id)}">${esc(x.emp.name || x.id)}</option>`).join("")}</optgroup>` : "";
  const team = all.filter(x => !x.fired && !x.emp.ignore), ign = all.filter(x => !x.fired && x.emp.ignore), fired = all.filter(x => x.fired);
  if(!edSel.id || !all.some(x => x.id === edSel.id)) edSel.id = (team[0] || all[0] || {}).id || "";
  if(!edSel.day || edSel.day > today) edSel.day = today;
  box.innerHTML = `
    <div class="sub-h">Edit attendance</div>
    <div class="apanel ed-pick">
      <label><small>Employee</small><select id="edWho">${grp("Team", team)}${grp("Hours only (Ignore)", ign)}${grp("Fired", fired)}</select></label>
      <label><small>Day</small><span class="ed-dayrow">
        <button type="button" class="nb" id="edPrevD" aria-label="Previous day">‹</button>
        <input type="date" id="edDay" max="${today}" value="${edSel.day}">
        <button type="button" class="nb" id="edNextD" aria-label="Next day">›</button>
        <button type="button" class="mini-btn ghost" id="edToday">Today</button></span></label>
    </div>
    <div id="edPageBox"></div>
    <div class="sub-h">Several people at once</div>
    <div class="apanel ed-bulk">
      <div class="ed-bulk-top">
        <label><small>Action</small><select id="bkAct">${["late_on", "leave_add", "leave_remove", "late_off", "holiday_add", "holiday_remove"].map(k => `<option value="${k}">${ACT_TXT[k]}</option>`).join("")}</select></label>
        <label><small>Day</small><input type="date" id="bkDay" value="${today}"></label>
      </div>
      <div class="ed-people" id="bkWho">
        <button type="button" class="mini-btn ghost" id="bkAll">Select all</button>
        ${team.concat(ign).map(x => `<label class="ppl"><input type="checkbox" value="${esc(x.id)}"><span>${esc(x.emp.name || x.id)}</span></label>`).join("")}
      </div>
      <div id="bkForm"></div>
      <button type="button" class="primary" id="bkGo">Continue</button>
    </div>
    <div class="sub-h">Recent changes <span class="muted" id="edLogNote"></span></div>
    <div id="edLog" class="list"><p class="empty-note"><span class="spinner"></span> Loading…</p></div>`;
  $("edWho").value = edSel.id;
  const open = () => {
    $("edDay").value = edSel.day; $("edWho").value = edSel.id;
    $("edNextD").disabled = edSel.day >= today;
    const k = adminSess && adminSess.keepEdit;
    const done = k && k.where === "page" && k.id === edSel.id && k.day === edSel.day ? k.done : null;
    if(done) adminSess.keepEdit = null;
    edMount($("edPageBox"), edSel.id, edSel.day, { embedded: true, done });
  };
  const shift = n => { const d = addDays(parseDate(edSel.day), n); const k = ymd(d); if(k > today) return; edSel.day = k; open(); };
  $("edWho").onchange = e => { edSel.id = e.target.value; open(); };
  $("edDay").onchange = e => { if(e.target.value && e.target.value <= today){ edSel.day = e.target.value; open(); } };
  $("edPrevD").onclick = () => shift(-1); $("edNextD").onclick = () => shift(1);
  $("edToday").onclick = () => { edSel.day = today; open(); };
  open();
  edLoadLog();
  /* kai log ek sath */
  const bkIds = () => [...box.querySelectorAll("#bkWho input:checked")].map(x => x.value);
  const bkSync = () => { const hol = /^holiday/.test($("bkAct").value); $("bkWho").classList.toggle("off", hol); };
  $("bkAct").onchange = () => { bkSync(); $("bkForm").innerHTML = ""; $("bkGo").hidden = false; };
  $("bkAll").onclick = () => { const cb = [...box.querySelectorAll("#bkWho input")]; const all = cb.every(x => x.checked); cb.forEach(x => x.checked = !all); };
  $("bkGo").onclick = () => {
    $("bkGo").hidden = true;
    actForm($("bkForm"), { act: () => $("bkAct").value, day: () => $("bkDay").value, ids: bkIds,
      hint: a => /^holiday/.test(a) ? "Everyone is off on this day: required 0, all time worked counts as overtime, no late / check-in messages." : "Only the people ticked above.",
      onCancel: () => { $("bkGo").hidden = false; },
      onSaved: r => { if(adminSess){ adminSess.sig = ""; adminSess.keepBulk = (ACT_TXT[r.act] || r.act).replace(/^\S+\s/, "") + " — saved for " + r.ids.join(", ") + " (" + fmtLong(r.day) + ")." + (r.dms && r.dms.length ? " Slack DM sent to " + r.dms.join(", ") + "." : ""); refreshAdmin(); } } });
  };
  bkSync();
  if(adminSess && adminSess.keepBulk){ $("bkForm").innerHTML = `<div class="ok-note">✅ ${esc(adminSess.keepBulk)}</div>`; adminSess.keepBulk = null; }
}
async function edLoadLog(){
  const el = $("edLog"); if(!el) return;
  const r = await api({ action: "adminLog", user: adminSess.user, pass: adminSess.pass });
  if(!$("edLog")) return;
  if(!r || !r.ok){ el.innerHTML = `<p class="empty-note">${esc((r && r.error) || "Could not load the history.")}</p>`; return; }
  if(!r.items.length){ el.innerHTML = `<p class="empty-note">No changes yet. Every edit made here is listed with the reason.</p>`; return; }
  el.innerHTML = r.items.slice(0, 25).map((x, i) => `
    <div class="list-item ed-logrow" role="button" tabindex="0" data-id="${esc(x.id)}" data-day="${esc(x.day)}" style="animation-delay:${Math.min(i, 12) * 25}ms;cursor:pointer">
      ${calBadge(x.day, false)}
      <div class="li-body">
        <div class="li-title">${esc(x.id)} · ${esc(fmtLong(x.day))}</div>
        <div class="li-sub">${esc(x.changes).replace(/\n/g, "<br>")}</div>
        <div class="li-sub"><b>${esc(x.before)}</b> → <b>${esc(x.after)}</b>${x.reason ? ` · “${esc(x.reason)}”` : ""}</div>
      </div>
      <span class="badge neutral">${esc(String(x.when).replace(/^\d{4}-/, ""))}</span>
    </div>`).join("");
  el.querySelectorAll(".ed-logrow").forEach(row => row.onclick = () => { edSel.id = row.dataset.id; edSel.day = row.dataset.day; if($("edWho")){ $("edDay").value = edSel.day; $("edWho").value = edSel.id; $("edWho").onchange({ target: { value: edSel.id } }); window.scrollTo({ top: 0, behavior: "smooth" }); } });
}

/* ---------- Ek din ka editor ---------- */
async function edMount(box, id, day, opt){
  opt = opt || {};
  const st = { rows: [], adds: [], reason: "", preview: null, busy: false, msg: "", done: opt.done || null, info: null, tok: Math.random() };
  box.dataset.tok = st.tok;
  box.innerHTML = `<div class="apanel ed"><p class="muted"><span class="spinner"></span> Loading ${esc(id)} · ${esc(fmtLong(day))}…</p></div>`;
  const res = await api({ action: "adminDay", user: adminSess.user, pass: adminSess.pass, id, day });
  if(box.dataset.tok !== String(st.tok)) return;                    // beech mein koi aur din chuna gaya
  if(!res || !res.ok){ box.innerHTML = `<div class="apanel ed"><div class="notice"><span class="dot"></span>${esc((res && res.error) || "Could not load the day.")}</div></div>`; return; }
  const load = r => { st.info = r; st.rows = r.rows.map(x => ({ ...x, nType: x.type, nTime: edTo24(x.time), reset: false })); };
  load(res);
  const ops = () => {
    const o = [];
    st.rows.forEach(r => {
      if(r.reset){ o.push({ op: "clear", ts: r.ts }); return; }
      const typeCh = r.nType !== r.type, timeCh = r.nTime && r.nTime !== edTo24(r.time);
      if(typeCh && r.nType === "IGNORE"){ o.push({ op: "ignore", ts: r.ts }); return; }
      if(typeCh || timeCh) o.push({ op: "set", ts: r.ts, type: typeCh ? r.nType : undefined, time: timeCh ? r.nTime : undefined });
    });
    st.adds.forEach(a => { if(a.time) o.push({ op: "add", type: a.type, time: a.time }); });
    return o;
  };
  const sumTxt = x => !x ? "No record" : `${esc(x.status)} · worked ${fmtMin(x.work)}${x.final ? (x.ot ? ` · <b class="pos">+${fmtMin(x.ot)}</b>` : x.short ? ` · <b class="neg">short ${fmtMin(x.short)}</b>` : "") : ""}${x.halfDay ? ` · half day relief ${fmtMin(x.relief)}` : ""}`;
  const activeRows = () => st.rows.filter(r => !r.reset && r.nType !== "IGNORE" && !r.sys);
  const lastOut = () => {                                           // sab se aakhri check out (purani ya nayi entry)
    const outs = activeRows().filter(r => /^OUT_(END|HALFDAY)$/.test(r.nType)).map(r => ({ r, t: r.nTime, time: r.time, set: v => { r.nType = v; r.reset = false; } }))
      .concat(st.adds.filter(a => /^OUT_(END|HALFDAY)$/.test(a.type) && a.time).map(a => ({ r: a, t: a.time, time: a.time, set: v => { a.type = v; } })));
    return outs.sort((x, y) => edMin(x.t) - edMin(y.t)).pop();
  };
  const render = () => {
    const now = st.info.now;
    const head = `<div class="ed-h"><div><b>${esc(id)} · ${esc(fmtLong(day))}</b><small>${sumTxt(now)}${st.info.locked ? " · 🔒 locked (unlocks itself when you save)" : ""}</small></div>${opt.embedded ? "" : `<button type="button" class="mini-btn ghost" id="edX">Close</button>`}</div>`;
    if(st.info.final){
      box.innerHTML = `<div class="apanel ed">${head}<div class="warn-note">This month is already <b>closed (Final)</b>, so its days can't be changed any more. Use an overtime adjustment instead.</div></div>`;
      const x = box.querySelector("#edX"); if(x) x.onclick = () => edClose(box);
      return;
    }
    const n = ops().length, lo = lastOut();
    edDirty = !!(n || st.busy || st.reason.trim());
    box.innerHTML = `
      <div class="apanel ed">
        ${head}
        ${st.done ? `<div class="ok-note">✅ Saved. ${esc(st.done)}</div>` : ""}
        <div class="ed-quick">
          <button type="button" class="chipbtn" data-q="in">+ Check in</button>
          <button type="button" class="chipbtn" data-q="brk">+ Break out</button>
          <button type="button" class="chipbtn" data-q="out">+ Check out</button>
          <button type="button" class="chipbtn" data-q="half" ${lo ? "" : "disabled"} title="${lo ? "Make the last check out a half day" : "Needs a check out first"}">½ Half day</button>
        </div>
        ${edFlagsHtml(st.info)}
        <div id="edActBox"></div>
        <div class="ed-list">
          ${st.rows.length ? st.rows.map((r, i) => `
            <div class="ed-row${r.sys ? " sys" : ""}${r.reset ? " reset" : ""}${r.nType === "IGNORE" ? " ign" : ""}${r.nType !== r.type || (r.nTime && r.nTime !== edTo24(r.time)) ? " chg" : ""}" data-i="${i}">
              <div class="ed-msg"><b>${esc(r.time)}</b><span>${esc(r.text || "(no text)")}</span>
                <small>${r.manual ? "Added by HR" : "Slack"}${r.manType ? ` · manual: ${esc(ED_LABEL[r.manType] || r.manType)}${r.manTime ? " " + esc(r.manTime) : ""}` : ""}${r.sys ? " · " + esc(r.note) : ""}</small></div>
              <select class="ed-type" aria-label="Type">${ED_TYPES.map(([k, l]) => `<option value="${k}" ${r.nType === k ? "selected" : ""}>${l}</option>`).join("")}${ED_LABEL[r.nType] ? "" : `<option value="${esc(r.nType)}" selected>${esc(r.nType)}</option>`}</select>
              <input class="ed-time" type="time" value="${esc(r.nTime)}" aria-label="Time" ${r.nType === "IGNORE" ? "disabled" : ""}>
              ${r.manType && !r.manual ? `<button type="button" class="mini-btn ghost ed-reset" title="Remove the manual change and use the Slack message again">${r.reset ? "Undo" : "Use Slack"}</button>` : `<span></span>`}
            </div>`).join("") : `<p class="empty-note">No entries on this day yet — add them with the buttons above.</p>`}
          ${st.adds.map((a, j) => `
            <div class="ed-row add" data-j="${j}">
              <div class="ed-msg"><b>New</b><span>Entry added by HR</span></div>
              <select class="ed-atype">${ED_TYPES.filter(([k]) => k !== "IGNORE").map(([k, l]) => `<option value="${k}" ${a.type === k ? "selected" : ""}>${l}</option>`).join("")}</select>
              <input class="ed-atime" type="time" value="${esc(a.time)}">
              <button type="button" class="mini-btn ghost ed-adel" aria-label="Remove">✕</button>
            </div>`).join("")}
        </div>
        <p class="pnote">Times before 5:00 AM count as the night of this day. Nothing is deleted — a wrong entry is marked "Ignore".</p>
        <label class="ap-label" for="edReason">Reason <span class="neg">*</span></label>
        <textarea id="edReason" rows="2" maxlength="300" placeholder="e.g. Forgot to check out — confirmed with the employee">${esc(st.reason)}</textarea>
        ${st.preview ? `
          <div class="ed-prev">
            <div class="sub-h">What will change</div>
            <ul class="ed-lines">${st.preview.lines.map(l => `<li>${esc(l)}</li>`).join("")}</ul>
            <div class="bal">
              <div><span>Now</span><b>${sumTxt(st.preview.before)}</b></div>
              <div class="hl"><span>After saving</span><b>${sumTxt(st.preview.after)}</b></div>
            </div>
            ${st.preview.issues && st.preview.issues.length ? `<div class="warn-note">⚠️ ${st.preview.issues.map(esc).join("<br>")}</div>` : ""}
          </div><div class="ed-dm">${dmBlockHtml(st, st.preview)}</div>` : ""}
        ${st.msg ? `<div class="notice"><span class="dot"></span>${esc(st.msg)}</div>` : ""}
        <div class="ed-acts">
          <button type="button" class="mini-btn" id="edPrev" ${n && !st.busy ? "" : "disabled"}>${st.busy === "preview" ? `<span class="spinner"></span>Checking…` : `Preview${n ? " (" + n + ")" : ""}`}</button>
          <button type="button" class="primary" id="edSave" ${st.busy ? "disabled" : ""}>${st.busy === "save" ? `<span class="spinner"></span>Saving & recalculating…` : st.notify === false || (st.preview && st.preview.dmPreview && !st.preview.dmPreview.to.length) ? "Save (no message)" : "Save & notify employee"}</button>
        </div>
        ${st.busy === "save" ? `<p class="pnote">This takes about half a minute — the whole sheet is recalculated.</p>` : n ? `<p class="pnote ed-hint">${!st.preview ? "Save first shows you the new numbers." : st.reason.trim().length < 3 ? "Write the reason above to save." : "Ready — press Save."}</p>` : ""}
      </div>`;
    const changed = () => { st.preview = null; st.msg = ""; st.done = null; st.dmText = null; render(); };
    const edDm = box.querySelector(".ed-dm"); if(edDm) wireDm(edDm, st, render);
    const x = box.querySelector("#edX"); if(x) x.onclick = () => edClose(box);
    box.querySelectorAll(".ed-flag[data-act]").forEach(b => b.onclick = () => actForm(box.querySelector("#edActBox"), {
      act: () => b.dataset.act, day: () => day, ids: () => [id],
      hint: a => a === "late_on" ? "On this day the start time is 12:00, and every minute late (up to 1 hour) is counted as work. It does not use the 3 late reliefs of the month." : a === "leave_add" ? "1 paid leave is taken from this year's balance. The employee gets a Slack DM." : "",
      onSaved: r => { if(adminSess){ adminSess.sig = ""; adminSess.keepEdit = { where: opt.embedded ? "page" : "day", id, day, done: (ACT_TXT[r.act] || r.act).replace(/^\S+\s/, "") + " — saved." + (r.dms && r.dms.length ? " Slack DM sent." : "") }; refreshAdmin(); } } }));
    box.querySelectorAll(".ed-row[data-i]").forEach(row => {
      const r = st.rows[+row.dataset.i];
      row.querySelector(".ed-type").onchange = e => { r.nType = e.target.value; r.reset = false; changed(); };
      row.querySelector(".ed-time").onchange = e => { r.nTime = e.target.value; r.reset = false; changed(); };
      const rb = row.querySelector(".ed-reset"); if(rb) rb.onclick = () => { r.reset = !r.reset; r.nType = r.type; r.nTime = edTo24(r.time); changed(); };
    });
    box.querySelectorAll(".ed-row[data-j]").forEach(row => {
      const a = st.adds[+row.dataset.j];
      row.querySelector(".ed-atype").onchange = e => { a.type = e.target.value; changed(); };
      row.querySelector(".ed-atime").onchange = e => { a.time = e.target.value; changed(); };
      row.querySelector(".ed-adel").onclick = () => { st.adds.splice(+row.dataset.j, 1); changed(); };
    });
    box.querySelectorAll(".ed-quick [data-q]").forEach(b => b.onclick = () => {
      const q = b.dataset.q;
      if(q === "half"){ const o = lastOut(); if(o) o.set("OUT_HALFDAY"); else return; }
      else st.adds.push({ type: q === "in" ? "IN" : q === "brk" ? "OUT_BREAK" : "OUT_END", time: "" });
      changed();
      if(q !== "half"){ const inp = box.querySelector(`.ed-row[data-j="${st.adds.length - 1}"] .ed-atime`); if(inp) setTimeout(() => tpOpen(inp), 30); }
    });
    const ta = box.querySelector("#edReason");
    ta.oninput = () => { st.reason = ta.value; edDirty = true; const h = box.querySelector(".ed-hint"); if(h && st.preview) h.textContent = st.reason.trim().length < 3 ? "Write the reason above to save." : "Ready — press Save."; };
    const preview = async () => {
      st.busy = "preview"; st.msg = ""; render();
      const r = await api({ action: "adminEdit", preview: true, user: adminSess.user, pass: adminSess.pass, id, day, ops: ops(), reason: st.reason }, 60000);
      st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not check. Try again."; st.preview = null; }
      else st.preview = r;
      render();
      return !!(r && r.ok);
    };
    box.querySelector("#edPrev").onclick = preview;
    box.querySelector("#edSave").onclick = async () => {
      if(!ops().length){ st.msg = "Nothing is changed yet — add or change an entry first."; render(); return; }
      if(st.reason.trim().length < 3){ st.msg = "Write the reason first (a few words), then press Save."; render(); box.querySelector("#edReason").focus(); return; }
      if(!st.preview){ if(await preview()){ const h = box.querySelector(".ed-hint"); if(h) h.textContent = "👆 Check the new numbers above, then press Save again."; } return; }
      st.busy = "save"; st.msg = ""; render();
      const r = await api({ action: "adminEdit", user: adminSess.user, pass: adminSess.pass, id, day, ops: ops(), reason: st.reason.trim(), ...dmBody(st) }, 150000);
      st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not save — the connection timed out. Open the day again to check whether it was saved."; render(); return; }
      const s = r.saved || r.after;
      st.done = `${s ? "Now: " + s.status + ", worked " + fmtMin(s.work) + (s.final ? (s.ot ? ", +" + fmtMin(s.ot) : s.short ? ", short " + fmtMin(s.short) : "") : "") + ". " : ""}${r.dm ? id + " got a Slack DM." : "No DM was sent (no Slack ID)."}`;
      const again = await api({ action: "adminDay", user: adminSess.user, pass: adminSess.pass, id, day });
      if(again && again.ok) load(again);
      st.adds = []; st.reason = ""; st.preview = null;
      render();
      if(opt.embedded) edLoadLog();
      if(adminSess){ adminSess.sig = ""; adminSess.keepEdit = { where: opt.embedded ? "page" : "day", id, day, done: st.done }; refreshAdmin(); }
    };
  };
  render();
}
function edClose(box){
  edDirty = false;
  const wrap = box.previousElementSibling;
  box.innerHTML = "";
  if(wrap) wrap.hidden = false;
}

/* ---------- Din ke options (exam relief / leave) + kai log ek sath ---------- */
const ACT_TXT = { late_on: "🎓 Exam / approved late — relief up to 1h", late_off: "Remove exam / approved late", leave_add: "🌴 Add leave", leave_remove: "Remove leave", holiday_add: "🎉 Holiday for everyone", holiday_remove: "Remove holiday" };
const actSum = (p, act) => {
  if(!p) return "";
  if(/^leave/.test(act)) return `Leaves left <b>${p.leftBefore ?? "—"}</b> → <b>${p.leftSaved ?? p.leftAfter ?? "—"}</b>`;
  const f = x => !x ? "No record" : `${esc(x.status)}${x.final ? (x.ot ? ` · <b class="pos">+${fmtMin(x.ot)}</b>` : x.short ? ` · <b class="neg">short ${fmtMin(x.short)}</b>` : " · complete") : ""}${x.lateRelief ? ` · late relief ${fmtMin(x.lateRelief)}` : ""}`;
  return `${f(p.before)} → ${f(p.saved || p.after)}`;
};
/* ek chhota form: reason + Preview + Save, kisi bhi day-act ke liye */
function actForm(box, cfg){
  const st = { reason: "", preview: null, busy: false, msg: "", done: null };
  const body = () => ({ action: "adminDayAct", user: adminSess.user, pass: adminSess.pass, act: cfg.act(), day: cfg.day(), ids: cfg.ids(), reason: st.reason.trim() });
  const render = () => {
    const a = cfg.act();
    box.innerHTML = `
      <div class="act-form">
        <b>${esc(ACT_TXT[a] || a)}</b>${cfg.hint ? `<p class="pnote">${cfg.hint(a)}</p>` : ""}
        <textarea rows="2" maxlength="300" class="act-reason" placeholder="Reason (required) — e.g. University exam">${esc(st.reason)}</textarea>
        ${st.preview ? `<div class="bal act-prev">
          ${st.preview.ids.map(id => `<div><span>${esc(id)}</span><b>${actSum(st.preview.people[id], a) || "✓"}</b></div>`).join("")}
          ${Object.keys(st.preview.skipped || {}).map(id => `<div class="muted"><span>${esc(id)}</span><b>skipped — ${esc(st.preview.skipped[id])}</b></div>`).join("")}
          ${st.preview.note ? `<div><span>${esc(st.preview.note)}</span><b></b></div>` : ""}</div>${dmBlockHtml(st, st.preview)}` : ""}
        ${st.done ? `<div class="ok-note">✅ ${esc(st.done)}</div>` : ""}
        ${st.msg ? `<div class="notice"><span class="dot"></span>${esc(st.msg)}</div>` : ""}
        <div class="ed-acts">
          <button type="button" class="mini-btn ghost act-x">Cancel</button>
          <button type="button" class="mini-btn act-p" ${st.busy ? "disabled" : ""}>${st.busy === "p" ? `<span class="spinner"></span>Checking…` : "Preview"}</button>
          <button type="button" class="primary act-s" ${st.busy ? "disabled" : ""}>${st.busy === "s" ? `<span class="spinner"></span>Saving & recalculating…` : st.preview && st.preview.dmPreview && st.preview.dmPreview.to.length && st.notify !== false ? "Save & notify" : "Save"}</button>
        </div>
      </div>`;
    const ta = box.querySelector(".act-reason");
    ta.oninput = () => { st.reason = ta.value; };
    wireDm(box, st, render);
    box.querySelector(".act-x").onclick = () => { box.innerHTML = ""; edDirty = false; if(cfg.onCancel) cfg.onCancel(); };
    const preview = async () => {
      if(!cfg.ids().length && !/^holiday/.test(cfg.act())){ st.msg = "Choose at least one employee."; render(); return false; }
      st.busy = "p"; st.msg = ""; render();
      const r = await api({ ...body(), preview: true }, 60000); st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not check."; st.preview = null; } else st.preview = r;
      render();
      return !!(r && r.ok);
    };
    box.querySelector(".act-p").onclick = preview;
    box.querySelector(".act-s").onclick = async () => {
      if(st.reason.trim().length < 3){ st.msg = "Write the reason first (a few words), then press Save."; render(); box.querySelector(".act-reason").focus(); return; }
      if(!st.preview){ if(await preview()) { st.msg = "👆 Check the result above, then press Save again."; render(); } return; }
      st.busy = "s"; st.msg = ""; render();
      const r = await api({ ...body(), ...dmBody(st) }, 150000); st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not save — open the day again to check."; render(); return; }
      st.preview = r; st.done = `Saved for ${r.ids.join(", ")}.${r.dms && r.dms.length ? " Slack DM sent to " + r.dms.join(", ") + "." : ""}`;
      render(); edDirty = false;
      if(cfg.onSaved) cfg.onSaved(r);
    };
    edDirty = true;
  };
  render();
}

function edFlagsHtml(info){
  const f = info.flags || {};
  return `<div class="ed-flags">
    ${f.holiday ? `<span class="tag">🎉 Holiday: ${esc(f.holiday)}</span>` : ""}
    <button type="button" class="ed-flag${f.late ? " on" : ""}" data-act="${f.late ? "late_off" : "late_on"}">🎓 Exam / approved late${f.late ? " · ON" : ""}</button>
    <button type="button" class="ed-flag${f.leave ? " on" : ""}" data-act="${f.leave ? "leave_remove" : "leave_add"}">🌴 Leave${f.leave ? " · ON" : ""}</button>
  </div>`;
}

/* =========================================================
   DUTY TIMING — har employee ka start time, ek date se aage
   (server: adminDuty — list / set / remove, pehle preview)
   ========================================================= */
const dutyState = { list: null, open: null, msg: null, tok: 0 };
const t12 = hm => { if(!hm) return "—"; const [h, m] = hm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const tPlus = (hm, n) => { const [h, m] = hm.split(":").map(Number); const t = h * 60 + m + n; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
const dShort = d => { const p = parseDate(d); return p ? p.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : d; };

async function dutyPage(box){
  if(!box) return;
  if(!adminSess){ setTimeout(() => { if($("ahDuty") === box) dutyPage(box); }, 300); return; }   // login abhi poora nahi hua
  const tok = ++dutyState.tok;
  const draw = () => { if(tok === dutyState.tok && $("ahDuty") === box) dutyDraw(box); };
  if(dutyState.list) draw();
  else box.innerHTML = `<div class="sub-h">Duty timing</div><div class="list"><p class="empty-note"><span class="spinner"></span> Loading…</p></div>`;
  if(dutyState.open) return;                                       // form khula hai: list baad mein
  const [r, tr] = await Promise.all([api({ action: "adminDuty", op: "list", user: adminSess.user, pass: adminSess.pass }),
    api({ action: "adminTrip", op: "list", user: adminSess.user, pass: adminSess.pass })]);
  if(tr && tr.ok) tripState.data = tr;
  if(tok !== dutyState.tok || dutyState.open) return;
  if(!r || !r.ok){ if(!dutyState.list) box.innerHTML = `<div class="sub-h">Duty timing</div><div class="list"><p class="empty-note">${esc((r && r.error) || "Could not load the timings.")}</p></div>`; return; }
  dutyState.list = r; draw();
}
function dutyDraw(box){
  const L = dutyState.list, g = L.grace || 10;
  const row = (p, i) => {
    const open = dutyState.open && dutyState.open.id === p.id, D = p.id === "Office" ? L.std : L.def;
    return `
    <div class="dt-row${open ? " open" : ""}" style="animation-delay:${Math.min(i, 12) * 30}ms">
      <div class="dt-main">
        <span class="avatar${p.id === "Office" ? " dt-oav" : ""}">${p.id === "Office" ? HXI.duty : esc(initials(p.id))}</span>
        <div class="dt-who"><b>${p.id === "Office" ? "Office timing" : esc(p.id)}</b><small class="dt-src${/^(Office default|Standard)$/.test(p.source) ? "" : " own"}">${p.id === "Office" ? "Everyone without an own timing" + (p.source === "Standard" ? "" : " · " + esc(p.source.toLowerCase())) : esc(p.source === "Office default" ? "Office timing" : p.source)}</small></div>
        <div class="dt-t"><small>Mon – Thu</small><b>${t12(p.wk)}</b><i>late after ${t12(tPlus(p.wk, g))}</i></div>
        <div class="dt-t"><small>Fri &amp; Sat</small><b>${t12(p.fs)}</b><i>late after ${t12(tPlus(p.fs, g))}</i></div>
        <button type="button" class="mini-btn dt-chg" data-id="${esc(p.id)}" ${open ? "hidden" : ""}>Change</button>
      </div>
      ${p.upcoming.map(u => `
        <div class="dt-up"><span class="tag">From ${esc(dShort(u.from))}</span>
          <span>Mon–Thu <b>${t12(u.wk || D.wk)}</b> · Fri &amp; Sat <b>${t12(u.fs || D.fs)}</b>${u.reason ? ` · <em>${esc(u.reason)}</em>` : ""}</span>
          <button type="button" class="mini-btn ghost dt-rm" data-id="${esc(p.id)}" data-row="${u.row}" data-from="${esc(u.from)}">Cancel this</button></div>`).join("")}
      ${p.history.length ? `<details class="dt-hist"><summary>History</summary>${p.history.map(h => `<div>From <b>${esc(dShort(h.from))}</b>: Mon–Thu ${t12(h.wk || D.wk)} · Fri &amp; Sat ${t12(h.fs || D.fs)}${h.reason ? ` · <em>${esc(h.reason)}</em>` : ""}</div>`).join("")}</details>` : ""}
      ${open ? `<div class="dt-formbox"></div>` : ""}
    </div>`;
  };
  box.innerHTML = `
    <div class="sub-h">Duty timing</div>
    <p class="pnote dt-intro">Late = more than ${g} minutes after the start time. A new timing starts from the date you choose — days before it keep the old timing.
      Change the <b>office timing</b> for everyone, or give one person an own timing below.</p>
    ${dutyState.msg && Date.now() < dutyState.msgUntil ? `<div class="ok-note">✅ ${esc(dutyState.msg)}</div>` : ""}
    <div class="dt-list dt-office">${row(L.office, 0)}</div>
    <div class="sub-h trip-h">🧳 Trips &amp; off days <button type="button" class="mini-btn" id="tripNew" ${tripState.open ? "hidden" : ""}>+ Plan a trip</button></div>
    <div id="tripBox"></div>
    <div class="sub-h">Employees</div>
    <div class="dt-list">${L.people.map((p, i) => row(p, i + 1)).join("")}</div>`;
  box.querySelectorAll(".dt-chg").forEach(b => b.onclick = () => {
    const p = b.dataset.id === "Office" ? L.office : L.people.find(x => x.id === b.dataset.id);
    // form mein wohi jo asal mein set hai: khaali = office (ya standard) timing par chalta hai
    const cur = /^Set from/.test(p.source) && p.history[0] ? p.history[0] : /^Employees tab/.test(p.source) ? p : { wk: "", fs: "" };
    dutyState.open = { op: "set", id: p.id, wk: cur.wk || "", fs: cur.fs || "" }; dutyDraw(box);
  });
  box.querySelectorAll(".dt-rm").forEach(b => b.onclick = () => { dutyState.open = { op: "remove", id: b.dataset.id, row: +b.dataset.row, from: b.dataset.from }; dutyDraw(box); });
  const fb = box.querySelector(".dt-formbox");
  if(fb) dutyForm(fb, box);
  tripDraw(box);
}
function dutyForm(fb, box){
  const o = dutyState.open, L = dutyState.list, g = L.grace || 10;
  const office = o.id === "Office", who = office ? "everyone" : o.id;
  const dflt = office ? L.std : L.def, dWord = office ? "standard" : "office timing";
  const tomorrow = ymd(addDays(parseDate(L.today), 1));
  const st = o.st || (o.st = { from: o.op === "set" ? tomorrow : o.from, wk: o.wk || "", fs: o.fs || "", reason: "", preview: null, busy: false, msg: "" });
  const body = () => ({ action: "adminDuty", op: o.op, user: adminSess.user, pass: adminSess.pass, id: o.id, from: st.from, wk: st.wk, fs: st.fs, row: o.row, reason: st.reason.trim() });
  const close = () => { dutyState.open = null; edDirty = false; dutyDraw(box); };
  const render = () => {
    const P = st.preview, isSet = o.op === "set";
    fb.innerHTML = `
      <div class="dt-form">
        <b>${isSet ? (office ? "New office timing (everyone without an own timing)" : `New duty timing for ${esc(o.id)}`) : `Cancel the change from ${esc(dShort(o.from))}${office ? " (office timing)" : " for " + esc(o.id)}`}</b>
        ${isSet ? `
        <div class="dt-fields">
          <label><small>Starts from</small><input type="date" class="dt-from" value="${esc(st.from)}"></label>
          <label><small>Mon – Thu start</small><input type="time" class="dt-wk" data-empty="${esc(dWord)} ${t12(dflt.wk)}" data-def="${dflt.wk}" data-quick="1" value="${esc(st.wk)}"><i>${st.wk ? "late after " + t12(tPlus(st.wk, g)) : "empty = " + dWord + " (" + t12(dflt.wk) + ")"}</i></label>
          <label><small>Fri &amp; Sat start</small><input type="time" class="dt-fs" data-empty="${esc(dWord)} ${t12(dflt.fs)}" data-def="${dflt.fs}" data-quick="1" value="${esc(st.fs)}"><i>${st.fs ? "late after " + t12(tPlus(st.fs, g)) : "empty = " + dWord + " (" + t12(dflt.fs) + ")"}</i></label>
        </div>
        <div class="dt-quick"><button type="button" class="chipbtn dt-def">${office ? `Back to standard (${t12(L.std.wk)} / ${t12(L.std.fs)})` : "Follow the office timing"}</button>${st.from < L.today ? `<span class="warn-inline">⚠️ Past date — those days will be recalculated.</span>` : st.from === L.today ? `<span class="warn-inline">Today is recalculated with the new timing.</span>` : ""}</div>` : ""}
        <textarea rows="2" maxlength="300" class="dt-reason" placeholder="Reason (required) — e.g. University classes in the morning">${esc(st.reason)}</textarea>
        ${P ? `<div class="bal act-prev">
            <div><span>Now (${esc(P.before.source)})</span><b>Mon–Thu ${t12(P.before.wk)} · Fri &amp; Sat ${t12(P.before.fs)}</b></div>
            <div class="hl"><span>From ${esc(dShort(P.from))}</span><b>Mon–Thu ${t12(P.after.wk)} · Fri &amp; Sat ${t12(P.after.fs)}</b></div>
            ${office ? `<div><span>Applies to</span><b>${esc(P.affected.join(", ") || "nobody")}</b></div>${P.own.length ? `<div><span>Not changed (own timing)</span><b>${esc(P.own.join(", "))}</b></div>` : ""}` : ""}
            ${P.changedCount ? P.changed.map(c => `<div><span>${office ? esc(c.id) + " · " : ""}${esc(dShort(c.day))}</span><b>${dutyDayTxt(c.before)} → ${dutyDayTxt(c.after)}</b></div>`).join("") : `<div><span>Past days</span><b>no change</b></div>`}
          </div>
          ${P.later && P.later.length ? `<div class="warn-note">A later change (from ${esc(P.later.join(", "))}) still applies after that date.</div>` : ""}${dmBlockHtml(st, P)}` : ""}
        ${st.msg ? `<div class="notice"><span class="dot"></span>${esc(st.msg)}</div>` : ""}
        <div class="ed-acts">
          <button type="button" class="mini-btn ghost dt-x">Close</button>
          <button type="button" class="mini-btn dt-p" ${st.busy ? "disabled" : ""}>${st.busy === "p" ? `<span class="spinner"></span>Checking…` : "Preview"}</button>
          <button type="button" class="primary dt-s" ${st.busy ? "disabled" : ""}>${st.busy === "s" ? `<span class="spinner"></span>Saving…` : P && P.dmPreview && (!P.dmPreview.to.length || st.notify === false) ? "Save (no message)" : "Save & notify " + esc(office ? "team" : o.id)}</button>
        </div>
        ${st.busy === "s" && P && P.changedCount ? `<p class="pnote">Recalculating ${P.changedCount} day(s) — about half a minute.</p>` : st.busy === "s" ? `<p class="pnote">Saving…</p>` : `<p class="pnote dt-hint">${!P ? "Save first shows you exactly what changes." : st.reason.trim().length < 3 ? "Write the reason above to save." : "Ready — press Save."}</p>`}
      </div>`;
    edDirty = true;
    const changed = () => { st.preview = null; st.msg = ""; st.dmText = null; render(); };
    const q = c => fb.querySelector(c);
    wireDm(fb, st, render);
    if(isSet){
      q(".dt-from").onchange = e => { st.from = e.target.value; changed(); };
      q(".dt-wk").onchange = e => { st.wk = e.target.value; changed(); };
      q(".dt-fs").onchange = e => { st.fs = e.target.value; changed(); };
      q(".dt-def").onclick = () => { st.wk = ""; st.fs = ""; changed(); };
    }
    const ta = q(".dt-reason");
    ta.oninput = () => { st.reason = ta.value; if(st.msg && st.reason.trim().length >= 3 && /reason/i.test(st.msg)){ st.msg = ""; const n = fb.querySelector(".notice"); if(n) n.remove(); } };
    q(".dt-x").onclick = close;
    const preview = async () => {
      if(isSet && !st.from){ st.msg = "Choose the date the new timing starts from."; render(); return false; }
      st.busy = "p"; st.msg = ""; render();
      const r = await api({ ...body(), preview: true }, 60000); st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not check. Try again."; st.preview = null; } else st.preview = r;
      render();
      return !!(r && r.ok);
    };
    q(".dt-p").onclick = preview;
    q(".dt-s").onclick = async () => {
      if(st.reason.trim().length < 3){ st.msg = "Write the reason first (a few words), then press Save."; render(); fb.querySelector(".dt-reason").focus(); return; }
      if(!st.preview){ if(await preview()){ st.msg = ""; const h = fb.querySelector(".pnote.dt-hint"); if(h) h.textContent = "👆 Check the changes above, then press Save again."; } return; }
      st.busy = "s"; st.msg = ""; render();
      const r = await api({ ...body(), ...dmBody(st) }, 150000); st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not save — the connection timed out. Refresh the page to check whether it was saved."; render(); return; }
      if(r.people) dutyState.list = { ...dutyState.list, people: r.people, office: r.office, def: r.def, today: r.today };
      dutyState.msg = `${office ? "Office timing" : o.id}: ${o.op === "set" ? "new timing from " + dShort(r.from) : "change from " + dShort(r.from) + " cancelled"} — Mon–Thu ${t12(r.after.wk)}, Fri & Sat ${t12(r.after.fs)}.`
        + (r.changedCount ? ` ${r.changedCount} day(s) recalculated.` : "")
        + (r.dms && r.dms.length ? ` Slack DM sent to ${r.dms.join(", ")}.` : office && !(r.affected || []).length ? "" : " No DM was sent (no Slack ID).");
      dutyState.msgUntil = Date.now() + 20000;
      dutyState.open = null; edDirty = false;
      dutyDraw(box);
      if(r.changedCount && adminSess){ adminSess.sig = ""; refreshAdmin(); }
    };
  };
  render();
}
const dutyDayTxt = x => !x ? "No record" : `${esc(x.status)}${x.final ? (x.ot ? ` · <b class="pos">+${fmtMin(x.ot)}</b>` : x.short ? ` · <b class="neg">short ${fmtMin(x.short)}</b>` : "") : ""}${x.late === "Y" ? " · late" : x.late ? ` · late (${esc(x.late.toLowerCase())})` : ""}${x.lateRelief ? ` · relief ${fmtMin(x.lateRelief)}` : ""}`;

/* =========================================================
   TIME PICKER — ghari wala (clock dial). Har input[type=time] khud isi se badal jata hai
   (asal input chhupa rehta hai; value "HH:MM" + "change" event wese hi)
   ========================================================= */
const tpFmt = v => { if(!v) return ""; const [h, m] = v.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const TP_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
function tpEnhance(root){
  (root || document).querySelectorAll('input[type="time"]:not([data-tp])').forEach(inp => {
    inp.dataset.tp = "1";
    const b = document.createElement("button");
    b.type = "button"; b.className = "tp-btn" + (inp.className ? " " + inp.className.split(" ").map(c => "tp-for-" + c).join(" ") : "");
    const paint = () => { b.innerHTML = `${TP_ICON}<span>${inp.value ? tpFmt(inp.value) : `<em>${esc(inp.dataset.empty || "Set time")}</em>`}</span>`; b.disabled = inp.disabled; };
    paint();
    b.onclick = () => tpOpen(inp);
    inp.classList.add("tp-hidden"); inp.tabIndex = -1;
    inp.after(b);
    inp._tpPaint = paint;
  });
}
function tpOpen(inp){
  if(!inp || inp.disabled) return;
  tpClose();
  let [h, m] = (inp.value || inp.dataset.def || "x").split(":").map(Number);
  if(isNaN(h)){ const d = new Date(Date.now() + ATT.TZ_OFFSET * 60000); h = d.getUTCHours(); m = Math.round(d.getUTCMinutes() / 5) * 5 % 60; }
  if(isNaN(m)) m = 0;
  let mode = "h";
  const quick = inp.dataset.quick ? ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"] : null;
  const wrap = document.createElement("div");
  wrap.className = "tp-layer";
  wrap.innerHTML = `<div class="tp-back"></div><div class="tp-pop" role="dialog" aria-label="Choose a time">
      <div class="tp-head">
        <button type="button" class="tp-seg tp-h"></button><b>:</b><button type="button" class="tp-seg tp-m"></button>
        <div class="tp-step"><button type="button" data-d="1" aria-label="One minute later">▲</button><button type="button" data-d="-1" aria-label="One minute earlier">▼</button></div>
        <div class="tp-ampm"><button type="button" data-p="am">AM</button><button type="button" data-p="pm">PM</button></div>
      </div>
      <div class="tp-dial"><svg viewBox="0 0 240 240"><defs><linearGradient id="tpg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#4fe3b0"/><stop offset="1" stop-color="#7b6bff"/></linearGradient></defs>
        <circle cx="120" cy="120" r="114" class="tp-face"/><g class="tp-ticks"></g><line class="tp-hand" x1="120" y1="120" x2="120" y2="30"/><circle cx="120" cy="120" r="5" class="tp-pin"/><circle class="tp-knob" r="19" cx="120" cy="30"/><g class="tp-nums"></g></svg></div>
      <p class="tp-tip"></p>
      ${quick ? `<div class="tp-quick">${quick.map(q => `<button type="button" data-q="${q}">${tpFmt(q).replace(":00", "")}</button>`).join("")}</div>` : ""}
      ${inp.dataset.empty ? `<button type="button" class="tp-clear">↺ Use ${esc(inp.dataset.empty)}</button>` : ""}
      <div class="tp-foot"><button type="button" class="tp-cancel">Cancel</button><button type="button" class="tp-ok">Set</button></div>
    </div>`;
  document.body.appendChild(wrap);
  const pop = wrap.querySelector(".tp-pop"), svg = wrap.querySelector("svg"), q = c => wrap.querySelector(c);
  const draw = () => {
    const h12 = h % 12 || 12;
    q(".tp-h").textContent = String(h12).padStart(2, "0"); q(".tp-m").textContent = String(m).padStart(2, "0");
    q(".tp-h").classList.toggle("on", mode === "h"); q(".tp-m").classList.toggle("on", mode === "m");
    q('[data-p="am"]').classList.toggle("on", h < 12); q('[data-p="pm"]').classList.toggle("on", h >= 12);
    q(".tp-tip").textContent = mode === "h" ? "Pick the hour" : "Pick the minutes — drag for any minute";
    const nums = mode === "h" ? [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
    const sel = mode === "h" ? h12 : m;
    q(".tp-nums").innerHTML = nums.map((n, i) => { const a = i * 30 * Math.PI / 180, x = 120 + 90 * Math.sin(a), y = 120 - 90 * Math.cos(a);
      return `<text x="${x.toFixed(1)}" y="${(y + 5).toFixed(1)}" class="${n === sel ? "on" : ""}">${mode === "h" ? n : String(n).padStart(2, "0")}</text>`; }).join("");
    q(".tp-ticks").innerHTML = mode === "m" ? Array.from({ length: 60 }, (_, i) => { if(i % 5 === 0) return ""; const a = i * 6 * Math.PI / 180; return `<circle cx="${(120 + 108 * Math.sin(a)).toFixed(1)}" cy="${(120 - 108 * Math.cos(a)).toFixed(1)}" r="1.3"/>`; }).join("") : "";
    const ang = (mode === "h" ? h12 * 30 : m * 6) * Math.PI / 180, kx = 120 + 90 * Math.sin(ang), ky = 120 - 90 * Math.cos(ang);
    q(".tp-hand").setAttribute("x2", kx.toFixed(1)); q(".tp-hand").setAttribute("y2", ky.toFixed(1));
    q(".tp-knob").setAttribute("cx", kx.toFixed(1)); q(".tp-knob").setAttribute("cy", ky.toFixed(1));
    q(".tp-knob").classList.toggle("dot", mode === "m" && m % 5 !== 0);
    q(".tp-ok").textContent = "Set " + tpFmt(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
  };
  const fromPoint = e => {
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
    let a = Math.atan2(x, -y) * 180 / Math.PI; if(a < 0) a += 360;
    if(mode === "h"){ let v = Math.round(a / 30) % 12; if(v === 0) v = 12;
      const pm = inp.dataset.quick ? (v === 12 || v < 6) : h >= 12;            // duty start: 6–11 = AM, 12–5 = PM (khud)
      h = (v % 12) + (pm ? 12 : 0); }
    else m = Math.round(a / 6) % 60;
    draw();
  };
  let dragging = false;
  svg.addEventListener("pointerdown", e => { dragging = true; svg.setPointerCapture(e.pointerId); fromPoint(e); e.preventDefault(); });
  svg.addEventListener("pointermove", e => { if(dragging) fromPoint(e); });
  svg.addEventListener("pointerup", () => { if(!dragging) return; dragging = false; if(mode === "h"){ mode = "m"; setTimeout(draw, 120); } });
  q(".tp-h").onclick = () => { mode = "h"; draw(); };
  q(".tp-m").onclick = () => { mode = "m"; draw(); };
  q('[data-p="am"]').onclick = () => { if(h >= 12) h -= 12; draw(); };
  q('[data-p="pm"]').onclick = () => { if(h < 12) h += 12; draw(); };
  wrap.querySelectorAll(".tp-step button").forEach(b => b.onclick = () => { let t = h * 60 + m + Number(b.dataset.d); t = (t + 1440) % 1440; h = Math.floor(t / 60); m = t % 60; mode = "m"; draw(); });
  wrap.querySelectorAll(".tp-quick [data-q]").forEach(b => b.onclick = () => { [h, m] = b.dataset.q.split(":").map(Number); commit(); });
  const commit = v => {
    inp.value = v === "" ? "" : `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    tpClose(); if(inp._tpPaint) inp._tpPaint();
    inp.dispatchEvent(new Event("input", { bubbles: true })); inp.dispatchEvent(new Event("change", { bubbles: true }));
  };
  q(".tp-ok").onclick = () => commit();
  q(".tp-cancel").onclick = tpClose; q(".tp-back").onclick = tpClose;
  const cl = q(".tp-clear"); if(cl) cl.onclick = () => commit("");
  wrap._key = e => { if(e.key === "Escape") tpClose(); if(e.key === "Enter") commit(); };
  document.addEventListener("keydown", wrap._key);
  // jagah: desktop par field ke neeche, phone par neeche se sheet
  const btn = inp.nextElementSibling && inp.nextElementSibling.classList.contains("tp-btn") ? inp.nextElementSibling : inp;
  draw();
  if(window.innerWidth > 600 && window.innerHeight > 560){
    const r = btn.getBoundingClientRect(), pw = 300, ph = pop.offsetHeight || 520, H = window.innerHeight;
    let left = Math.min(Math.max(8, r.left), window.innerWidth - pw - 8), top = r.bottom + 8;
    if(top + ph > H - 8) top = r.top - ph - 8 >= 8 ? r.top - ph - 8 : Math.max(8, H - ph - 8);   // neeche jagah nahi: upar, warna screen ke andar
    pop.style.left = left + "px"; pop.style.top = top + "px";
  } else wrap.classList.add("sheet");
  requestAnimationFrame(() => wrap.classList.add("in"));
}
function tpClose(){ document.querySelectorAll(".tp-layer").forEach(w => { if(w._key) document.removeEventListener("keydown", w._key); w.remove(); }); }
new MutationObserver(() => tpEnhance(document)).observe(document.documentElement, { childList: true, subtree: true });

/* =========================================================
   TRIPS & OFF DAYS — kuch ya sab log, from–to. Leave nahi katti, koi reminder nahi
   (server: adminTrip — list / add / remove, pehle preview)
   ========================================================= */
const tripState = { data: null, open: null, msg: "", msgUntil: 0 };
const tripRange = t => t.from === t.to ? dShort(t.from) : `${dShort(t.from)} – ${dShort(t.to)}`;
function tripDraw(box){
  const el = box.querySelector("#tripBox"); if(!el) return;
  const D = tripState.data, today = (D && D.today) || (dutyState.list && dutyState.list.today) || "";
  const nb = box.querySelector("#tripNew");
  if(nb) nb.onclick = () => { tripState.open = { op: "add" }; tripDraw(box); nb.hidden = true; };
  const items = D ? D.trips : null;
  el.innerHTML = `
    ${tripState.msg && Date.now() < tripState.msgUntil ? `<div class="ok-note">✅ ${esc(tripState.msg)}</div>` : ""}
    ${tripState.open && tripState.open.op === "add" ? `<div class="trip-formbox"></div>` : ""}
    <div class="trip-list">${!items ? `<p class="empty-note"><span class="spinner"></span> Loading…</p>`
      : !items.length ? `<p class="empty-note">No trips planned. Press “+ Plan a trip” — on those days nobody needs to check in, no leave is cut and the bot sends no reminders.</p>`
      : items.map((t, i) => {
        const st = t.to < today ? "done" : t.from > today ? "up" : "now";
        const open = tripState.open && tripState.open.op === "remove" && tripState.open.row === t.row;
        return `<div class="trip-row ${st}${open ? " open" : ""}" style="animation-delay:${Math.min(i, 10) * 30}ms">
          <div class="trip-main">
            <span class="trip-ic">🧳</span>
            <div class="trip-who"><b>${esc(t.title)}</b><small>${esc(tripRange(t))} · ${t.all ? "Everyone" : esc(t.people.join(", "))}${t.note ? " · " + esc(t.note) : ""}</small></div>
            <span class="badge ${st === "now" ? "ok" : st === "up" ? "info" : "neutral"}">${st === "now" ? "On trip now" : st === "up" ? "Upcoming" : "Done"}</span>
            ${open ? "" : `<button type="button" class="mini-btn ghost trip-rm" data-row="${t.row}">Cancel trip</button>`}
          </div>
          ${open ? `<div class="trip-formbox"></div>` : ""}
        </div>`; }).join("")}</div>`;
  el.querySelectorAll(".trip-rm").forEach(b => b.onclick = () => { tripState.open = { op: "remove", row: +b.dataset.row }; tripDraw(box); });
  const fb = el.querySelector(".trip-formbox");
  if(fb) tripForm(fb, box);
}
function tripForm(fb, box){
  const o = tripState.open, D = tripState.data || { team: [], trips: [], today: "" };
  const isAdd = o.op === "add", t = isAdd ? null : D.trips.find(x => x.row === o.row);
  if(!isAdd && !t){ tripState.open = null; return; }
  const tomorrow = D.today ? ymd(addDays(parseDate(D.today), 1)) : "";
  const st = o.st || (o.st = { title: "", from: tomorrow, to: tomorrow, all: true, people: [], reason: "", preview: null, busy: false, msg: "" });
  const body = () => isAdd
    ? { action: "adminTrip", op: "add", user: adminSess.user, pass: adminSess.pass, title: st.title.trim(), from: st.from, to: st.to, all: st.all, people: st.people, reason: st.reason.trim() }
    : { action: "adminTrip", op: "remove", user: adminSess.user, pass: adminSess.pass, row: t.row, reason: st.reason.trim() };
  const close = () => { tripState.open = null; edDirty = false; const nb = box.querySelector("#tripNew"); if(nb) nb.hidden = false; tripDraw(box); };
  const render = () => {
    const P = st.preview;
    fb.innerHTML = `<div class="dt-form trip-form">
      <b>${isAdd ? "Plan a trip / off days" : `Cancel “${esc(t.title)}” (${esc(tripRange(t))})`}</b>
      ${isAdd ? `
      <div class="trip-fields">
        <label class="wide"><small>Trip name</small><input type="text" class="tr-title" maxlength="60" placeholder="e.g. Murree trip" value="${esc(st.title)}"></label>
        <label><small>First day</small><input type="date" class="tr-from" value="${esc(st.from)}"></label>
        <label><small>Last day</small><input type="date" class="tr-to" value="${esc(st.to)}" min="${esc(st.from)}"></label>
      </div>
      <div class="trip-who-pick">
        <small>Who is going</small>
        <div class="ed-people">
          <label class="ppl ${st.all ? "on" : ""}"><input type="checkbox" class="tr-all" ${st.all ? "checked" : ""}><span>Everyone</span></label>
          ${D.team.map(id => `<label class="ppl ${st.all ? "dim" : ""}"><input type="checkbox" class="tr-p" value="${esc(id)}" ${!st.all && st.people.includes(id) ? "checked" : ""} ${st.all ? "disabled" : ""}><span>${esc(id)}</span></label>`).join("")}
        </div>
      </div>` : ""}
      <textarea rows="2" maxlength="300" class="dt-reason tr-reason" placeholder="${isAdd ? "Note (optional) — e.g. Team trip to Murree" : "Reason (required) — e.g. Trip postponed"}">${esc(st.reason)}</textarea>
      ${P ? `<div class="bal act-prev">
          <div><span>Days</span><b>${esc(tripRange(P.trip))} · ${P.workDays} working day${P.workDays === 1 ? "" : "s"} ${isAdd ? "off" : "back to normal"}${P.days > P.workDays ? ` (${P.days - P.workDays} already off)` : ""}</b></div>
          <div><span>People</span><b>${P.trip.all ? "Everyone" : esc(P.ids.join(", "))}</b></div>
          <div><span>Leave</span><b>${isAdd ? "not cut — these are off days" : "unchanged"}</b></div>
          <div><span>Reminders</span><b>${isAdd ? "none on these days" : "normal again"}</b></div>
          ${P.changedCount ? P.changed.map(c => `<div><span>${esc(c.id)} · ${esc(dShort(c.day))}</span><b>${dutyDayTxt(c.before)} → ${dutyDayTxt(c.after)}</b></div>`).join("") : `<div><span>Past days</span><b>no change</b></div>`}
        </div>
        ${P.leaveClash && P.leaveClash.length ? `<div class="warn-note">⚠️ Already on leave on a trip day (that leave still counts — remove it from Edit attendance if needed): ${esc(P.leaveClash.join(", "))}</div>` : ""}${dmBlockHtml(st, P)}` : ""}
      ${st.msg ? `<div class="notice"><span class="dot"></span>${esc(st.msg)}</div>` : ""}
      <div class="ed-acts">
        <button type="button" class="mini-btn ghost tr-x">Close</button>
        <button type="button" class="mini-btn tr-p-btn" ${st.busy ? "disabled" : ""}>${st.busy === "p" ? `<span class="spinner"></span>Checking…` : "Preview"}</button>
        <button type="button" class="primary tr-s" ${st.busy ? "disabled" : ""}>${st.busy === "s" ? `<span class="spinner"></span>Saving…` : (isAdd ? "Save" : "Cancel trip") + (P && P.dmPreview && P.dmPreview.to.length && st.notify !== false ? " & notify" : P ? " (no message)" : "")}</button>
      </div>
      <p class="pnote tr-hint">${st.busy === "s" ? (P && P.changedCount ? `Recalculating ${P.changedCount} day(s) — about half a minute.` : "Saving…") : !P ? "Save first shows you exactly what changes." : "Ready — press the button again to save."}</p>
    </div>`;
    edDirty = true;
    const q = c => fb.querySelector(c), changed = () => { st.preview = null; st.msg = ""; st.dmText = null; render(); };
    wireDm(fb, st, render);
    if(isAdd){
      q(".tr-title").oninput = e => { st.title = e.target.value; if(st.preview){ st.preview = null; q(".tr-hint").textContent = "Save first shows you exactly what changes."; } };
      q(".tr-from").onchange = e => { st.from = e.target.value; if(!st.to || st.to < st.from) st.to = st.from; changed(); };
      q(".tr-to").onchange = e => { st.to = e.target.value; changed(); };
      q(".tr-all").onchange = e => { st.all = e.target.checked; changed(); };
      fb.querySelectorAll(".tr-p").forEach(c => c.onchange = () => { st.people = [...fb.querySelectorAll(".tr-p:checked")].map(x => x.value); changed(); });
    }
    q(".tr-reason").oninput = e => { st.reason = e.target.value; };
    q(".tr-x").onclick = close;
    const preview = async () => {
      if(isAdd && !st.title.trim()){ st.msg = "Write the trip name first (e.g. Murree trip)."; render(); q(".tr-title").focus(); return false; }
      if(isAdd && !st.all && !st.people.length){ st.msg = "Choose who is going (or Everyone)."; render(); return false; }
      st.busy = "p"; st.msg = ""; render();
      const r = await api({ ...body(), preview: true }, 90000); st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not check. Try again."; st.preview = null; } else st.preview = r;
      render(); return !!(r && r.ok);
    };
    q(".tr-p-btn").onclick = preview;
    q(".tr-s").onclick = async () => {
      if(!isAdd && st.reason.trim().length < 3){ st.msg = "Write the reason first (a few words)."; render(); q(".tr-reason").focus(); return; }
      if(!st.preview){ if(await preview()){ const h = q(".tr-hint"); if(h) h.textContent = "👆 Check the changes above, then press the button again."; } return; }
      st.busy = "s"; st.msg = ""; render();
      const r = await api({ ...body(), ...dmBody(st) }, 150000); st.busy = false;
      if(!r || !r.ok){ st.msg = (r && r.error) || "Could not save — the connection timed out. Refresh the page to check whether it was saved."; render(); return; }
      if(r.trips) tripState.data = { ...tripState.data, trips: r.trips };
      tripState.msg = `${isAdd ? "Trip saved" : "Trip cancelled"}: ${r.trip.title} (${tripRange(r.trip)}).` + (r.changedCount ? ` ${r.changedCount} day(s) recalculated.` : "")
        + (r.dms && r.dms.length ? ` Slack DM sent to ${r.dms.join(", ")}.` : "");
      tripState.msgUntil = Date.now() + 20000;
      close();
      if(adminSess){ adminSess.sig = ""; refreshAdmin(); }                   // employees ke calendar / ghante naye trip ke saath
    };
  };
  render();
}

/* =========================================================
   SLACK MESSAGE PREVIEW — har save se pehle: kis ko, kya text (badal bhi sakte hain), ya bilkul na bhejo
   ========================================================= */
function dmBlockHtml(st, P){
  const d = P && P.dmPreview; if(!d) return "";
  if(!d.to.length) return `<div class="dm-box none">💬 No Slack message will be sent.</div>`;
  const off = st.notify === false, txt = st.dmText != null ? st.dmText : d.text;
  return `<div class="dm-box${off ? " off" : ""}">
    <label class="dm-head"><input type="checkbox" class="dm-send" ${off ? "" : "checked"}><span>💬 Slack message to <b>${esc(d.to.join(", "))}</b></span></label>
    ${off ? `<p class="dm-offnote">No message will be sent.</p>` : `
    <textarea class="dm-text" rows="${Math.min(9, txt.split("\n").length + 1)}" maxlength="3000">${esc(txt)}</textarea>
    <small class="dm-help">You can change the text. ${d.to.length > 1 || /\{name\}/.test(txt) ? "<code>{name}</code> becomes each person's name. " : ""}${d.perPerson && st.dmText == null ? "Numbers shown are for the first person — each person gets their own. " : ""}${st.dmText != null ? `<button type="button" class="dm-reset">↺ Original text</button>` : ""}</small>`}
  </div>`;
}
function wireDm(root, st, rerender){
  const cb = root.querySelector(".dm-send"); if(cb) cb.onchange = () => { st.notify = cb.checked; rerender(); };
  const ta = root.querySelector(".dm-text"); if(ta) ta.oninput = () => { st.dmText = ta.value; };
  const rs = root.querySelector(".dm-reset"); if(rs) rs.onclick = () => { st.dmText = null; rerender(); };
}
const dmBody = st => ({ notify: st.notify !== false, ...(st.dmText != null && st.dmText.trim() ? { dmText: st.dmText } : {}) });
