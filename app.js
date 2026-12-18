/* Sagar Mela 2027 – offline checkpoint tracker
   Plain JavaScript, no build step. All data lives in IndexedDB on the phone. */
'use strict';

/* ---------------- Constants ---------------- */
const APP_ID = 'sagar-mela-2027';
const ISP_LINES = 110;
const WORK_START = '2027-01-01';
const WORK_END = '2027-01-17';
const MAX_PHOTOS = 3;
const TZ = 'Asia/Kolkata';

const LOCS = {
  MMG: 'Main Mela Ground', KAC: 'Kachuberia', CHE: 'Chemaguri', BEN: 'Benubon',
  BUF: 'Buffer Zone', NAM: 'Namkhana', LOT: 'LOT-8'
};
const LOC_ORDER = ['MMG', 'KAC', 'CHE', 'BEN', 'BUF', 'NAM', 'LOT'];
const TYPE_ORDER = ['K', 'W', 'L'];
const TYPES = {
  K: { name: 'Kiosk', plural: 'Kiosks' },
  W: { name: 'Outdoor Wi-Fi', plural: 'Outdoor Wi-Fi' },
  L: { name: 'LED line', plural: 'LED lines' }
};
// daily: true = cleared by "Start today's round"
const CHECKS = {
  K: [
    { k: 'charger_inst', l: 'Charging station installed', daily: false },
    { k: 'router_inst', l: 'Router installed', daily: false },
    { k: 'internet', l: 'Internet live', daily: true },
    { k: 'power', l: 'Power OK', daily: true },
    { k: 'charging', l: 'Charging working', daily: true },
    { k: 'speed_cov', l: 'Speed/coverage OK', daily: true }
  ],
  W: [
    { k: 'ap_inst', l: 'Access point installed', daily: false },
    { k: 'cat6', l: 'Cat 6 laid', daily: false },
    { k: 'internet', l: 'Internet live', daily: true },
    { k: 'speed_cov', l: 'Speed/coverage OK', daily: true }
  ],
  L: [
    { k: 'line_live', l: 'Line live', daily: true },
    { k: 'line_speed', l: 'Speed OK', daily: true }
  ]
};
const STATUS = {
  problem: { l: 'Problem', cls: 'problem', color: '#d00000' },
  ok: { l: 'All OK', cls: 'ok', color: '#0a8a32' },
  pending: { l: 'Pending', cls: 'pending', color: '#7a7a7a' },
  notlive: { l: 'Not live yet', cls: 'notlive', color: '#8a8ab8' }
};
const STATUS_ORDER = ['problem', 'pending', 'ok', 'notlive'];

/* ---------------- Small helpers ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const pad2 = n => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const nowISO = () => new Date().toISOString();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function istParts(d) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(d);
  const o = {};
  parts.forEach(p => { o[p.type] = p.value; });
  if (o.hour === '24') o.hour = '00';
  return o;
}
function todayIST() {
  const p = istParts(new Date());
  return `${p.year}-${p.month}-${p.day}`;
}
function dateOfISO(iso) {
  const p = istParts(new Date(iso));
  return `${p.year}-${p.month}-${p.day}`;
}
function fmtDay(ymd) { // "8 Jan"
  if (!ymd) return '';
  const [, m, d] = ymd.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}
function fmtDayY(ymd) { return ymd ? `${fmtDay(ymd)} ${ymd.slice(0, 4)}` : ''; }
function fmtTime(iso) { // "6:45 pm"
  const p = istParts(new Date(iso));
  let h = Number(p.hour);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${h}:${p.minute} ${ap}`;
}
function fmtDateTime(iso) { // "8 Jan, 6:45 pm"
  if (!iso) return '';
  return `${fmtDay(dateOfISO(iso))}, ${fmtTime(iso)}`;
}
function hoursSince(iso) { return iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : Infinity; }

/* ---------------- IndexedDB ---------------- */
let db = null;
function openDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(APP_ID, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('points')) d.createObjectStore('points', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('history')) {
        d.createObjectStore('history', { keyPath: 'key' }).createIndex('pointId', 'pointId');
      }
      if (!d.objectStoreNames.contains('photos')) {
        d.createObjectStore('photos', { keyPath: 'id' }).createIndex('pointId', 'pointId');
      }
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
      // v2: automatic safety copies
      if (!d.objectStoreNames.contains('snapshots')) d.createObjectStore('snapshots', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('Database blocked – close other copies of the app.'));
  });
}
function reqP(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
/* Run fn(tx) inside one transaction; resolves after it is committed to disk. */
function runTx(stores, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, 'readwrite');
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Save aborted'));
    try { out = fn(t); } catch (e) { try { t.abort(); } catch (_) { /* ignore */ } reject(e); }
  });
}
async function getAll(store) { return reqP(db.transaction(store).objectStore(store).getAll()); }
async function getByIndex(store, idx, key) {
  return reqP(db.transaction(store).objectStore(store).index(idx).getAll(key));
}
async function getOne(store, key) { return reqP(db.transaction(store).objectStore(store).get(key)); }

/* ---------------- State ---------------- */
let points = [];          // all points, in memory
let meta = {};            // key/value settings
const filters = { type: 'all', loc: 'all', status: 'all', q: '' };
let lastListOrder = [];   // ids in the order last shown in the list (for prev/next)
let myPos = null;         // last known GPS position {lat,lng,acc,at}
let preparedBackup = null;
let dataVer = 0;          // goes up on every change (used to know if a prepared backup is still fresh)
let swReg = null;
let updateRequested = false;

const byId = id => points.find(p => p.id === id);

function cmpPoints(a, b) {
  return (LOC_ORDER.indexOf(a.loc) - LOC_ORDER.indexOf(b.loc)) ||
    (TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)) ||
    (a.num - b.num);
}

function newPoint(loc, type, num, goLive, added) {
  return {
    id: `${loc}-${type}${pad2(num)}`, loc, type, num, goLive,
    checks: {}, problem: false, note: '', speed: null, photos: [], gps: null,
    lastChecked: null, added: !!added, created: nowISO(), updated: nowISO()
  };
}
function seedPoints() {
  const out = [];
  const add = (loc, type, from, to, goLive) => {
    for (let i = from; i <= to; i++) out.push(newPoint(loc, type, i, goLive, false));
  };
  // Kiosks (58)
  add('MMG', 'K', 1, 12, '2027-01-03');
  add('MMG', 'K', 13, 28, '2027-01-08');
  add('KAC', 'K', 1, 10, '2027-01-08');
  add('CHE', 'K', 1, 4, '2027-01-08');
  add('BEN', 'K', 1, 4, '2027-01-08');
  add('BUF', 'K', 1, 12, '2027-01-08');
  // Outdoor Wi-Fi (22)
  add('MMG', 'W', 1, 22, '2027-01-01');
  // LED lines (30)
  add('MMG', 'L', 1, 11, '2027-01-05');
  add('NAM', 'L', 1, 5, '2027-01-05');
  add('LOT', 'L', 1, 5, '2027-01-05');
  add('KAC', 'L', 1, 3, '2027-01-05');
  add('BEN', 'L', 1, 3, '2027-01-05');
  add('CHE', 'L', 1, 3, '2027-01-05');
  return out;
}

function statusOf(p, date) {
  date = date || todayIST();
  if (p.problem) return 'problem';
  if (date < p.goLive) return 'notlive';
  return CHECKS[p.type].every(c => p.checks[c.k]) ? 'ok' : 'pending';
}
function countStatus(list, date) {
  const c = { total: list.length, ok: 0, pending: 0, problem: 0, notlive: 0 };
  list.forEach(p => { c[statusOf(p, date)]++; });
  return c;
}

/* ---------------- Saving ---------------- */
function snapshot(p, date, userChecked) {
  return {
    key: `${p.id}|${date}`, pointId: p.id, date,
    checks: Object.assign({}, p.checks), problem: !!p.problem, note: p.note || '',
    speed: p.speed, status: statusOf(p, date), checked: !!userChecked, at: nowISO()
  };
}
let mirrorTimer = null;
function writeMirror() {
  dataVer++;
  scheduleAutoSnap();
  scheduleDriveSync();
  scheduleBgBackup();
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    try { localStorage.setItem('sm2027_mirror', JSON.stringify(points)); } catch (_) { /* full – ignore */ }
  }, 800);
}
/* ---- "Checked today" ----
   A point counts as checked today only when data was ENTERED today: a box ticked, "Not working" switched on,
   a note typed, a speed entered, a photo taken or a location saved. Opening a point, pressing Save without a
   change, ticking then un-ticking, Reset, or removing things does not count. */
function ensureBase(p) { // call BEFORE changing a point: remembers how it looked at the start of today
  const t = todayIST();
  if (!p.dayBase || p.dayBase.date !== t) {
    p.dayBase = { date: t, checks: Object.assign({}, p.checks), problem: !!p.problem, note: p.note || '',
      speed: p.speed == null ? null : p.speed, gpsAt: p.gps ? p.gps.at : null, photos: p.photos.slice() };
  }
}
function hasAnyData(p) {
  return Object.values(p.checks || {}).some(Boolean) || p.problem || !!(p.note || '').trim() || p.speed != null || p.photos.length > 0 || !!p.gps;
}
function enteredToday(p) {
  const b = p.dayBase;
  if (!b || b.date !== todayIST()) return false;
  return CHECKS[p.type].some(c => p.checks[c.k] && !b.checks[c.k]) ||
    (p.problem && !b.problem) ||
    (!!(p.note || '').trim() && p.note !== b.note) ||
    (p.speed != null && p.speed !== b.speed) ||
    p.photos.some(id => !b.photos.includes(id)) ||
    (!!p.gps && p.gps.at !== b.gpsAt);
}
function isCheckedToday(p) {
  const t = todayIST();
  if (!p.lastChecked || dateOfISO(p.lastChecked) !== t) return false;
  if (p.dayBase && p.dayBase.date === t) return enteredToday(p);
  return hasAnyData(p); // older records without a start-of-day copy
}
function markChecked(p) {
  const t = todayIST();
  const wasToday = !!p.lastChecked && dateOfISO(p.lastChecked) === t;
  if (enteredToday(p)) {
    if (!wasToday) p.checkedBefore = p.lastChecked || null;
    p.lastChecked = nowISO();
  } else if (wasToday) {
    p.lastChecked = p.checkedBefore || null; // nothing entered today any more – go back to the earlier time
  }
}
async function savePoint(p, opts) {
  opts = opts || {};
  const today = todayIST();
  if (!opts.silent) markChecked(p);
  p.updated = nowISO();
  try {
    await runTx(['points', 'history'], t => {
      t.objectStore('points').put(p);
      t.objectStore('history').put(snapshot(p, today, isCheckedToday(p)));
    });
    flashSaved();
    writeMirror();
    if (route().view === 'point' && route().arg === p.id) { refreshDetailStatus(p); renderHistory(p); }
    return true;
  } catch (e) {
    console.error(e);
    showSaveError(e);
    return false;
  }
}
async function setMeta(k, v) {
  meta[k] = v;
  await runTx(['meta'], t => t.objectStore('meta').put({ k, v }));
}
function flashSaved() {
  const el = $('#saved');
  el.textContent = '✓ Saved';
  el.classList.add('show');
  clearTimeout(flashSaved.t);
  flashSaved.t = setTimeout(() => el.classList.remove('show'), 1200);
}
function showSaveError(e) {
  toast('⚠ Could NOT save! ' + (e && e.name === 'QuotaExceededError'
    ? 'Phone storage is full. Make a backup and delete old photos.'
    : 'Please try again.'), 6000);
}

