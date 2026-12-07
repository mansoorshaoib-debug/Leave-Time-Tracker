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
async function api(body){
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 40000) : null;     // atka hua request refresh na rok de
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
  const tabs = ["mainNav", "hrNav", "otSeg", "lvSeg", "adNav", "ahNav", "alSeg"].map(id => [id, $(id) ? $(id).dataset.active : "0"]);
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
      if(!cached || JSON.stringify(fresh) !== JSON.stringify(cached)){
        saveView(); rememberLogin("ot-admin-data", fresh); show(fresh);
      }
      startAdminRefresh(a.user, a.pass, fresh);
    });
  }
});

/* ---------- Auto refresh: har 30 second check, naya Slack data aaye to screen update ----------
   (Slack message -> ~1 minute mein Sheet -> 30 second mein yahan) */
const REFRESH_MS = 30 * 1000;      // har 30 second naya data check
let session = null;
const sigOf = e => JSON.stringify([e.attendance, e.overtime, e.leaves, e.extraLeaves, e.extraManual, e.requests, ATT.HOLIDAYS]);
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
    session.sig = sig;
    rememberLogin("ot-emp-data", res.employee);
    const tabs = ["mainNav", "hrNav", "otSeg", "lvSeg"].map(id => [id, $(id) ? $(id).dataset.active : "0"]);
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
          <div class="hello">Welcome back</div>
          <h3>${esc(first)}</h3>
        </div>
        <div class="avatar">${esc(initials(emp.name))}</div>
      </div>

      ${otNotice()}
      ${segmented("mainNav", "Leaves", "Working Hours")}
      <div id="vLeaves">${viewLeaves(emp, s, m)}</div>
      <div id="vHours" hidden></div>

      <button class="logout" onclick="signOut()">Sign out</button>
    </div>`;
  mountHours(m, $("vHours"));
  wireSegmented("lvSeg", ["paneUsed", "paneExtra"]);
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
    showAdminData();
    startAdminRefresh(user, pass, d);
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

function showAdminData(){
  document.querySelectorAll(".login-only").forEach(el => el.hidden = true);
  document.querySelector(".card").classList.add("wide", "admin");
  renderAdmin();
}
function renderAdmin(){
  const id = adminRoute();
  if(id && data[id]) adminEmployee(id); else adminHome();
}
window.addEventListener("hashchange", () => {
  if(!document.querySelector(".card.admin")) return;
  keep.day = keep.month = "";
  const id = adminRoute();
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
  if(t.kind === "off") return { text: t.holiday ? "Holiday · " + t.holiday : "Weekly off", cls: "mute", key: "off" };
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
    if(isOffDate(d)) continue;
    c.days++;
    const x = dayAt(m, d);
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

/* ---------- Home: sab employees ---------- */
function adminHome(){
  const box = $("adminResult");
  const ids = Object.keys(data).sort((a, b) => String(data[a].name || a).localeCompare(String(data[b].name || b)));
  if(!ids.length) return (box.innerHTML = `<div class="list"><p class="empty-note">No employee data loaded yet.</p></div>`);

  const all = ids.map(id => {
    const emp = data[id], m = attModel(emp), s = summary(emp);
    const cur = m.months.length ? m.months[m.months.length - 1] : null;
    return { id, emp, m, s, today: todayInfo(m), cur, L: loanInfo(emp), rq: monthReq(m, cur) };
  });
  const count = k => all.filter(x => x.today.key === k).length;
  const inNow = count("in"), away = count("away"), notIn = count("notin"), leave = count("leave");
  const now = new Date();

  box.innerHTML = `
    <div class="dash">
      <div class="dash-head">
        <div><div class="hello">${esc(now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }))}</div><h3>Team overview</h3></div>
        <div class="avatar">OT</div>
      </div>

      <div class="stats-row four">
        <div class="stat"><div class="ico" style="background:var(--blue)">${I.users}</div><span class="num count-up" data-to="${ids.length}">0</span><span class="label">Employees</span></div>
        <div class="stat"><div class="ico" style="background:var(--green)">${I.check}</div><span class="num count-up" data-to="${inNow}">0</span><span class="label">Working now</span></div>
        <div class="stat"><div class="ico" style="background:var(--orange)">${I.hour}</div><span class="num count-up" data-to="${away}">0</span><span class="label">Break / namaz</span></div>
        <div class="stat"><div class="ico" style="background:var(--red)">${I.cal}</div><span class="num count-up" data-to="${notIn + leave}">0</span><span class="label">Not in${leave ? ` · ${leave} on leave` : ""}</span></div>
      </div>

      ${pendingBlock(all)}
      <label class="search">${I.search}<input id="empSearch" type="search" placeholder="Search employee" autocomplete="off"></label>

      <div class="elist" id="empList">
        <div class="ehead" aria-hidden="true"><span></span><span>Employee · today</span><span>Leaves left</span><span>Overtime</span><span>This month</span><span>Loan left</span><span></span></div>
        ${all.map(({ id, emp, m, s, today, cur, L, rq }, i) => `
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

      ${issuesBlock(adminIssues)}
      ${otNotice()}
      <button class="logout" onclick="signOut()">Sign out</button>
    </div>`;

  box.querySelectorAll(".erow").forEach(r => r.onclick = () => openEmp(r.dataset.id));
  box.querySelectorAll(".preq").forEach(r => r.onclick = () => openEmp(r.dataset.id));
  $("empSearch").oninput = e => {
    const q = e.target.value.trim().toLowerCase();
    let shown = 0;
    box.querySelectorAll(".erow").forEach(el => { el.hidden = q && !el.dataset.q.includes(q); if(!el.hidden) shown++; });
    $("noMatch").hidden = shown > 0;
  };
  animateNumbers(box);
}

/* Admin home: jin requests ka faisla baqi hai */
function pendingBlock(all){
  const pend = [];
  all.forEach(x => (x.emp.requests || []).forEach(r => { if(r.status === "Waiting") pend.push({ ...r, id: x.id, name: x.emp.name || x.id }); }));
  if(!pend.length) return "";
  pend.sort((a, b) => String(a.posted) < String(b.posted) ? -1 : 1);
  return `
    <div class="sub-h">Requests waiting <span class="pill">${pend.length}</span></div>
    <div class="list">${pend.map((r, i) => `
      <div class="list-item preq" role="button" tabindex="0" data-id="${esc(r.id)}" style="animation-delay:${Math.min(i, 12) * 30}ms;cursor:pointer">
        <div class="li-body">
          <div class="li-title">${esc(r.name)} <span class="li-sub">· ${esc(shortDateOf(String(r.posted).slice(0, 10)))}</span></div>
          <div class="li-sub">${r.type && r.type !== "Leave" ? `<b>${esc(r.type)}</b> · ` : ""}${esc(r.text || "Leave request")}${(r.dates || []).length ? ` · ${esc(r.dates.map(shortDateOf).join(", "))}` : ""}</div>
        </div>
        <span class="badge neutral">⏳ Waiting</span>
      </div>`).join("")}</div>
    <p class="att-note">Approve / reject from the Slack DM (✅ ❌ buttons).</p>`;
}

/* ---------- Ek employee: sirf usi ka data ---------- */
function adminEmployee(id){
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
        <div class="grow"><h3>${esc(emp.name || id)}</h3>${chip(today)}</div>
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
          <div><span>Total (10 + extra − cut)</span><b>${s.total}</b></div>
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
  wireSegmented("alSeg", ["alUsed", "alExtra", "alCut"]);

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
const zeroLabel = d => d.holiday ? "Holiday" : d.off ? "Sunday" : d.kind === "leave" ? "Leave" : d.halfDay ? "Half day" : "Off";
const kindText = d => d.holiday && d.kind === "off" ? "Holiday" : d.holiday && d.kind === "offWorked" ? "Holiday · Worked" : KIND[d.kind];
const LIVE_TEXT = { "Working now": "Working", "On break": "On break", "At namaz": "At namaz", "Half day": "Half day (checked out)" };

/* Ek din ka record banao (attendance, leave, off, absent…) */
function makeDay(d, r, leave, flags){
  const off = isOffDate(d);
  const day = { d, key: ymd(d), off, holiday: ATT.HOLIDAYS[ymd(d)] || "", r, leave, isToday: !!flags.today, preStart: ymd(d) < ATT.OT_START,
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
  const leaveMap = new Map();
  getUsed(emp).forEach(l => { const d = parseDate(l.date); if(d) leaveMap.set(ymd(d), l); });

  const today = workToday(), tk = ymd(today);
  const keys = [...recs.keys()].sort();
  const first = keys.length ? parseDate(keys[0]) : null;
  const days = [], byKey = new Map();
  if(first){
    for(let d = new Date(first); d <= today; d = addDays(d, 1)){
      const k = ymd(d);
      const day = makeDay(d, recs.get(k), leaveMap.get(k), { today: k === tk });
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

  const m = { days, byKey, recs, leaveMap, months, earned, rewards, cuts, otHistory, first, today,
    balance: months.length ? months[months.length - 1].carryOut : 0,
    todayDay: byKey.get(tk) || makeDay(today, null, leaveMap.get(tk), { today: true }) };
  _models.set(emp, m);
  return m;
}

/* Kisi bhi date ka din */
function dayAt(m, d){
  const k = ymd(d);
  if(m.byKey.has(k)) return m.byKey.get(k);
  if(d > m.today) return makeDay(d, null, m.leaveMap.get(k), { future: true });
  if(k === ymd(m.today)) return m.todayDay;
  return makeDay(d, null, m.leaveMap.get(k), { nodata: true });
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

function progressRing(pct, color, centerTop, centerSub){
  const R = 52, C = 2 * Math.PI * R, p = Math.max(0, Math.min(1, pct));
  return `
    <div class="ring sm">
      <svg viewBox="0 0 120 120">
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
      : t.kind === "off" ? (t.holiday ? `Public holiday (${t.holiday}). If you work today, all hours count as overtime.` : "Sunday is the weekly off. If you work on Sunday, all hours count as overtime.")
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
  rows.push(`<div><span>Required${t.off ? (t.holiday ? " (holiday — " + esc(t.holiday) + ")" : " (Sunday — weekly off)") : ""}</span><b>−${fmtMin(t.required)}</b></div>`);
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
      ? progressRing(0, "var(--green)", "Off", t.holiday ? "Holiday" : "Sunday")
      : progressRing(pct, pct >= 1 ? "var(--green)" : "var(--blue)", fmtMin(shown), req ? `of ${fmtMin(req)}` : zeroLabel(t));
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
      <div class="sub-h">How this day was calculated</div>
      ${dayCalc(t)}`;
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
    ${segmented("otSeg", "Overtime history", `Leave history <span class="pill">${totalLeaves}</span>`)}
    <div id="otHist">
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
  wireSegmented("otSeg", ["otHist", "otEarned"]);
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
function viewLeaves(emp, s, m){
  const extraItems = s.extra.items.concat(m.rewards).sort(sortByDate);
  return `
    <div class="widget">
      ${ring(s)}
      <div class="legend">
        <div class="legend-row"><span class="sw" style="background:linear-gradient(135deg,var(--blue),var(--purple))"></span><span class="lbl">Used</span><span class="val">${s.usedCount}</span></div>
        <div class="legend-row"><span class="sw" style="background:var(--green)"></span><span class="lbl">Extra earned</span><span class="val">${s.extraAll ? "+" + s.extraAll : 0}</span></div>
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
    </div>
    ${nextLeavePanel(m)}
    ${requestsBlock(emp.requests)}
    ${segmented("lvSeg", `Leaves taken <span class="pill">${s.used.length}</span>`, `Extra earned <span class="pill">${s.extraAll}</span>`)}
    <div id="paneUsed">${leaveList(s.used, "used")}</div>
    <div id="paneExtra" hidden>${extraItems.length || !s.extraAll
        ? leaveList(extraItems, "extra")
        : `<div class="list"><p class="empty-note">${s.extraAll} extra leave(s) earned.</p></div>`}</div>`;
}

/* Chutti ki requests (#absence) + status: Waiting / Approved / Rejected */
const REQ_ST = { Approved: ["✅ Approved", ""], Rejected: ["❌ Rejected", "red"], Waiting: ["⏳ Waiting", "neutral"], Unclear: ["❓ Date unclear", "neutral"], Cancelled: ["🗑 Cancelled", "neutral"] };
function requestsBlock(list){
  if(!list || !list.length) return "";
  return `
    <div class="sub-h">Leave requests <span class="pill">${list.length}</span></div>
    <div class="list">${list.map((r, i) => {
      const st = REQ_ST[r.status] || REQ_ST.Waiting;
      const when = shortDateOf(String(r.posted || "").slice(0, 10));
      const days = (r.dates || []).map(shortDateOf).join(", ");
      const who = r.status === "Waiting" ? "Waiting for approval" : r.status === "Unclear" ? "Date not clear — edit your Slack message with the exact date"
        : r.status === "Cancelled" ? "Message deleted" : `${esc(r.status)} by ${esc(r.by || "—")}`;
      return `
      <div class="list-item" style="animation-delay:${Math.min(i, 12) * 30}ms">
        <div class="li-body">
          <div class="li-title">${esc(r.text || "Leave request")}</div>
          <div class="li-sub">${r.type && r.type !== "Leave" ? `${esc(r.type)} · ` : ""}Asked ${esc(when)}${days ? ` · ${r.type && r.type !== "Leave" ? "Date" : "Leave"}: ${esc(days)}` : ""} · ${who}</div>
        </div>
        <span class="badge ${st[1]}">${st[0]}</span>
      </div>`;
    }).join("")}</div>`;
}

/* Admin: attendance issues (Slack messages jo samajh nahi aaye, check out bhool gaye, etc.) */
function issuesBlock(issues){
  if(!issues || !issues.length) return "";
  return `
    <div class="sub-h">Attendance issues <span class="pill">${issues.length}</span></div>
    <div class="list issues">${issues.map((x, i) => `
      <div class="list-item" style="animation-delay:${Math.min(i, 12) * 30}ms">
        <div class="li-body">
          <div class="li-title">${esc(x.name)} <span class="li-sub">· ${esc(x.date)}</span></div>
          <div class="li-sub">${esc(x.problem)}</div>
          ${x.text ? `<div class="li-sub quote">“${esc(x.text)}”</div>` : ""}
        </div>
        ${x.link ? `<a class="badge ${x.severity === "ERROR" ? "red" : "neutral"}" href="${esc(x.link)}" target="_blank" rel="noopener">Open</a>` : `<span class="badge ${x.severity === "ERROR" ? "red" : "neutral"}">${esc(x.severity)}</span>`}
      </div>`).join("")}</div>
    <p class="att-note">Fix in Google Sheet → "Raw Log" tab (Manual Type / Manual Time), or tick “Resolved” in the "Issues" tab.</p>`;
}