/* Debounced saves for typing (note / speed) */
const pendingSaves = new Map();
function scheduleSave(p) {
  if (pendingSaves.has(p.id)) clearTimeout(pendingSaves.get(p.id).t);
  pendingSaves.set(p.id, { p, t: setTimeout(() => { pendingSaves.delete(p.id); savePoint(p); }, 500) });
}
function flushSaves() {
  pendingSaves.forEach(({ p, t }) => { clearTimeout(t); savePoint(p); });
  pendingSaves.clear();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushSaves();
    if (db && dataVer !== lastSnapVer && hoursSince(meta.lastSnap) * 60 >= 10) takeSnapshot('auto').catch(() => {});
  }
  else { renderBanners(); if (swReg) swReg.update().catch(() => {}); }
});
window.addEventListener('pagehide', flushSaves);

/* ---------------- UI helpers ---------------- */
function toast(msg, ms) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), ms || 2500);
}
function badge(st) { return `<span class="badge ${STATUS[st].cls}">${esc(STATUS[st].l)}</span>`; }
function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  return m;
}
function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }
function confirmBox(title, bodyHtml, okLabel, danger) {
  return new Promise(resolve => {
    const m = openModal(`<h2>${esc(title)}</h2><div>${bodyHtml}</div>
      <div class="row" style="margin-top:16px">
        <button class="btn" data-r="0">Cancel</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(okLabel || 'OK')}</button>
      </div>`);
    m.onclick = e => {
      const b = e.target.closest('[data-r]');
      if (b) { closeModal(); m.onclick = null; resolve(b.dataset.r === '1'); }
      else if (e.target === m) { closeModal(); m.onclick = null; resolve(false); }
    };
  });
}
let liveUrls = [];
function blobUrl(blob) { const u = URL.createObjectURL(blob); liveUrls.push(u); return u; }
function revokeUrls() { liveUrls.forEach(u => URL.revokeObjectURL(u)); liveUrls = []; }

/* ---------------- Banners ---------------- */
function inWorkPeriod(d) { return d >= WORK_START && d <= WORK_END; }
function renderBanners() {
  const out = [];
  const today = todayIST();
  if (swReg && swReg.waiting) {
    out.push(`<div class="banner"><span>New version of the app is ready.</span>
      <button class="btn primary" data-act="do-update">Update</button></div>`);
  }
  if (inWorkPeriod(today) && meta.roundDate !== today) {
    out.push(`<div class="banner"><span>New day (${esc(fmtDay(today))}). Start today's round?</span>
      <button class="btn primary" data-act="start-round">Start</button></div>`);
  }
  const due = backupDue();
  if (due) {
    const ready = backupFresh();
    out.push(`<div class="banner danger"><span>${esc(due)}${ready ? ' Backup file is ready – one tap to save.' : ''}</span>
      <button class="btn danger" data-act="quick-backup">${ready ? 'Save backup' : 'Back up'}</button></div>`);
    scheduleBgBackup();
  }
  $('#banners').innerHTML = out.join('');
}

/* ---------------- Router ---------------- */
let currentMap = null;
function route() {
  const h = location.hash || '#/dash';
  const parts = h.slice(2).split('/');
  return { view: parts[0] || 'dash', arg: parts[1] ? decodeURIComponent(parts[1]) : '' };
}
function render() {
  flushSaves();
  revokeUrls();
  if (currentMap) { currentMap.remove(); currentMap = null; }
  const { view, arg } = route();
  $$('.tabbar a').forEach(a => a.classList.toggle('active',
    a.dataset.tab === view || (view === 'point' && a.dataset.tab === 'list')));
  renderBanners();
  const v = $('#view');
  if (view === 'list') renderList(v);
  else if (view === 'point') renderPoint(v, arg);
  else if (view === 'map') renderMap(v);
  else if (view === 'reports') renderReports(v);
  else renderDash(v);
  window.scrollTo(0, 0);
}
function setTitle(t) { $('#title').textContent = t; }

/* ---------------- Dashboard ---------------- */
function stackedBar(c) {
  if (!c.total) return '<div class="bar"></div>';
  const seg = (n, cls) => n ? `<span class="${cls}" style="width:${(n / c.total * 100).toFixed(2)}%"></span>` : '';
  return `<div class="bar" role="img" aria-label="${c.ok} OK, ${c.problem} problems, ${c.pending} pending, ${c.notlive} not live">${
    seg(c.ok, 's-ok')}${seg(c.problem, 's-bad')}${seg(c.pending, 's-pend')}${seg(c.notlive, 's-nl')}</div>`;
}
function renderDash(v) {
  setTitle('Sagar Mela 2027');
  const today = todayIST();
  const c = countStatus(points);
  const problems = points.filter(p => p.problem).sort(cmpPoints);
  const checkedToday = points.filter(isCheckedToday).length;
  const nType = t => points.filter(p => p.type === t).length;
  let h = `<div class="brand"><img src="icons/logo.jpg" alt="Gangasagar Mela 2027 – P.H.E.D."></div>
  <p class="muted small" style="margin:4px 0 10px;text-align:center">Today: <b>${esc(fmtDayY(today))}</b> (IST) · Work period 1–17 Jan 2027</p>`;

  if (points.length > ISP_LINES) {
    h += `<div class="banner danger" style="margin:0 0 12px">⚠ ${points.length} points but only ${ISP_LINES} ISP lines.
      Ask the ISP for ${points.length - ISP_LINES} more line${points.length - ISP_LINES > 1 ? 's' : ''}.</div>`;
  }

  h += `<h2 style="margin-top:0">Open problems (${problems.length})</h2>`;
  if (problems.length) {
    h += '<ul class="list">' + problems.map(p => `<li><a class="item problem" href="#/point/${encodeURIComponent(p.id)}">
      <div><div class="id">${esc(p.id)}</div><div class="sub">${esc(LOCS[p.loc])} · ${esc(TYPES[p.type].name)}</div>
      ${p.note ? `<div class="note">${esc(p.note.slice(0, 120))}</div>` : ''}</div>${badge('problem')}</a></li>`).join('') + '</ul>';
  } else {
    h += '<div class="empty">No open problems 👍</div>';
  }

  h += `<h2>Status today</h2><div class="cards">
    <a class="card stat total" href="#/list" data-act="filter-status" data-st="all"><div class="n">${c.total}</div>
      <div class="l">Total points</div><div class="small muted">${nType('K')} kiosks · ${nType('W')} Wi-Fi · ${nType('L')} LED · ISP lines ${ISP_LINES}</div></a>
    <a class="card stat ok" href="#/list" data-act="filter-status" data-st="ok"><div class="n">${c.ok}</div><div class="l">All OK</div></a>
    <a class="card stat pend" href="#/list" data-act="filter-status" data-st="pending"><div class="n">${c.pending}</div><div class="l">Pending</div></a>
    <a class="card stat bad" href="#/list" data-act="filter-status" data-st="problem"><div class="n">${c.problem}</div><div class="l">Problems</div></a>
    <a class="card stat nl" href="#/list" data-act="filter-status" data-st="notlive"><div class="n">${c.notlive}</div><div class="l">Not live yet</div></a>
  </div>
  <p style="font-weight:700;margin-bottom:0">Checked today: ${checkedToday} / ${points.length}${meta.roundDate === today ? ' · round started ✓' : ''}</p>
  <div id="drivedash">${driveDashHtml()}</div>`;

  h += '<h2>Progress by location</h2>';
  LOC_ORDER.forEach(loc => {
    const lp = points.filter(p => p.loc === loc);
    if (!lp.length) return;
    const lc = countStatus(lp);
    h += `<a class="prog" href="#/list" data-act="filter-loc" data-loc="${esc(loc)}" style="display:block;color:inherit;text-decoration:none">
      <div class="hd"><span>${esc(LOCS[loc])}</span><span>${lc.ok}/${lc.total} OK${lc.problem ? ` · <span style="color:var(--bad)">${lc.problem} ⚠</span>` : ''}</span></div>
      ${stackedBar(lc)}</a>`;
  });
  h += `<div class="legend"><span><i style="background:var(--ok)"></i>All OK</span><span><i style="background:var(--bad)"></i>Problem</span>
    <span><i style="background:#9e9e9e"></i>Pending</span><span><i style="background:var(--nl-bg);border:1px dashed var(--line)"></i>Not live yet</span></div>`;

  h += `<h2>Actions</h2><div class="row">
    <button class="btn primary" data-act="start-round">Start today's round</button>
    <button class="btn" data-act="add-points">+ Add kiosk</button></div>
    <div class="row" style="margin-top:10px"><a class="btn" href="#/reports">Share today's report</a></div>`;
  v.innerHTML = h;
}

/* ---------------- Points list ---------------- */
function filteredPoints() {
  const q = filters.q.trim().toLowerCase();
  return points.filter(p =>
    (filters.type === 'all' || p.type === filters.type) &&
    (filters.loc === 'all' || p.loc === filters.loc) &&
    (filters.status === 'all' || statusOf(p) === filters.status) &&
    (!q || p.id.toLowerCase().includes(q) || (p.note || '').toLowerCase().includes(q))
  ).sort(cmpPoints);
}
function renderList(v) {
  setTitle('Points');
  const chip = (val, label) => `<button class="chip ${filters.type === val ? 'on' : ''}" data-act="ftype" data-v="${val}">${esc(label)}</button>`;
  v.innerHTML = `<div class="filters">
    <input type="search" id="q" placeholder="Search ID or note (e.g. K05)" value="${esc(filters.q)}" autocomplete="off" autocapitalize="characters">
    <div class="chips">${chip('all', 'All types')}${chip('K', 'Kiosks')}${chip('W', 'Wi-Fi')}${chip('L', 'LED')}</div>
    <div class="two">
      <select id="floc" aria-label="Location"><option value="all">All locations</option>${
        LOC_ORDER.map(l => `<option value="${l}" ${filters.loc === l ? 'selected' : ''}>${esc(LOCS[l])}</option>`).join('')}</select>
      <select id="fst" aria-label="Status"><option value="all">All statuses</option>${
        STATUS_ORDER.map(s => `<option value="${s}" ${filters.status === s ? 'selected' : ''}>${esc(STATUS[s].l)}</option>`).join('')}</select>
    </div></div>
    <div class="row" style="margin-bottom:10px;align-items:center"><span id="count" class="muted" style="flex:1"></span>
      <button class="btn" style="flex:none" data-act="add-points">+ Add kiosk</button></div>
    <ul class="list" id="plist"></ul>`;
  $('#q').addEventListener('input', e => { filters.q = e.target.value; renderListItems(); });
  $('#floc').addEventListener('change', e => { filters.loc = e.target.value; renderListItems(); });
  $('#fst').addEventListener('change', e => { filters.status = e.target.value; renderListItems(); });
  renderListItems();
}
function renderListItems() {
  const list = filteredPoints();
  lastListOrder = list.map(p => p.id);
  $('#count').textContent = `${list.length} of ${points.length} points`;
  $$('.chip[data-act=ftype]').forEach(b => b.classList.toggle('on', b.dataset.v === filters.type));
  $('#plist').innerHTML = list.length ? list.map(p => {
    const st = statusOf(p);
    return `<li><a class="item ${st === 'problem' ? 'problem' : ''}" href="#/point/${encodeURIComponent(p.id)}">
      <div style="min-width:0"><div class="id">${esc(p.id)}</div>
      <div class="sub">${esc(LOCS[p.loc])} · ${esc(TYPES[p.type].name)} · live ${esc(fmtDay(p.goLive))}${p.gps ? ' · 📍' : ''}${p.photos.length ? ' · 📷' + p.photos.length : ''}</div>
      ${p.note ? `<div class="note">${esc(p.note.slice(0, 90))}</div>` : ''}</div>${badge(st)}</a></li>`;
  }).join('') : '<li class="empty">No points match these filters.</li>';
}

/* ---------------- Point detail ---------------- */
async function renderPoint(v, id) {
  const p = byId(id);
  if (!p) { v.innerHTML = `<div class="empty">Point ${esc(id)} not found.</div><a class="btn block" href="#/list">Back to list</a>`; return; }
  setTitle(p.id);
  if (!lastListOrder.length) lastListOrder = filteredPoints().map(x => x.id);
  const idx = lastListOrder.indexOf(p.id);
  const prev = idx > 0 ? lastListOrder[idx - 1] : null;
  const next = idx >= 0 && idx < lastListOrder.length - 1 ? lastListOrder[idx + 1] : null;
  const st = statusOf(p);
  const tog = c => `<button class="tog ${p.checks[c.k] ? 'on' : ''}" data-act="tog" data-k="${esc(c.k)}" aria-pressed="${!!p.checks[c.k]}">
      <span class="box">${p.checks[c.k] ? '✓' : ''}</span><span>${esc(c.l)}</span>${c.daily ? '<span class="tag">daily</span>' : ''}</button>`;

  v.innerHTML = `
    <div class="row" style="margin-bottom:8px"><a class="btn" style="flex:none" href="#/list">‹ Back</a></div>
    <div class="dhead"><div><div class="id">${esc(p.id)}</div>
      <div class="muted">${esc(TYPES[p.type].name)} · ${esc(LOCS[p.loc])}</div>
      <div class="muted small">Go-live ${esc(fmtDay(p.goLive))} · Last checked: <span id="lastck">${p.lastChecked ? esc(fmtDateTime(p.lastChecked)) : 'never'}</span></div></div>
      <div id="stbadge">${badge(st)}</div></div>

    <h3>Checks</h3>
    <div class="toggles">${CHECKS[p.type].map(tog).join('')}</div>

    <h3>Problem</h3>
    <button class="tog flag ${p.problem ? 'on' : ''}" data-act="flag" aria-pressed="${!!p.problem}">
      <span class="box">${p.problem ? '!' : ''}</span><span>Not working</span><span class="tag">problem</span></button>

    <label class="f" for="note">Note</label>
    <textarea id="note" placeholder="What is wrong / what was done / who to call">${esc(p.note)}</textarea>

    <label class="f" for="speed">Speed test (Mbps)</label>
    <input id="speed" type="number" inputmode="decimal" step="0.1" min="0" placeholder="e.g. 25" value="${p.speed == null ? '' : esc(p.speed)}">

    <h3>Photos (${p.photos.length}/${MAX_PHOTOS})</h3>
    <div class="photos" id="photos"></div>

    <h3>Location</h3>
    <div id="gpsbox"></div>
    <button class="btn primary block" data-act="gps">📍 Save my current location</button>
    <div class="saverow">
      <button class="btn save" data-act="save-point">💾 Save</button>
      <button class="btn reset" data-act="reset-point">↺ Reset</button>
    </div>

    <h3>History</h3>
    <div id="hist" class="muted">Loading…</div>

    <div class="navrow">
      ${prev ? `<a class="btn" href="#/point/${encodeURIComponent(prev)}">‹ ${esc(prev)}</a>` : '<span></span>'}
      ${next ? `<a class="btn" href="#/point/${encodeURIComponent(next)}">${esc(next)} ›</a>` : '<span></span>'}
    </div>
    ${p.added ? `<hr><button class="btn danger block" data-act="del-point">Remove this added point</button>` : ''}`;

  $('#note').addEventListener('input', e => { ensureBase(p); p.note = e.target.value; scheduleSave(p); refreshDetailStatus(p); });
  $('#note').addEventListener('blur', flushSaves);
  $('#speed').addEventListener('input', e => {
    ensureBase(p);
    const n = parseFloat(e.target.value);
    p.speed = isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : null;
    scheduleSave(p);
  });
  $('#speed').addEventListener('blur', flushSaves);
  v.dataset.pid = p.id;
  renderGps(p);
  renderPhotos(p);
  renderHistory(p);
}
function refreshDetailStatus(p) {
  const b = $('#stbadge'); if (b) b.innerHTML = badge(statusOf(p));
  const l = $('#lastck'); if (l) l.textContent = p.lastChecked ? fmtDateTime(p.lastChecked) : 'never';
}
function renderGps(p) {
  const box = $('#gpsbox'); if (!box) return;
  if (!p.gps) { box.innerHTML = '<div class="gps muted">No location saved yet. Stand at the point and tap the button.</div>'; return; }
  const g = p.gps;
  box.innerHTML = `<div class="gps"><div class="kv">
    <b>Lat, Lng</b><span>${esc(g.lat.toFixed(6))}, ${esc(g.lng.toFixed(6))}</span>
    <b>Accuracy</b><span>±${esc(Math.round(g.acc))} m</span>
    <b>Saved</b><span>${esc(fmtDateTime(g.at))}</span></div>
    <a class="small" href="https://maps.apple.com/?q=${encodeURIComponent(g.lat + ',' + g.lng)}" target="_blank" rel="noopener">Open in Maps (needs internet)</a>
    <button class="btn block" style="margin-top:8px;border-color:var(--bad);color:var(--bad)" data-act="clear-gps">✕ Remove saved location</button></div>`;
}
async function renderPhotos(p) {
  const box = $('#photos'); if (!box) return;
  let html = '';
  for (const phid of p.photos) {
    const rec = await getOne('photos', phid);
    if (!rec) continue;
    const url = blobUrl(rec.blob);
    html += `<div class="photo"><img src="${url}" alt="Photo of ${esc(p.id)}" data-act="view-photo" data-src="${url}">
      <button class="del" data-act="del-photo" data-ph="${esc(phid)}" aria-label="Delete photo">×</button></div>`;
  }
  if (p.photos.length < MAX_PHOTOS) {
    html += `<label class="photo addphoto">📷<span>Add photo</span>
      <input type="file" accept="image/*" capture="environment" id="photoin"></label>`;
  }
  if (route().view !== 'point' || $('#view').dataset.pid !== p.id) return; // navigated away
  box.innerHTML = html;
  const inp = $('#photoin');
  if (inp) inp.addEventListener('change', e => addPhoto(p, e.target.files && e.target.files[0]));
}
async function renderHistory(p) {
  const box = $('#hist'); if (!box) return;
  const recs = (await getByIndex('history', 'pointId', p.id)).sort((a, b) => b.date.localeCompare(a.date));
  if (!$('#hist')) return;
  if (!recs.length) { box.innerHTML = 'No history yet.'; return; }
  box.classList.remove('muted');
  box.innerHTML = recs.map(r => {
    const fails = CHECKS[p.type].filter(c => !r.checks[c.k]).map(c => c.l);
    return `<div class="hist ${r.status === 'problem' ? 'problem' : r.status === 'ok' ? 'ok' : ''}">
      <div><b>${esc(fmtDay(r.date))}</b> ${badge(r.status)} ${r.checked ? '' : '<span class="small muted">(not re-checked)</span>'}</div>
      ${r.status !== 'notlive' && fails.length ? `<div class="fail">Not ticked: ${esc(fails.join(', '))}</div>` : ''}
      ${r.speed != null ? `<div class="small">Speed: ${esc(r.speed)} Mbps</div>` : ''}
      ${r.note ? `<div class="small">${esc(r.note)}</div>` : ''}
      <div class="small muted">Last change ${esc(fmtTime(r.at))}</div></div>`;
  }).join('');
}

/* Photos */
function loadImage(url) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Cannot read image')); i.src = url; });
}
async function compressImage(file, p, max = 1280, quality = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth, h = img.naturalHeight;
    const s = Math.min(1, max / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    // Stamp ID + date/time (IST) on the photo as evidence
    const label = `${p.id}  ${fmtDayY(todayIST())} ${fmtTime(nowISO())} IST`;
    const fs = Math.max(16, Math.round(c.width / 40));
    ctx.font = `bold ${fs}px sans-serif`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, c.height - fs * 1.6, tw + fs, fs * 1.6);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, fs / 2, c.height - fs * 0.5);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
    if (!blob) throw new Error('Could not compress photo');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
async function addPhoto(p, file) {
  if (!file) return;
  if (p.photos.length >= MAX_PHOTOS) { toast(`Max ${MAX_PHOTOS} photos. Delete one first.`); return; }
  toast('Saving photo…');
  const before = p.photos.slice();
  try {
    const blob = await compressImage(file, p);
    const rec = { id: uid(), pointId: p.id, blob, at: nowISO() };
    ensureBase(p);
    p.photos.push(rec.id);
    markChecked(p); p.updated = nowISO();
    await runTx(['photos', 'points', 'history'], t => {
      t.objectStore('photos').put(rec);
      t.objectStore('points').put(p);
      t.objectStore('history').put(snapshot(p, todayIST(), isCheckedToday(p)));
    });
    flashSaved(); writeMirror();
    toast(`Photo saved (${Math.round(blob.size / 1024)} KB)`);
  } catch (e) {
    console.error(e);
    p.photos = before; // undo – the photo was not stored
    toast('⚠ Photo not saved: ' + (e.message || e), 5000);
  }
  if (route().arg === p.id) { revokeUrls(); renderPhotos(p); refreshDetailStatus(p); $$('h3').forEach(h => { if (h.textContent.startsWith('Photos')) h.textContent = `Photos (${p.photos.length}/${MAX_PHOTOS})`; }); }
}
async function deletePhoto(p, phid) {
  if (!await confirmBox('Delete photo?', 'This photo will be removed from this phone.', 'Delete', true)) return;
  ensureBase(p);
  p.photos = p.photos.filter(x => x !== phid);
  markChecked(p);
  p.updated = nowISO();
  try {
    await runTx(['photos', 'points'], t => { t.objectStore('photos').delete(phid); t.objectStore('points').put(p); });
    flashSaved(); writeMirror();
  } catch (e) { showSaveError(e); }
  revokeUrls(); renderPhotos(p); refreshDetailStatus(p);
  $$('h3').forEach(h => { if (h.textContent.startsWith('Photos')) h.textContent = `Photos (${p.photos.length}/${MAX_PHOTOS})`; });
}
function viewPhoto(src) {
  const d = document.createElement('div');
  d.className = 'viewer';
  d.innerHTML = `<img src="${esc(src)}" alt="Photo"><button class="btn">Close ✕</button>`;
  d.addEventListener('click', () => d.remove());
  document.body.appendChild(d);
}

/* GPS */
function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('GPS not available on this device')); return; }
    navigator.geolocation.getCurrentPosition(
      pos => { myPos = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy, at: nowISO() }; resolve(myPos); },
      err => reject(new Error(err.code === 1 ? 'Location permission denied. Allow it in Settings › Privacy › Location Services › Safari Websites.'
        : err.code === 3 ? 'GPS timed out. Step into the open and try again.' : 'Could not get location.')),
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
  });
}
async function saveGps(p, btn) {
  if (p.gps && !await confirmBox('Replace location?', `This point already has a location saved on ${esc(fmtDateTime(p.gps.at))}.`, 'Replace')) return;
  btn.disabled = true; btn.textContent = 'Getting GPS fix…';
  try {
    const pos = await getPosition();
    ensureBase(p);
    p.gps = Object.assign({}, pos);
    await savePoint(p);
    renderGps(p); refreshDetailStatus(p);
    toast(`Location saved (±${Math.round(pos.acc)} m)`);
  } catch (e) { toast('⚠ ' + e.message, 6000); }
  btn.disabled = false; btn.textContent = '📍 Save my current location';
}

/* "Save" button: everything already auto-saves; this confirms it and marks the point as checked now. */
async function savePointNow(p) {
  const pend = pendingSaves.get(p.id);
  if (pend) { clearTimeout(pend.t); pendingSaves.delete(p.id); }
  ensureBase(p);
  const n = $('#note'); if (n) p.note = n.value;
  const sp = $('#speed');
  if (sp) { const v = parseFloat(sp.value); p.speed = isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : null; }
  if (await savePoint(p)) toast(`✓ ${p.id} saved – ${STATUS[statusOf(p)].l}`, 2500);
}
/* "Reset" button: clear this point's ticks, problem flag, note and speed (photos and GPS stay). */
async function resetPoint(p) {
  if (!await confirmBox(`Reset ${p.id}?`,
    `<p>This clears all <b>ticks</b>, the <b>Not working</b> flag, the <b>note</b> and the <b>speed</b> for this point.</p>
     <p>Photos and saved location are kept. A safety copy is made first, so you can undo this from
     Reports → Automatic safety copies.</p>`, 'Reset', true)) return;
  flushSaves();
  try { await takeSnapshot('before-reset'); } catch (e) { console.warn(e); }
  ensureBase(p);
  p.checks = {}; p.problem = false; p.note = ''; p.speed = null;
  if (await savePoint(p)) { toast(`${p.id} reset`); render(); }
}

async function clearGps(p) {
  if (!p.gps) return;
  if (!await confirmBox('Remove saved location?',
    `<p>The location saved on ${esc(fmtDateTime(p.gps.at))} will be removed from <b>${esc(p.id)}</b>, and its pin will disappear from the map.</p>
     <p>Then stand at the right place and tap "Save my current location" again.</p>`, 'Remove', true)) return;
  ensureBase(p);
  p.gps = null;
  if (await savePoint(p)) { renderGps(p); toast(`Location removed from ${p.id}`); }
}

/* ---------------- Add points ---------------- */
function nextNum(loc, type) {
  return points.filter(p => p.loc === loc && p.type === type).reduce((m, p) => Math.max(m, p.num), 0) + 1;
}
function addPointsDialog() {
  const m = openModal(`<h2>Add points (add letter)</h2>
    <label class="f" for="ap-type">Type</label>
    <select id="ap-type">${TYPE_ORDER.map(t => `<option value="${t}" ${t === 'K' ? 'selected' : ''}>${esc(TYPES[t].name)}</option>`).join('')}</select>
    <label class="f" for="ap-loc">Location</label>
    <select id="ap-loc">${LOC_ORDER.map(l => `<option value="${l}">${esc(LOCS[l])}</option>`).join('')}</select>
    <label class="f" for="ap-date">Go-live date</label>
    <input id="ap-date" type="date" min="2026-12-01" max="${WORK_END}" value="2027-01-08">
    <label class="f" for="ap-n">How many?</label>
    <input id="ap-n" type="number" inputmode="numeric" min="1" max="30" value="1">
    <p id="ap-prev" style="font-weight:700"></p>
    <div class="row"><button class="btn" data-r="0">Cancel</button><button class="btn primary" data-r="1">Add</button></div>`);
  const prevText = () => {
    const t = $('#ap-type').value, l = $('#ap-loc').value;
    const n = Math.max(1, Math.min(30, parseInt($('#ap-n').value, 10) || 1));
    const s = nextNum(l, t);
    const a = `${l}-${t}${pad2(s)}`, b = `${l}-${t}${pad2(s + n - 1)}`;
    const total = points.length + n;
    $('#ap-prev').innerHTML = `Will add ${esc(n === 1 ? a : a + ' to ' + b)}.<br>Total points will be ${total}` +
      (total > ISP_LINES ? ` <span style="color:var(--bad)">(over ${ISP_LINES} ISP lines – ask ISP for ${total - ISP_LINES} more)</span>` : '');
  };
  ['ap-type', 'ap-loc', 'ap-n'].forEach(id => $('#' + id).addEventListener('input', prevText));
  prevText();
  m.onclick = async e => {
    const b = e.target.closest('[data-r]');
    if (!b) { if (e.target === m) closeModal(); return; }
    if (b.dataset.r === '0') { closeModal(); return; }
    const t = $('#ap-type').value, l = $('#ap-loc').value, d = $('#ap-date').value;
    const n = Math.max(1, Math.min(30, parseInt($('#ap-n').value, 10) || 1));
    if (!TYPES[t] || !LOCS[l] || !/^\d{4}-\d{2}-\d{2}$/.test(d)) { toast('Please pick type, location and date'); return; }
    const s = nextNum(l, t);
    const created = [];
    for (let i = 0; i < n; i++) created.push(newPoint(l, t, s + i, d, true));
    try {
      await runTx(['points'], tx => created.forEach(p => tx.objectStore('points').put(p)));
      points.push(...created);
      writeMirror(); flashSaved();
      closeModal();
      toast(`Added ${created.length} point${created.length > 1 ? 's' : ''}: ${created[0].id}${created.length > 1 ? ' – ' + created[created.length - 1].id : ''}` +
        (points.length > ISP_LINES ? ` · ⚠ ${points.length} > ${ISP_LINES} ISP lines` : ''), 4500);
      lastListOrder = [];
      render();
    } catch (err) { showSaveError(err); }
  };
}
async function deletePoint(p) {
  if (!await confirmBox(`Remove ${p.id}?`, 'This removes the point, its photos and its history from this phone. This cannot be undone.', 'Remove', true)) return;
  const hist = await getByIndex('history', 'pointId', p.id);
  await runTx(['points', 'photos', 'history'], t => {
    t.objectStore('points').delete(p.id);
    p.photos.forEach(ph => t.objectStore('photos').delete(ph));
    hist.forEach(h => t.objectStore('history').delete(h.key));
  });
  points = points.filter(x => x.id !== p.id);
  lastListOrder = lastListOrder.filter(x => x !== p.id);
  writeMirror();
  toast(`${p.id} removed`);
  location.hash = '#/list';
}

/* ---------------- Daily round ---------------- */
async function startRound() {
  const today = todayIST();
  const again = meta.roundDate === today;
  const ok = await confirmBox("Start today's round?",
    `<p>${again ? '<b>You already started a round today.</b> Doing it again clears today\'s ticks again.</p><p>' : ''}
     This <b>clears the daily checks</b> (Internet live, Power OK, Charging working, Speed/coverage OK, Line live, Speed OK)
     and today's speed readings on all ${points.length} points.</p>
     <p>Installation ticks, problem flags, notes, photos and GPS are kept. Earlier days stay in each point's history.</p>`,
    'Start round');
  if (!ok) return;
  flushSaves();
  try { await takeSnapshot('before-round'); } catch (e) { console.warn(e); }
  points.forEach(p => {
    CHECKS[p.type].forEach(c => { if (c.daily) p.checks[c.k] = false; });
    p.speed = null;
    p.dayBase = null; ensureBase(p);
    p.updated = nowISO();
  });
  try {
    await runTx(['points', 'history', 'meta'], t => {
      points.forEach(p => {
        t.objectStore('points').put(p);
        t.objectStore('history').put(snapshot(p, today, false));
      });
      t.objectStore('meta').put({ k: 'roundDate', v: today });
    });
    meta.roundDate = today;
    writeMirror(); flashSaved();
    toast(`Round started for ${fmtDay(today)}. Go and re-check each point.`, 4000);
    render();
  } catch (e) { showSaveError(e); }
}

/* ---------------- Map ---------------- */
function distM(a, b) {
  const R = 6371000, toR = x => x * Math.PI / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
function bearing(a, b) {
  const toR = x => x * Math.PI / 180;
  const y = Math.sin(toR(b.lng - a.lng)) * Math.cos(toR(b.lat));
  const x = Math.cos(toR(a.lat)) * Math.sin(toR(b.lat)) - Math.sin(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.cos(toR(b.lng - a.lng));
  const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
}
function fmtDist(m) { return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`; }

function renderMap(v) {
  setTitle('Map');
  const withGps = points.filter(p => p.gps);
  v.innerHTML = `<div id="mapnote"></div>
    <div id="map" aria-label="Map of points"></div>
    <div class="legend" style="margin:6px 0 0">${STATUS_ORDER.map(s => `<span><i style="background:${STATUS[s].color};border-radius:50%"></i>${esc(STATUS[s].l)}</span>`).join('')}</div>
    <p class="small muted">${withGps.length} of ${points.length} points have a saved location.</p>
    <h2>Nearest to me</h2>
    <button class="btn block" data-act="near">📍 Find my location &amp; sort by distance</button>
    <ul class="list" id="nearlist" style="margin-top:10px"></ul>`;
  renderNearList();
  if (typeof L === 'undefined') { mapFallback('Map could not load. Showing the list sorted by distance instead.'); return; }

  const map = L.map('map', { zoomControl: true, attributionControl: true });
  currentMap = map;
  let loaded = 0, errors = 0;
  const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, crossOrigin: 'anonymous',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  });
  const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
  const imagery = () => L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, maxNativeZoom: 18,
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics'
  });
  const sat = imagery();
  const satLabels = L.layerGroup([imagery(), L.tileLayer(ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, maxNativeZoom: 18
  })]);
  const bases = { 'Map': street, 'Satellite': sat, 'Satellite + names': satLabels };
  const watch = layer => {
    const each = l => { if (l.on) { l.on('tileload', () => { loaded++; }); l.on('tileerror', () => { errors++; }); } };
    if (layer.eachLayer) layer.eachLayer(each); else each(layer);
  };
  Object.values(bases).forEach(watch);
  let chosen = 'Map';
  try { chosen = localStorage.getItem('sm2027_maplayer') || 'Map'; } catch (_) { /* ignore */ }
  (bases[chosen] || street).addTo(map);
  L.control.layers(bases, null, { collapsed: false, position: 'topright' }).addTo(map);
  map.on('baselayerchange', e => {
    try { localStorage.setItem('sm2027_maplayer', e.name); } catch (_) { /* ignore */ }
  });
  // drawn first, so the point pins sit on top of it
  if (myPos) L.circleMarker([myPos.lat, myPos.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#1565c0', fillOpacity: 1 }).addTo(map).bindPopup('You are here');
  withGps.forEach(p => {
    const st = statusOf(p);
    L.circleMarker([p.gps.lat, p.gps.lng], { radius: 11, color: '#ffffff', weight: 3, fillColor: STATUS[st].color, fillOpacity: 1 })
      .addTo(map)
      .bindPopup(`<b>${esc(p.id)}</b><br>${esc(LOCS[p.loc])} · ${esc(TYPES[p.type].name)}<br>${badge(st)}
        ${p.note ? `<br><span>${esc(p.note.slice(0, 80))}</span>` : ''}
        <br><a class="btn primary" href="#/point/${encodeURIComponent(p.id)}">Open</a>`);
  });
  if (withGps.length) {
    map.fitBounds(L.latLngBounds(withGps.map(p => [p.gps.lat, p.gps.lng])).pad(0.2), { maxZoom: 17 });
  } else {
    map.setView([21.74, 88.12], 10); // Sagar Island area
  }
  setTimeout(() => map.invalidateSize(), 200);
  const check = () => {
    if (currentMap !== map) return;
    if (loaded === 0) mapFallback(navigator.onLine === false
      ? 'You are offline, so map tiles cannot load. Pins still show positions. Use the list below (sorted by distance).'
      : 'Map tiles are not loading (weak network). Pins still show positions. Use the list below (sorted by distance).');
  };
  setTimeout(check, navigator.onLine === false ? 2500 : 9000);
}
function mapFallback(msg) {
  const n = $('#mapnote');
  if (n) n.innerHTML = `<div class="banner" style="margin:0 0 10px">${esc(msg)}</div>`;
  if (!myPos) findNear();
}
function renderNearList() {
  const box = $('#nearlist'); if (!box) return;
  const withGps = points.filter(p => p.gps);
  let list;
  if (myPos) list = withGps.map(p => ({ p, d: distM(myPos, p.gps), b: bearing(myPos, p.gps) })).sort((a, b) => a.d - b.d);
  else list = withGps.slice().sort(cmpPoints).map(p => ({ p }));
  box.innerHTML = (myPos ? `<li class="small muted" style="margin-bottom:6px">Your position: ±${Math.round(myPos.acc)} m, ${esc(fmtTime(myPos.at))}</li>` : '') +
    (list.length ? list.slice(0, 60).map(({ p, d, b }) => `<li><a class="item ${statusOf(p) === 'problem' ? 'problem' : ''}" href="#/point/${encodeURIComponent(p.id)}">
      <div><div class="id">${esc(p.id)}</div><div class="sub">${esc(LOCS[p.loc])}${d != null ? ` · <b>${esc(fmtDist(d))} ${esc(b)}</b>` : ''}</div></div>${badge(statusOf(p))}</a></li>`).join('')
      : '<li class="empty">No points have a saved location yet. Open a point and tap "Save my current location".</li>');
}
async function findNear(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Getting GPS fix…'; }
  try {
    await getPosition();
    renderNearList();
    if (currentMap) L.circleMarker([myPos.lat, myPos.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#1565c0', fillOpacity: 1 }).addTo(currentMap).bindPopup('You are here').bringToBack();
  } catch (e) { toast('⚠ ' + e.message, 5000); }
  if (btn) { btn.disabled = false; btn.innerHTML = '📍 Find my location &amp; sort by distance'; }
}

/* ---------------- Reports ---------------- */
function buildReport() {
  const today = todayIST();
  const c = countStatus(points);
  const checked = points.filter(isCheckedToday).length;
  const L1 = [];
  L1.push('*Gangasagar Mela 2027 – Wi-Fi / Charging Kiosk / LED Line Status*');
  L1.push(`Date: ${fmtDayY(today)}, ${fmtTime(nowISO())} IST`);
  L1.push('');
  L1.push(`Total points: ${c.total}${c.total > ISP_LINES ? ` (⚠ over ${ISP_LINES} ISP lines)` : ''}`);
  L1.push(`All OK: ${c.ok} | Pending: ${c.pending} | Problems: ${c.problem} | Not live yet: ${c.notlive}`);
  L1.push(`Checked today: ${checked}/${c.total}`);
  TYPE_ORDER.forEach(t => {
    const tc = countStatus(points.filter(p => p.type === t));
    if (tc.total) L1.push(`${TYPES[t].plural}: ${tc.ok}/${tc.total} OK${tc.problem ? `, ${tc.problem} problem` : ''}${tc.notlive ? `, ${tc.notlive} not live` : ''}`);
  });
  L1.push('');
  L1.push('*Progress by location*');
  LOC_ORDER.forEach(loc => {
    const lc = countStatus(points.filter(p => p.loc === loc));
    if (!lc.total) return;
    const pct = Math.round(lc.ok / lc.total * 100);
    L1.push(`${LOCS[loc]}: ${lc.ok}/${lc.total} OK (${pct}%)` +
      (lc.problem ? `, ${lc.problem} problem` : '') + (lc.pending ? `, ${lc.pending} pending` : '') + (lc.notlive ? `, ${lc.notlive} not live` : ''));
  });
  const probs = points.filter(p => p.problem).sort(cmpPoints);
  L1.push('');
  L1.push(`*Problems (${probs.length})*`);
  if (!probs.length) L1.push('None');
  probs.forEach((p, i) => {
    const notOk = CHECKS[p.type].filter(ch => !p.checks[ch.k]).map(ch => ch.l);
    L1.push(`${i + 1}. ${p.id} (${LOCS[p.loc]}, ${TYPES[p.type].name})` +
      (p.note ? ` – ${p.note.replace(/\s+/g, ' ').trim()}` : '') +
      (notOk.length ? ` [Not OK: ${notOk.join(', ')}]` : ''));
  });
  L1.push('');
  L1.push('— Site Supervisor, PHE Dte, South 24 Pgs Mech. Division');
  return L1.join('\n');
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '-1000px';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch (__) { /* ignore */ }
    ta.remove(); return ok;
  }
}
async function shareReport() {
  const text = buildReport();
  if (navigator.share) {
    try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  toast(await copyText(text) ? 'Report copied. Open WhatsApp and paste it.' : 'Could not copy. Select the text below and copy it.', 4000);
}
function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function shareFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return 'shared'; } catch (e) {
      if (e.name === 'AbortError') return 'cancelled';
    }
  }
  download(blob, filename);
  return 'downloaded';
}
function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; // stop Excel formulas
  return '"' + s.replace(/"/g, '""') + '"';
}
function allCheckDefs() {
  const seen = new Map();
  TYPE_ORDER.forEach(t => CHECKS[t].forEach(c => { if (!seen.has(c.k)) seen.set(c.k, c.l); }));
  return Array.from(seen, ([k, l]) => ({ k, l }));
}
function buildCSV() {
  const defs = allCheckDefs();
  const head = ['ID', 'Type', 'Location', 'Go-live', 'Status', ...defs.map(d => d.l), 'Not working', 'Speed (Mbps)', 'Note',
    'Latitude', 'Longitude', 'GPS accuracy (m)', 'Last checked (IST)', 'Photos', 'Added later'];
  const rows = points.slice().sort(cmpPoints).map(p => {
    const keys = CHECKS[p.type].map(c => c.k);
    return [p.id, TYPES[p.type].name, LOCS[p.loc], fmtDayY(p.goLive), STATUS[statusOf(p)].l,
      ...defs.map(d => keys.includes(d.k) ? (p.checks[d.k] ? 'Yes' : 'No') : ''),
      p.problem ? 'Yes' : 'No', p.speed == null ? '' : p.speed, p.note,
      p.gps ? p.gps.lat.toFixed(6) : '', p.gps ? p.gps.lng.toFixed(6) : '', p.gps ? Math.round(p.gps.acc) : '',
      p.lastChecked ? fmtDateTime(p.lastChecked) : '', p.photos.length, p.added ? 'Yes' : 'No'];
  });
  return '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}
async function buildHistoryCSV() {
  const defs = allCheckDefs();
  const recs = (await getAll('history')).sort((a, b) => a.date.localeCompare(b.date) || a.pointId.localeCompare(b.pointId));
  const head = ['Date', 'ID', 'Status', ...defs.map(d => d.l), 'Not working', 'Speed (Mbps)', 'Note', 'Re-checked that day'];
  const rows = recs.map(r => {
    const p = byId(r.pointId);
    const keys = p ? CHECKS[p.type].map(c => c.k) : Object.keys(r.checks);
    return [fmtDayY(r.date), r.pointId, STATUS[r.status] ? STATUS[r.status].l : r.status,
      ...defs.map(d => keys.includes(d.k) ? (r.checks[d.k] ? 'Yes' : 'No') : ''),
      r.problem ? 'Yes' : 'No', r.speed == null ? '' : r.speed, r.note, r.checked ? 'Yes' : 'No'];
  });
  return '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}

/* Backup / restore */
function blobToDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
}
function dataURLToBlob(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error('Bad photo data in backup');
  const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: m[1] || 'image/jpeg' });
}
/* Backup is due if none for 24 h, or none yet today after 6 pm IST. Returns the reason text or ''. */
function backupDue() {
  if (!points.some(p => p.lastChecked)) return '';
  if (!meta.lastBackup) return 'You have not made a backup yet.';
  if (hoursSince(meta.lastBackup) > 24) return 'No backup for over 24 hours.';
  const hour = Number(istParts(new Date()).hour);
  if (hour >= 18 && dateOfISO(meta.lastBackup) !== todayIST() && dataVer > 0) return "Evening: save today's backup.";
  return '';
}
const backupFresh = () => !!(preparedBackup && preparedBackup.ver === dataVer);
let building = null;
async function buildBackup() {
  if (building) return building;
  building = (async () => {
    const ver = dataVer;
    const [pts, hist, photos, metas] = await Promise.all([getAll('points'), getAll('history'), getAll('photos'), getAll('meta')]);
    const ph = [];
    for (const r of photos) ph.push({ id: r.id, pointId: r.pointId, at: r.at, data: await blobToDataURL(r.blob) });
    const data = { app: APP_ID, format: 1, exportedAt: nowISO(), points: pts, history: hist, photos: ph,
      meta: metas.filter(m => ['seeded', 'roundDate'].includes(m.k)) }; // never export the Drive key
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const p = istParts(new Date());
    preparedBackup = { blob, ver, points: pts.length, photos: ph.length,
      name: `sagar-mela-2027-backup-${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}.json` };
    return preparedBackup;
  })();
  try { return await building; } finally { building = null; }
}
/* Prepare the backup file quietly in the background when one is due, so the reminder needs one tap. */
let bgTimer = null, bgLast = 0;
function scheduleBgBackup() {
  clearTimeout(bgTimer);
  if (!db || !backupDue() || backupFresh()) return;
  const wait = Math.max(15000, 10 * 60000 - (Date.now() - bgLast)); // at most every 10 min, 15 s after the last change
  bgTimer = setTimeout(async () => {
    if (!backupDue() || backupFresh() || pendingSaves.size) return;
    bgLast = Date.now();
    try { await buildBackup(); renderBanners(); showBackupReady(); } catch (e) { console.warn('background backup failed', e); }
  }, wait);
}
function showBackupReady() {
  const box = $('#backupready');
  if (!box) return;
  if (!backupFresh()) { box.innerHTML = ''; return; }
  const b = preparedBackup;
  box.innerHTML = `<div class="banner" style="margin:10px 0"><span>Backup ready: ${b.points} points, ${b.photos} photos,
      ${(b.blob.size / 1048576).toFixed(1)} MB.</span></div>
      <button class="btn primary block" data-act="save-backup">Save / send backup file</button>
      <p class="small muted">Tip: choose "Save to Files" (On My iPhone or iCloud Drive), or send it to yourself on WhatsApp / Google Drive.</p>`;
}
async function prepareBackup(btn) {
  flushSaves();
  btn.disabled = true; btn.textContent = 'Preparing backup…';
  try {
    await buildBackup();
    btn.textContent = 'Make backup file';
    btn.disabled = false;
    showBackupReady();
  } catch (e) {
    console.error(e);
    btn.disabled = false; btn.textContent = 'Make backup file';
    toast('⚠ Backup failed: ' + (e.message || e), 5000);
  }
}
async function saveBackup() {
  if (!preparedBackup) return;
  const r = await shareFile(preparedBackup.blob, preparedBackup.name);
  if (r !== 'cancelled') {
    await setMeta('lastBackup', nowISO());
    renderBanners();
    const lb = $('#lastbackup'); if (lb) lb.textContent = fmtDateTime(meta.lastBackup);
    toast('Backup saved ✓');
  }
}
async function restoreBackup(file) {
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast('⚠ This is not a valid backup file.', 5000); return; }
  const photos = data && Array.isArray(data.photos) ? data.photos : [];
  await restoreData(data, 'Backup', photos.length, async () => photos);
}
/* Replace all data with a backup. getPhotos() is only called after the person confirms. */
async function restoreData(data, label, photoCount, getPhotos) {
  if (!data || data.app !== APP_ID || !Array.isArray(data.points)) { toast('⚠ This file is not a Sagar Mela 2027 backup.', 5000); return; }
  const idRe = /^[A-Z]{3}-[KWL]\d{2,3}$/;
  const pts = data.points.filter(p => p && idRe.test(p.id) && LOCS[p.loc] && TYPES[p.type] && /^\d{4}-\d{2}-\d{2}$/.test(p.goLive))
    .map(p => ({
      id: p.id, loc: p.loc, type: p.type, num: Number(p.num) || parseInt(p.id.slice(5), 10), goLive: p.goLive,
      checks: (p.checks && typeof p.checks === 'object') ? Object.fromEntries(CHECKS[p.type].map(c => [c.k, !!p.checks[c.k]])) : {},
      problem: !!p.problem, note: typeof p.note === 'string' ? p.note : '',
      speed: typeof p.speed === 'number' && isFinite(p.speed) ? p.speed : null,
      photos: Array.isArray(p.photos) ? p.photos.filter(x => typeof x === 'string').slice(0, MAX_PHOTOS) : [],
      gps: p.gps && isFinite(p.gps.lat) && isFinite(p.gps.lng) ? { lat: +p.gps.lat, lng: +p.gps.lng, acc: +p.gps.acc || 0, at: String(p.gps.at || '') } : null,
      lastChecked: p.lastChecked || null, checkedBefore: p.checkedBefore || null,
      dayBase: p.dayBase && typeof p.dayBase === 'object' && p.dayBase.checks ? p.dayBase : null, added: !!p.added, created: p.created || nowISO(), updated: p.updated || nowISO()
    }));
  if (!pts.length) { toast('⚠ Backup has no valid points.', 5000); return; }
  const ok = await confirmBox('Restore backup?',
    `<p>${esc(label)} from <b>${esc(data.exportedAt ? fmtDateTime(data.exportedAt) : 'unknown date')}</b>:
     ${pts.length} points, ${photoCount} photos.</p>
     <p><b>All data on this phone will be replaced</b> by this backup.</p>`, 'Replace & restore', true);
  if (!ok) return;
  try {
    toast('Restoring…', 60000);
    const photos = (await getPhotos()) || [];
    const photoRecs = [];
    for (const ph of photos) {
      if (!ph || typeof ph.id !== 'string' || typeof ph.data !== 'string') continue;
      photoRecs.push({ id: ph.id, pointId: String(ph.pointId || ''), at: ph.at || nowISO(), blob: dataURLToBlob(ph.data) });
    }
    const photoIds = new Set(photoRecs.map(r => r.id));
    pts.forEach(p => { p.photos = p.photos.filter(id => photoIds.has(id)); });
    const hist = (Array.isArray(data.history) ? data.history : []).filter(h => h && idRe.test(h.pointId) && /^\d{4}-\d{2}-\d{2}$/.test(h.date))
      .map(h => ({ key: `${h.pointId}|${h.date}`, pointId: h.pointId, date: h.date, checks: h.checks || {}, problem: !!h.problem,
        note: typeof h.note === 'string' ? h.note : '', speed: typeof h.speed === 'number' ? h.speed : null,
        status: STATUS[h.status] ? h.status : 'pending', checked: !!h.checked, at: h.at || nowISO() }));
    const metas = (Array.isArray(data.meta) ? data.meta : []).filter(m => m && ['seeded', 'roundDate'].includes(m.k));
    try { await takeSnapshot('before-restore'); } catch (e) { console.warn(e); }
    await runTx(['points', 'history', 'photos', 'meta'], t => {
      ['points', 'history', 'photos'].forEach(s => t.objectStore(s).clear());
      pts.forEach(p => t.objectStore('points').put(p));
      hist.forEach(h => t.objectStore('history').put(h));
      photoRecs.forEach(r => t.objectStore('photos').put(r));
      metas.forEach(m => t.objectStore('meta').put({ k: m.k, v: m.v }));
    });
    points = pts;
    metas.forEach(m => { meta[m.k] = m.v; });
    lastListOrder = [];
    writeMirror();
    toast(`Restored ${pts.length} points and ${photoRecs.length} photos ✓`, 4000);
    render();
    return true;
  } catch (e) {
    console.error(e);
    toast('⚠ Restore failed: ' + (e.message || e) + '. Your old data was not changed.', 6000);
  }
}

async function renderReports(v) {
  setTitle('Reports');
  const text = buildReport();
  v.innerHTML = `
    <h2 style="margin-top:0">Today's report</h2>
    <button class="btn primary block" data-act="share-report">Share today's report (WhatsApp)</button>
    <div class="row" style="margin-top:8px"><button class="btn" data-act="copy-report">Copy text</button></div>
    <details style="margin-top:10px"><summary style="min-height:48px;display:flex;align-items:center;font-weight:700">Preview report</summary>
      <pre class="report">${esc(text)}</pre></details>

    <h2>Excel</h2>
    <div class="row">
      <button class="btn" data-act="csv">Export CSV (all points)</button>
      <button class="btn" data-act="csv-hist">Export history CSV</button>
    </div>

    <h2>Backup</h2>
    <p class="small">Last backup: <b id="lastbackup">${meta.lastBackup ? esc(fmtDateTime(meta.lastBackup)) : 'never'}</b>.
      Make one every evening and keep it in Files / Google Drive / WhatsApp.</p>
    <button class="btn primary block" data-act="make-backup">Make backup file</button>
    <div id="backupready"></div>
    <label class="btn block" style="margin-top:10px">Restore from backup file…
      <input type="file" id="restorein" accept="application/json,.json" style="display:none"></label>

    <h2>Google Drive auto-backup</h2>
    <p class="small">When this is on, every change is saved to a folder called <b>Sagar Mela 2027 Backups</b> in your Google Drive
      about 30 seconds later (or as soon as there is internet). Photos are uploaded too.</p>
    <div id="drivebox"></div>

    <h2>Automatic safety copies</h2>
    <p class="small">The app saves a copy of all ticks, notes and GPS <b>every hour</b> while you work, and keeps them for 20 days
      (photos are not copied again – they stay on the phone). Use these to undo a mistake.
      They live inside the app, so still make the backup file above every evening in case the phone is lost.</p>
    <ul class="list" id="snaplist"><li class="muted">Loading…</li></ul>

    <h2>Daily round &amp; points</h2>
    <div class="row">
      <button class="btn" data-act="start-round">Start today's round</button>
      <button class="btn" data-act="add-points">+ Add kiosk</button>
    </div>

    <h2>Phone storage</h2>
    <p class="small" id="storageinfo">Checking…</p>
    <p><a class="btn block" href="help.html">Staff guide / help</a></p>
    <p class="small muted">Sagar Mela 2027 tracker · data is kept on this phone${driveOn() ? ' and copied to your own Google Drive' : ' only'}.</p>`;
  $('#restorein').addEventListener('change', e => { restoreBackup(e.target.files[0]); e.target.value = ''; });
  showBackupReady();
  renderDriveSection();
  renderSnapList(false);
  const si = $('#storageinfo');
  try {
    const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    const nPh = points.reduce((s, p) => s + p.photos.length, 0);
    if (si) si.innerHTML = `${nPh} photos stored. ` + (est ? `Using ${(est.usage / 1048576).toFixed(1)} MB${est.quota ? ` of about ${(est.quota / 1048576 / 1024).toFixed(1)} GB available` : ''}. ` : '') +
      (persisted ? '✓ Storage is marked permanent.' : 'Storage not yet marked permanent (normal on iPhone until the app is on the Home Screen).');
  } catch (_) { if (si) si.textContent = ''; }
}

/* ---------------- Automatic safety copies ---------------- */
const SNAP_EVERY_MIN = 60, SNAP_KEEP_RECENT = 24, SNAP_KEEP_DAYS = 20;
let snapTimer = null, lastSnapVer = -1;
function scheduleAutoSnap() {
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => {
    if (hoursSince(meta.lastSnap) * 60 >= SNAP_EVERY_MIN) takeSnapshot('auto').catch(e => console.warn(e));
  }, 3000);
}
async function takeSnapshot(reason) {
  if (!db || !points.length) return null;
  const at = nowISO();
  const rec = { id: at + '#' + uid(), at, reason: reason || 'auto', roundDate: meta.roundDate || null,
    points: JSON.parse(JSON.stringify(points)) };
  await runTx(['snapshots', 'meta'], t => {
    t.objectStore('snapshots').put(rec);
    t.objectStore('meta').put({ k: 'lastSnap', v: rec.at });
  });
  meta.lastSnap = rec.at;
  lastSnapVer = dataVer;
  await pruneSnapshots();
  return rec;
}
async function listSnapshots() {
  const keys = await reqP(db.transaction('snapshots').objectStore('snapshots').getAllKeys());
  return keys.sort().reverse();
}
async function pruneSnapshots() {
  const ids = await listSnapshots();
  const keep = new Set(ids.slice(0, SNAP_KEEP_RECENT));
  const cutoff = Date.now() - SNAP_KEEP_DAYS * 86400000;
  const seenDay = new Set();
  ids.forEach(id => { // newest first: keep the last copy of each day
    const t = id.slice(0, 24); // ISO time part of the id
    const d = dateOfISO(t);
    if (!seenDay.has(d) && new Date(t).getTime() >= cutoff) { keep.add(id); seenDay.add(d); }
  });
  const del = ids.filter(id => !keep.has(id));
  if (del.length) await runTx(['snapshots'], t => del.forEach(id => t.objectStore('snapshots').delete(id)));
}
async function renderSnapList(all) {
  const box = $('#snaplist'); if (!box) return;
  const ids = await listSnapshots();
  if (!$('#snaplist')) return;
  if (!ids.length) { box.innerHTML = '<li class="empty">No safety copies yet. The first one is made after your first change.</li>'; return; }
  const shown = all ? ids : ids.slice(0, 5);
  const recs = await Promise.all(shown.map(id => getOne('snapshots', id)));
  box.innerHTML = recs.filter(Boolean).map(r => {
    const prob = r.points.filter(p => p.problem).length;
    const ticks = r.points.reduce((n, p) => n + Object.values(p.checks || {}).filter(Boolean).length, 0);
    const why = r.reason === 'before-restore' ? ' · made before a restore' : r.reason === 'before-round' ? " · made before starting a round" : r.reason === 'before-reset' ? ' · made before a Reset' : '';
    return `<li class="item"><div><div style="font-weight:800">${esc(fmtDateTime(r.at))}</div>
      <div class="sub">${r.points.length} points · ${ticks} ticks · ${prob} problems${esc(why)}</div></div>
      <button class="btn" style="flex:none;min-height:48px" data-act="restore-snap" data-id="${esc(r.id)}">Restore</button></li>`;
  }).join('') + (!all && ids.length > shown.length
    ? `<li><button class="btn block" data-act="more-snaps">Show all ${ids.length} copies</button></li>` : '');
}
async function restoreSnapshot(id) {
  const snap = await getOne('snapshots', id);
  if (!snap) { toast('That copy is no longer available.'); return; }
  const ok = await confirmBox('Go back to this copy?',
    `<p>All points will go back to how they were on <b>${esc(fmtDateTime(snap.at))}</b> (ticks, problem flags, notes, speed, GPS).</p>
     <p>Your current data is saved as a new safety copy first, so you can undo this.</p>`, 'Restore copy', true);
  if (!ok) return;
  flushSaves();
  try {
    await takeSnapshot('before-restore');
    const photoIds = new Set(await reqP(db.transaction('photos').objectStore('photos').getAllKeys()));
    const pts = snap.points.map(p => Object.assign({}, p, { photos: (p.photos || []).filter(x => photoIds.has(x)) }));
    await runTx(['points'], t => {
      t.objectStore('points').clear();
      pts.forEach(p => t.objectStore('points').put(p));
    });
    points = pts;
    lastListOrder = [];
    writeMirror();
    toast(`Restored the copy from ${fmtDateTime(snap.at)} ✓`, 4000);
    render();
  } catch (e) { console.error(e); toast('⚠ Could not restore: ' + (e.message || e), 6000); }
}

/* ---------------- Google Drive auto-backup ----------------
   The phone sends data to a small Google Apps Script in the user's own Google account,
   which saves the files into a "Sagar Mela 2027 Backups" folder in their Drive.
   No Google login is needed in the app; a secret key protects the script. */
const DRIVE_DELAY_MS = 30000;
let driveTimer = null, driveBusy = false, driveFails = 0, driveState = '';
const driveOn = () => !!(meta.driveUrl && meta.driveKey && meta.driveEnabled);
function driveKey() {
  if (!meta.driveKey) {
    const a = new Uint8Array(18); crypto.getRandomValues(a);
    meta.driveKey = Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
    setMeta('driveKey', meta.driveKey).catch(() => {});
  }
  return meta.driveKey;
}
function driveScript(key) {
  return `// Sagar Mela 2027 – Google Drive backup helper. Paste ALL of this into script.google.com
const KEY = '${key || driveKey()}';            // must match the key shown in the app
const FOLDER = 'Sagar Mela 2027 Backups';

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const req = JSON.parse(e.postData.contents);
    if (req.key !== KEY) return out_({ ok: false, error: 'Wrong key' });
    const root = folder_(DriveApp.getRootFolder(), FOLDER);
    if (req.type === 'ping') {
      const it = root.getFilesByName('latest-data.json');
      return out_({ ok: true, folder: root.getUrl(), latest: it.hasNext() ? it.next().getLastUpdated().toISOString() : null });
    }
    if (req.type === 'data') {
      save_(root, 'latest-data.json', req.json);
      save_(folder_(root, 'Daily copies'), 'data-' + req.day + '.json', req.json);
      return out_({ ok: true });
    }
    if (req.type === 'photo') {
      const pf = folder_(root, 'Photos');
      const name = req.pointId + '_' + req.id + '.jpg';
      if (!pf.getFilesByName(name).hasNext()) {
        pf.createFile(Utilities.newBlob(Utilities.base64Decode(req.data), 'image/jpeg', name));
      }
      return out_({ ok: true });
    }
    if (req.type === 'getLatest') {
      const it = root.getFilesByName('latest-data.json');
      if (!it.hasNext()) return out_({ ok: false, error: 'No backup in Drive yet' });
      const names = [];
      const ph = root.getFoldersByName('Photos');
      if (ph.hasNext()) { const f = ph.next().getFiles(); while (f.hasNext()) names.push(f.next().getName()); }
      return out_({ ok: true, json: it.next().getBlob().getDataAsString(), photos: names });
    }
    if (req.type === 'getPhoto') {
      const ph = root.getFoldersByName('Photos');
      const it = ph.hasNext() ? ph.next().getFilesByName(String(req.name)) : null;
      if (!it || !it.hasNext()) return out_({ ok: false, error: 'Photo not found' });
      return out_({ ok: true, data: Utilities.base64Encode(it.next().getBlob().getBytes()) });
    }
    return out_({ ok: false, error: 'Unknown request' });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
function doGet() { return out_({ ok: true, info: 'Sagar Mela 2027 backup helper is running.' }); }
function folder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function save_(folder, name, text) {
  const it = folder.getFilesByName(name);
  if (it.hasNext()) it.next().setContent(text); else folder.createFile(name, text, 'application/json');
}
function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
}
async function drivePost(body, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs || 90000);
  try {
    const res = await fetch(meta.driveUrl, {
      method: 'POST', redirect: 'follow', signal: ctl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // "simple" request: no CORS pre-check
      body: JSON.stringify(Object.assign({ key: meta.driveKey }, body))
    });
    const txt = await res.text();
    let out;
    try { out = JSON.parse(txt); } catch (_) {
      throw new Error(/<html/i.test(txt) ? 'Script not reachable – check it is deployed with access "Anyone"' : 'Bad reply from script');
    }
    if (!out.ok) throw new Error(out.error || 'Script error');
    return out;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Timed out (weak network)');
    if (e instanceof TypeError) throw new Error('No connection to Google');
    throw e;
  } finally { clearTimeout(t); }
}
function scheduleDriveSync(delay) {
  if (!driveOn()) return;
  clearTimeout(driveTimer);
  driveTimer = setTimeout(driveSync, delay == null ? DRIVE_DELAY_MS : delay);
}
function setDriveState(s) { driveState = s; const el = $('#drivestatus'); if (el) el.innerHTML = driveStatusHtml(); const d = $('#drivedash'); if (d) d.innerHTML = driveDashHtml(); }
async function driveSync() {
  if (!driveOn() || driveBusy) return;
  if (meta.driveHold) { setDriveState('hold'); return; } // Drive has data from another phone – don't overwrite
  if (navigator.onLine === false) { setDriveState('offline'); return; } // the "online" event restarts it
  driveBusy = true; setDriveState('uploading');
  try {
    flushSaves();
    const ver = dataVer;
    const needData = meta.driveSyncedVer !== ver || meta.driveSyncedRun !== RUN_ID;
    if (needData) {
      const [pts, hist, metas] = await Promise.all([getAll('points'), getAll('history'), getAll('meta')]);
      const json = JSON.stringify({ app: APP_ID, format: 1, exportedAt: nowISO(), points: pts, history: hist, photos: [],
        meta: metas.filter(m => ['seeded', 'roundDate'].includes(m.k)) });
      await drivePost({ type: 'data', json, day: todayIST() });
      meta.driveSyncedVer = ver; meta.driveSyncedRun = RUN_ID;
    }
    // Photos: each one is uploaded once
    const sent = new Set(meta.drivePhotos || []);
    const photos = await getAll('photos');
    for (const r of photos) {
      if (sent.has(r.id)) continue;
      const dataUrl = await blobToDataURL(r.blob);
      await drivePost({ type: 'photo', id: r.id, pointId: r.pointId, data: dataUrl.slice(dataUrl.indexOf(',') + 1) });
      sent.add(r.id);
      await setMeta('drivePhotos', Array.from(sent));
    }
    await setMeta('driveLast', nowISO());
    await setMeta('lastBackup', meta.driveLast); // counts as a backup (data is safe off the phone)
    driveFails = 0; driveBusy = false;
    setDriveState('ok'); renderBanners();
    if (dataVer !== ver) scheduleDriveSync(); // more changes came in while uploading
  } catch (e) {
    driveBusy = false; driveFails++;
    await setMeta('driveError', (e.message || String(e)) + ' (' + fmtDateTime(nowISO()) + ')').catch(() => {});
    setDriveState('error');
    scheduleDriveSync([60, 120, 300, 600][Math.min(driveFails - 1, 3)] * 1000); // try again later
  }
}
const RUN_ID = uid(); // forces one full data upload each time the app starts
window.addEventListener('online', () => scheduleDriveSync(2000));
function driveDashHtml() {
  if (!driveOn()) return '';
  return `<p class="small" style="margin:4px 0 0">Google Drive backup: ${driveStatusHtml()}</p>`;
}
function driveStatusHtml() {
  if (!meta.driveUrl || !meta.driveEnabled) return '<b>Off</b>';
  const last = meta.driveLast ? `last saved <b>${esc(fmtDateTime(meta.driveLast))}</b>` : 'not saved yet';
  if (meta.driveHold) return `<span style="color:var(--bad)">⏸ Paused – Google Drive already has a backup from another phone or an earlier install.
    Tap <b>Restore from Google Drive</b> to get it, or <b>Save to Drive now</b> to replace it with this phone's data.</span>`;
  if (driveState === 'uploading') return `⏳ Saving to Drive… (${last})`;
  if (driveState === 'offline') return `📵 Waiting for internet – will save automatically (${last})`;
  if (driveState === 'error') return `<span style="color:var(--bad)">⚠ Could not save: ${esc(meta.driveError || '')}.</span> Will retry. (${last})`;
  const pending = meta.driveSyncedVer !== dataVer && dataVer > 0;
  return pending ? `⏳ Changes will be saved in a few seconds (${last})` : `✓ Up to date – ${last}`;
}
function renderDriveSection() {
  const box = $('#drivebox'); if (!box) return;
  driveKey();
  box.innerHTML = `
    <p class="small">Status: <span id="drivestatus">${driveStatusHtml()}</span></p>
    ${meta.driveEnabled ? `
      <div class="row"><button class="btn primary" data-act="drive-now">Save to Drive now</button>
      <button class="btn" data-act="drive-off">Turn off</button></div>
      <div class="row" style="margin-top:8px"><button class="btn" data-act="drive-restore">Restore from Google Drive</button></div>
      <details style="margin-top:8px"><summary style="min-height:48px;display:flex;align-items:center;font-weight:700">Setup details</summary>
        <p class="small">Script address: <span style="word-break:break-all">${esc(meta.driveUrl)}</span></p>
        <button class="btn block" data-act="drive-copy">Copy setup script again</button></details>`
    : `
      <p class="small">One-time setup (about 10 minutes, easiest on a computer). Full steps are in the Staff guide.</p>
      <ol class="small" style="padding-left:20px">
        <li>Tap <b>Send setup script</b> and send it to yourself (WhatsApp / email), or <b>Copy</b> it.</li>
        <li>Open <b>script.google.com</b> → <b>New project</b>, delete what is there, paste the script, tap Save.</li>
        <li><b>Deploy → New deployment</b> → type <b>Web app</b>, Execute as <b>Me</b>, Who has access <b>Anyone</b> → Deploy → allow access.</li>
        <li>Copy the <b>Web app URL</b> (ends with <b>/exec</b>) and paste it below.</li>
      </ol>
      <div class="row"><button class="btn" data-act="drive-share">Send setup script</button><button class="btn" data-act="drive-copy">Copy script</button></div>
      <label class="f" for="drivekey">Key</label>
      <input type="text" id="drivekey" value="${esc(meta.driveKey)}" autocomplete="off" autocapitalize="off" spellcheck="false" style="font-family:monospace;font-size:16px">
      <p class="small muted" style="margin:4px 0 0">Leave as it is for a new setup. On a new phone, paste the key from the
        <code>const KEY = '…'</code> line of your existing script.</p>
      <label class="f" for="driveurl">Web app URL</label>
      <input type="text" id="driveurl" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(meta.driveUrl || '')}" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button class="btn primary block" style="margin-top:8px" data-act="drive-connect">Test &amp; turn on</button>`}`;
}
function formKey() { const f = $('#drivekey'); const v = f ? f.value.trim() : ''; return /^[A-Za-z0-9_-]{8,128}$/.test(v) ? v : driveKey(); }
async function driveConnect(btn) {
  const url = ($('#driveurl').value || '').trim();
  if (!/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec(\?.*)?$/.test(url)) {
    toast('Paste the Web app URL from Apps Script. It starts with https://script.google.com and ends with /exec', 6000); return;
  }
  const key = ($('#drivekey').value || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) { toast('The key should be letters and numbers only (no spaces or quotes).', 5000); return; }
  btn.disabled = true; btn.textContent = 'Testing…';
  const oldUrl = meta.driveUrl, oldKey = meta.driveKey;
  meta.driveUrl = url; meta.driveKey = key;
  try {
    const r = await drivePost({ type: 'ping' }, 45000);
    await setMeta('driveUrl', url);
    await setMeta('driveKey', key);
    await setMeta('driveEnabled', true);
    await setMeta('drivePhotos', []);
    meta.driveSyncedVer = null;
    const phoneEmpty = !points.some(p => p.lastChecked);
    if (r.latest && phoneEmpty) {
      await setMeta('driveHold', true);
      renderDriveSection();
      if (await confirmBox('Backup found in Google Drive',
        `<p>Your Drive already has a backup (last saved <b>${esc(fmtDateTime(r.latest))}</b>). This phone has no data yet.</p>
         <p>Restore the Drive backup to this phone now?</p>`, 'Restore now')) await driveRestore();
      return;
    }
    await setMeta('driveHold', false);
    toast('✓ Connected to Google Drive. Saving your data now…', 4000);
    renderDriveSection();
    driveSync();
  } catch (e) {
    meta.driveUrl = oldUrl; meta.driveKey = oldKey;
    btn.disabled = false; btn.textContent = 'Test & turn on';
    toast('⚠ Not connected: ' + e.message + (/Wrong key/.test(e.message) ? '. Copy the setup script again – the key changed.' : ''), 7000);
  }
}
async function driveRestore() {
  if (navigator.onLine === false) { toast('You are offline. Connect to the internet first.'); return; }
  toast('Fetching backup from Google Drive…', 30000);
  let r;
  try { r = await drivePost({ type: 'getLatest' }); } catch (e) { toast('⚠ ' + e.message, 6000); return; }
  let data;
  try { data = JSON.parse(r.json); } catch (_) { toast('⚠ The Drive backup is damaged.', 5000); return; }
  const names = (r.photos || []).filter(n => /^[A-Z]{3}-[KWL]\d{2,3}_[a-z0-9]+\.jpg$/.test(n));
  toast('', 1);
  const restored = await restoreData(data, 'Google Drive backup', names.length, async () => {
    const out = [];
    for (let i = 0; i < names.length; i++) {
      toast(`Downloading photos ${i + 1}/${names.length}…`, 60000);
      try {
        const ph = await drivePost({ type: 'getPhoto', name: names[i] });
        const m = /^([A-Z]{3}-[KWL]\d{2,3})_([a-z0-9]+)\.jpg$/.exec(names[i]);
        out.push({ id: m[2], pointId: m[1], at: nowISO(), data: 'data:image/jpeg;base64,' + ph.data });
      } catch (e) { console.warn('photo skipped', names[i], e); }
    }
    return out;
  });
  if (!restored) return;
  // photos now on the phone are already in Drive; uploads can carry on safely
  await setMeta('drivePhotos', (await getAll('photos')).map(p => p.id));
  await setMeta('driveHold', false);
  renderDriveSection();
  scheduleDriveSync(1000);
}

/* ---------------- Event delegation ---------------- */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const pid = $('#view').dataset.pid;
  const p = route().view === 'point' ? byId(pid) : null;
  switch (act) {
    case 'tog': {
      if (!p) return;
      const k = el.dataset.k;
      ensureBase(p);
      p.checks[k] = !p.checks[k];
      el.classList.toggle('on', p.checks[k]);
      el.setAttribute('aria-pressed', p.checks[k]);
      el.querySelector('.box').textContent = p.checks[k] ? '✓' : '';
      await savePoint(p); refreshDetailStatus(p);
      break;
    }
    case 'flag': {
      if (!p) return;
      ensureBase(p);
      p.problem = !p.problem;
      el.classList.toggle('on', p.problem);
      el.setAttribute('aria-pressed', p.problem);
      el.querySelector('.box').textContent = p.problem ? '!' : '';
      await savePoint(p); refreshDetailStatus(p);
      if (p.problem && !p.note) { toast('Problem flagged. Add a note saying what is wrong.'); $('#note').focus(); }
      break;
    }
    case 'gps': if (p) saveGps(p, el); break;
    case 'clear-gps': if (p) clearGps(p); break;
    case 'save-point': if (p) savePointNow(p); break;
    case 'reset-point': if (p) resetPoint(p); break;
    case 'drive-copy': toast(await copyText(driveScript(formKey())) ? 'Setup script copied ✓ Paste it in script.google.com' : 'Could not copy'); break;
    case 'drive-share':
      if (navigator.share) { try { await navigator.share({ title: 'Sagar Mela backup script', text: driveScript(formKey()) }); } catch (_) { /* cancelled */ } }
      else toast(await copyText(driveScript(formKey())) ? 'Setup script copied ✓' : 'Could not copy');
      break;
    case 'drive-connect': driveConnect(el); break;
    case 'drive-now':
      if (meta.driveHold) {
        if (!await confirmBox('Replace the Drive backup?', '<p>The backup in Google Drive will be replaced by the data on <b>this phone</b>. (Older daily copies in Drive stay.)</p>', 'Replace', true)) break;
        await setMeta('driveHold', false);
      }
      driveFails = 0; driveSync(); break;
    case 'drive-restore': driveRestore(); break;
    case 'drive-off':
      if (await confirmBox('Turn off Google Drive backup?', 'Files already in your Drive stay there. You can turn it on again any time.', 'Turn off', true)) {
        await setMeta('driveEnabled', false); clearTimeout(driveTimer); driveState = ''; renderDriveSection();
      }
      break;
    case 'del-photo': if (p) deletePhoto(p, el.dataset.ph); break;
    case 'view-photo': viewPhoto(el.dataset.src); break;
    case 'del-point': if (p) deletePoint(p); break;
    case 'ftype': filters.type = el.dataset.v; renderListItems(); break;
    case 'filter-status':
      filters.type = 'all'; filters.loc = 'all'; filters.q = ''; filters.status = el.dataset.st; lastListOrder = []; break;
    case 'filter-loc':
      filters.type = 'all'; filters.status = 'all'; filters.q = ''; filters.loc = el.dataset.loc; lastListOrder = []; break;
    case 'start-round': startRound(); break;
    case 'add-points': addPointsDialog(); break;
    case 'quick-backup':
      if (backupFresh()) { saveBackup(); break; }
      toast('Preparing backup… then tap "Save / send backup file".', 3500);
      // falls through
    case 'goto-backup':
      if (route().view !== 'reports') location.hash = '#/reports';
      setTimeout(() => { const b = $('[data-act=make-backup]'); if (b) { b.scrollIntoView({ block: 'center' }); prepareBackup(b); } }, 150);
      break;
    case 'share-report': shareReport(); break;
    case 'copy-report': toast(await copyText(buildReport()) ? 'Report copied ✓' : 'Could not copy'); break;
    case 'csv': {
      const p2 = istParts(new Date());
      const r = await shareFile(new Blob([buildCSV()], { type: 'text/csv' }), `sagar-mela-2027-points-${p2.year}-${p2.month}-${p2.day}.csv`);
      if (r !== 'cancelled') toast('CSV ready ✓');
      break;
    }
    case 'csv-hist': {
      const p2 = istParts(new Date());
      const csv = await buildHistoryCSV();
      const r = await shareFile(new Blob([csv], { type: 'text/csv' }), `sagar-mela-2027-history-${p2.year}-${p2.month}-${p2.day}.csv`);
      if (r !== 'cancelled') toast('History CSV ready ✓');
      break;
    }
    case 'make-backup': prepareBackup(el); break;
    case 'save-backup': saveBackup(); break;
    case 'restore-snap': restoreSnapshot(el.dataset.id); break;
    case 'more-snaps': renderSnapList(true); break;
    case 'near': findNear(el); break;
    case 'do-update':
      if (swReg && swReg.waiting) { flushSaves(); updateRequested = true; swReg.waiting.postMessage('skipWaiting'); }
      break;
    default: break;
  }
});
window.addEventListener('hashchange', render);

/* ---------------- Service worker ---------------- */
function setupSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateRequested) { updateRequested = false; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js').then(reg => {
    swReg = reg;
    if (reg.waiting) renderBanners();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (w) w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) renderBanners(); });
    });
  }).catch(err => console.warn('SW registration failed', err));
}

/* ---------------- Start-up ---------------- */
async function init() {
  try { db = await openDB(); } catch (e) {
    $('#view').innerHTML = `<div class="banner danger">Cannot open storage on this phone (${esc(e.message)}).
      If you are in Private Browsing, switch it off. Then reopen the app.</div>`;
    return;
  }
  (await getAll('meta')).forEach(m => { meta[m.k] = m.v; });
  points = await getAll('points');
  if (!points.length) {
    let mirror = null;
    try { mirror = JSON.parse(localStorage.getItem('sm2027_mirror') || 'null'); } catch (_) { /* ignore */ }
    if (meta.seeded && Array.isArray(mirror) && mirror.length) {
      points = mirror; // database was lost but the safety copy survived
      points.forEach(p => { p.photos = []; });
      await runTx(['points'], t => points.forEach(p => t.objectStore('points').put(p)));
      toast('Data recovered from safety copy (photos could not be recovered).', 6000);
    } else {
      points = seedPoints();
      await runTx(['points', 'meta'], t => {
        points.forEach(p => t.objectStore('points').put(p));
        t.objectStore('meta').put({ k: 'seeded', v: nowISO() });
      });
      meta.seeded = nowISO();
    }
    writeMirror();
  }
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted().then(p => p || navigator.storage.persist()).catch(() => {});
  }
  // One-off clean-up: points marked "checked today" although nothing is entered on them
  const t0 = todayIST(), fix = points.filter(p => p.lastChecked && dateOfISO(p.lastChecked) === t0 && !p.dayBase && !hasAnyData(p));
  if (fix.length) {
    fix.forEach(p => { p.lastChecked = p.checkedBefore || null; });
    await runTx(['points'], t => fix.forEach(p => t.objectStore('points').put(p)));
    writeMirror();
  }
  render();
  setupSW();
  scheduleDriveSync(3000);
  if (hoursSince(meta.lastSnap) * 60 >= SNAP_EVERY_MIN && points.some(p => p.lastChecked)) takeSnapshot('auto').catch(() => {});
  // Re-check banners every few minutes (new day / backup reminder)
  setInterval(renderBanners, 5 * 60 * 1000);
}
init();
