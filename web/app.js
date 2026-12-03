// Climbcard web page: inputs -> worker -> results. Plain ES modules; the engine runs in
// worker.js. Inputs and the rider profile live in this browser's localStorage, the last ride file
// in IndexedDB. The page shows the race card by default (targets, laps, reserve, checks, finish
// kick); everything for checking the model is folded behind a click. What a viewer leaves open is
// remembered here too.
// The file is never sent anywhere. The one outside call is USGS elevation, made only when the rider
// picks it: the climb's positions go to the USGS 3DEP service (the content security policy allows
// that address and this page's own origin, nothing else).

import { drawOverview, drawProfile } from './charts.js';
import { displayUnits } from '../engine/units.js';
import { sectionsInMiles } from '../engine/course/sections.js';
import { describeComparison } from '../engine/course/elevation.js';
import { dayCeilings, recentFits, val } from '../engine/rider.js';
import { parseTime, MI, FT } from '../engine/format.js';

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const w5 = (P) => 5 * Math.round(P / 5);
const fmtTime = (s) => {
  if (s == null || !isFinite(s)) return '—';
  const r = Math.round(s);
  const h = Math.floor(r / 3600);
  const m = Math.floor((r % 3600) / 60);
  const sec = r % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
};
const signed = (s) => `${s >= 0 ? '+' : '−'}${Math.abs(Math.round(s))} s`;
/** 0.0234 -> "2.3" (a fraction as a percentage, `digits` decimals). */
const percent = (x, digits = 1) => (x * 100).toFixed(digits);
const today = () => new Date().toISOString().slice(0, 10);
const LB = 0.45359237;

// ---------- storage ----------
// Every access is guarded: private windows and cleared storage must still work.
// Storage names keep the project's old prefix so profiles saved before the rename to Climbcard
// still load.
const KEY_INPUTS = 'rp.web.inputs.v1';
const KEY_RIDER = 'rp.web.rider.v1';
const local = {
  get(k) {
    try {
      return JSON.parse(localStorage.getItem(k));
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* storage full or blocked: the page still works for this visit */
    }
  },
};
const files = {
  db() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('ride-planner', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  async run(mode, fn) {
    try {
      const db = await this.db();
      const out = await new Promise((resolve, reject) => {
        const tx = db.transaction('files', mode);
        const req = fn(tx.objectStore('files'));
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return out;
    } catch {
      return null;
    }
  },
  put: (v) => files.run('readwrite', (s) => s.put(v, 'last')),
  get: () => files.run('readonly', (s) => s.get('last')),
  del: () => files.run('readwrite', (s) => s.delete('last')),
};

// ---------- state ----------
const DEFAULT_INPUTS = {
  // find: how the climb is placed in the file (by elevation, end points, a lap, or the whole file).
  seg: {
    name: '',
    length: '',
    lengthUnit: 'mi',
    mode: 'ends',
    start: '',
    end: '',
    elevUnit: 'ft',
    net: '',
    netUnit: 'ft',
    time: '',
    find: 'elev',
    startPt: '',
    endPt: '',
    lap: '',
    reverse: false,
  },
  // The plan's elevation: the file's, the file's checked against USGS ('both'), or USGS ('dem').
  elev: 'file',
  sections: { lengthMi: '', rows: [] },
  secMode: 'typed',
  env: { tempC: '15', capKmh: '', mode: 'dynamic', massStart: false },
  match: 0,
};
const saved = local.get(KEY_INPUTS);
const state = saved
  ? {
      ...structuredClone(DEFAULT_INPUTS),
      ...saved,
      seg: { ...DEFAULT_INPUTS.seg, ...saved.seg },
      env: { ...DEFAULT_INPUTS.env, ...saved.env },
    }
  : structuredClone(DEFAULT_INPUTS);
let rider = local.get(KEY_RIDER);
let defaultRider = null;
let ride = null; // {id, name, size, info}
let lastResult = null;
let lastMs = 0;
let lastReq = null;
let wantRidden = false;
const saveInputs = () => {
  local.set(KEY_INPUTS, state);
  renderSummaries();
};
const saveRider = () => local.set(KEY_RIDER, rider);

// What this viewer has opened: input cards kept open by hand, folded results sections, the extra
// pacing columns, rider sources. Presentation only; nothing here reaches the engine.
const KEY_UI = 'rp.web.ui.v1';
const ui = { cards: {}, det: {}, cols: false, prov: false, hasFile: false };
{
  const u = local.get(KEY_UI);
  if (u && typeof u === 'object') {
    if (u.cards && typeof u.cards === 'object') ui.cards = { ...u.cards };
    if (u.det && typeof u.det === 'object') ui.det = { ...u.det };
    ui.cols = !!u.cols;
    ui.prov = !!u.prov;
    ui.hasFile = !!u.hasFile;
  }
}
const saveUi = () => local.set(KEY_UI, ui);

// ---------- worker: one request in flight, the latest pending one replaces older ones ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
let inflight = null;
let pending = null;
let rideSeq = 0;

worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'loaded') {
    if (!ride || m.id !== ride.id) return;
    ride.info = m.info;
    renderFile();
    foldCards(['file']);
    schedulePlan(0);
  } else if (m.type === 'plan') {
    const req = inflight?.req;
    inflight = null;
    if (!pending) onPlan(m.result, m.ms, req);
    pump();
  } else if (m.type === 'progress') {
    if (inflight && m.seq === inflight.seq && m.total)
      setStatus(`Getting USGS elevation… ${m.done} of ${m.total} points`, 'busy');
  } else if (m.type === 'check') {
    renderRidden(m.result, null);
  } else if (m.type === 'error') {
    if (m.kind === 'load') {
      setStatus(`Couldn't read ${ride?.name ?? 'the file'}: ${m.message}`, 'error');
      $('file-meta').textContent = m.message;
    } else if (m.kind === 'check') {
      renderRidden(null, m.message);
    } else {
      inflight = null;
      setStatus(m.message, 'error');
      pump();
    }
  }
};
worker.onerror = (e) =>
  setStatus(`The planner stopped: ${e.message ?? 'worker error'}. Reload the page.`, 'error');

function pump() {
  if (inflight || !pending || !ride?.info) return;
  const req = pending;
  pending = null;
  inflight = { seq: ++seq, req };
  setStatus(req.elev && req.elev !== 'file' ? 'Getting USGS elevation…' : 'Planning…', 'busy');
  worker.postMessage({ type: 'plan', seq: inflight.seq, id: ride.id, req });
}

let timer = null;
function schedulePlan(delay = 250) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!ride?.info) return;
    const req = buildRequest();
    if (!req) return;
    pending = req;
    if (lastResult) $('plan-out').classList.add('stale');
    pump();
  }, delay);
}

function setStatus(text, kind = '') {
  const el = $('status');
  // The line takes no room when it's empty. "Planning…" then floats in the gutter above the
  // results (unless a message is already showing), so re-planning never moves the page.
  const float = kind === 'busy' && (!el.textContent || el.classList.contains('float'));
  el.className = `status ${kind}${float ? ' float' : ''}`;
  el.innerHTML = kind === 'busy' ? `<span class="dot"></span>${esc(text)}` : esc(text);
}

// ---------- building the request ----------
const num = (s) => (s === '' || s == null ? null : Number(s));

// "37.4381, -121.8728", "37.4381,-121.8728" or "37.4381 -121.8728" (as a map copies it)
// -> [lat, lon].
function parseLatLon(text) {
  const m = /^\s*\(?\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*\)?\s*$/.exec(
    String(text ?? ''),
  );
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
}

function buildRequest() {
  const problems = [];
  const s = state.seg;
  const find = s.find ?? 'elev';
  const bySearch = find === 'elev';
  const len = num(s.length);
  // Searching by elevation needs the length. Otherwise it's optional: when given, section miles are
  // measured on it (Strava's length, say) and the device-mile column shows the difference.
  if (len != null && !(len > 0)) problems.push('the length');
  else if (bySearch && !(len > 0)) problems.push('the segment length');
  const target = {};
  if (len > 0) target.lengthM = len * (s.lengthUnit === 'km' ? 1000 : MI);
  const elev = (v, unit) => v * (unit === 'm' ? 1 : FT);
  if (bySearch && s.mode === 'ends') {
    const a = num(s.start);
    const b = num(s.end);
    if ((a == null || !isFinite(a)) && (b == null || !isFinite(b)))
      problems.push('a start or end elevation');
    if (a != null && isFinite(a)) target.startAltM = elev(a, s.elevUnit);
    if (b != null && isFinite(b)) target.endAltM = elev(b, s.elevUnit);
  } else {
    // The net climb finds the segment (by elevation), and in every mode scales the elevation to
    // match it.
    const n = num(s.net);
    if (n == null) {
      if (bySearch) problems.push('the net climb');
    } else if (!isFinite(n)) problems.push('the net climb');
    else target.netM = elev(n, s.netUnit);
  }
  if (s.time.trim()) {
    if (/^\d+(:\d{1,2}){0,2}$/.test(s.time.trim())) target.elapsedS = parseTime(s.time.trim());
    else problems.push('the known time (use mm:ss)');
  }
  let position = null;
  let lap = null;
  if (find === 'points') {
    const a = parseLatLon(s.startPt);
    const b = parseLatLon(s.endPt);
    if (!a) problems.push('the start point (lat, lon)');
    if (!b) problems.push('the end point (lat, lon)');
    if (a && b) position = { start: a, end: b };
  } else if (find === 'lap') {
    const n = Number(s.lap);
    if (!(n >= 1)) problems.push('a lap');
    else lap = n;
  }
  const auto = state.secMode === 'auto';
  const rows = state.sections.rows.map((r) => {
    const o = { ...r, name: String(r.name ?? '').trim(), fromMi: num(r.fromMi), toMi: num(r.toMi) };
    if (r.capOverCP === '' || r.capOverCP == null) delete o.capOverCP;
    else o.capOverCP = Number(r.capOverCP);
    if (!r.kick) delete o.kick;
    return o;
  });
  if (!auto) {
    if (!rows.length) problems.push('sections (or switch to automatic)');
    else if (
      rows.some(
        (r) =>
          !r.name ||
          !isFinite(r.fromMi) ||
          !isFinite(r.toMi) ||
          r.fromMi == null ||
          r.toMi == null ||
          (r.capOverCP != null && !isFinite(r.capOverCP)),
      )
    )
      problems.push('a name and miles for every section');
  }
  const riderBad = $('rider-fields').querySelector('.invalid');
  if (riderBad) problems.push('the rider profile');
  if (!rider) problems.push('a rider profile');
  const temp = num(state.env.tempC);
  if (temp == null || !isFinite(temp)) problems.push('the temperature');
  const cap = num(state.env.capKmh);
  if (cap != null && !(cap > 0)) problems.push('the descent cap');
  if (problems.length) {
    setStatus(`To plan, fill in ${problems.join(', ')}.`);
    return null;
  }
  const refLen = num(state.sections.lengthMi);
  return {
    segment: target,
    match: state.match,
    lap,
    whole: find === 'whole',
    position,
    reverse: !!s.reverse,
    elev: state.elev,
    name: s.name || undefined,
    sections: {
      lengthMi: refLen > 0 ? refLen : undefined,
      sections: rows.length ? rows : undefined,
    },
    auto,
    rider,
    env: { mode: state.env.mode, tempC: temp, capKmh: cap, massStart: !!state.env.massStart },
  };
}

// ---------- file ----------
async function loadFile(name, buf, { remember = true } = {}) {
  const id = ++rideSeq;
  ride = { id, name, size: buf.byteLength, info: null };
  lastResult = null;
  $('file-info').hidden = false;
  $('file-name').textContent = name;
  $('file-meta').textContent = 'Reading…';
  $('overview').innerHTML = '';
  $('matches').hidden = true;
  $('plan-out').classList.add('stale');
  if (remember) files.put({ name, bytes: buf.slice(0), savedAt: Date.now() });
  if (!ui.hasFile) {
    ui.hasFile = true;
    saveUi();
  }
  renderSummaries();
  setStatus(`Reading ${name}…`, 'busy');
  worker.postMessage({ type: 'load', id, name, bytes: buf }, [buf]);
}

const fileDate = (info) =>
  info.start
    ? new Date(info.start).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : null;

function renderFile() {
  const info = ride.info;
  const kind = info.fileType && info.fileType !== 'activity' ? ` ${info.fileType}` : '';
  const bits = [
    info.format.toUpperCase() + kind,
    fileDate(info),
    U().len(info.distanceMi, 1),
    info.durationS > 60 ? fmtTime(info.durationS) : null,
    info.hasPower ? 'power' : 'no power',
    info.hasAlt ? null : 'no elevation',
    info.hasHr ? 'HR' : null,
  ].filter(Boolean);
  $('file-meta').textContent = bits.join(' · ');
  drawOverview($('overview'), info.overview, shaded(), U());
  renderLapOptions();
  renderFindMode();
  renderSummaries();
  // A plan for the last file can still be running (a USGS lookup takes a few seconds): keep
  // saying so.
  if (inflight) setStatus('Planning…', 'busy');
  else setStatus('');
}

// The stretch to shade on the file's profile: the chosen match, or where the lap, end points or
// whole file put the course (in the file's own miles, also when reversed).
const shaded = () => lastResult?.found?.[lastResult.match] ?? lastResult?.span ?? null;

// The lap picker lists the file's laps the way Garmin Connect numbers them.
function renderLapOptions() {
  const sel = $('seg-lap');
  const laps = ride?.info?.lapList ?? [];
  const want = String(state.seg.lap ?? '');
  if (!laps.length) {
    const none = ride?.info ? 'This file has no laps' : 'Load a file first';
    sel.innerHTML = `<option value="">${none}</option>`;
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  const option = (lap) => {
    const net =
      lap.netFt != null ? `${lap.netFt >= 0 ? '+' : '−'}${U().elev(Math.abs(lap.netFt))}` : null;
    const bits = [
      `Lap ${lap.n}`,
      `ride ${U().at(lap.startMi)}`,
      U().len(lap.distMi),
      fmtTime(lap.durationS),
      net,
      lap.avgW ? `${Math.round(lap.avgW)} W` : null,
    ];
    const label = esc(bits.filter(Boolean).join(' · '));
    return `<option value="${lap.n}"${String(lap.n) === want ? ' selected' : ''}>${label}</option>`;
  };
  sel.innerHTML = `<option value="">Choose a lap…</option>` + laps.map(option).join('');
}

function setupFileInput() {
  const drop = $('drop');
  const take = async (f) => {
    if (!f) return;
    if (!/\.(fit|tcx|gpx)(\.gz)?$/i.test(f.name) && !/\.gz$/i.test(f.name)) {
      setStatus(`"${f.name}" isn't a FIT, TCX or GPX file.`, 'error');
      return;
    }
    loadFile(f.name, await f.arrayBuffer());
  };
  $('file').addEventListener('change', (e) => {
    take(e.target.files[0]);
    e.target.value = '';
  });
  // Drop on the zone, or anywhere on the page (so a missed drop doesn't open the file in the tab).
  // The card lights up too, so a drop has a visible target while the card is folded.
  const over = (on) => {
    drop.classList.toggle('over', on);
    cardEl('file').classList.toggle('over', on);
  };
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    over(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) over(false);
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    over(false);
    take(e.dataTransfer?.files?.[0]);
  });
  $('forget').addEventListener('click', () => {
    ride = null;
    lastResult = null;
    files.del();
    ui.hasFile = false;
    delete ui.cards.file; // the next file folds the card again
    saveUi();
    $('file-info').hidden = true;
    $('matches').hidden = true;
    $('plan-out').hidden = true;
    $('empty').hidden = false;
    renderSummaries();
    foldCards(['file']);
    setStatus('File removed from this page and from browser storage.');
  });
}

// ---------- segment and conditions ----------
function writeSegForm() {
  const s = state.seg;
  $('seg-name').value = s.name;
  $('seg-length').value = s.length;
  $('seg-length-unit').value = s.lengthUnit;
  $('seg-start').value = s.start;
  $('seg-end').value = s.end;
  $('seg-elev-unit').value = s.elevUnit;
  $('seg-netv').value = s.net;
  $('seg-net-unit').value = s.netUnit;
  $('seg-time').value = s.time;
  document.querySelector(`input[name="seg-mode"][value="${s.mode}"]`).checked = true;
  document.querySelector(`input[name="seg-find"][value="${s.find}"]`).checked = true;
  document.querySelector(`input[name="seg-elev"][value="${state.elev}"]`).checked = true;
  $('seg-startpt').value = s.startPt;
  $('seg-endpt').value = s.endPt;
  $('seg-reverse').checked = !!s.reverse;
  renderLapOptions();
  renderFindMode();
  const e = state.env;
  $('env-temp').value = e.tempC;
  $('env-cap').value = e.capKmh;
  $('env-mode').value = e.mode;
  $('env-mass').checked = !!e.massStart;
  document.querySelector(`input[name="sec-mode"][value="${state.secMode}"]`).checked = true;
  $('sec-ref').value = secShow(state.sections.lengthMi);
  updateCapPlaceholder();
  renderCeilings(); // the ceilings follow the temperature
}

// What decides where the course is: a change to any of these goes back to the best match.
const whereKey = (s) =>
  JSON.stringify([
    s.length,
    s.lengthUnit,
    s.mode,
    s.start,
    s.end,
    s.elevUnit,
    s.net,
    s.netUnit,
    s.time,
    s.find,
    s.startPt,
    s.endPt,
    s.lap,
    s.reverse,
  ]);

function readSegForm() {
  const before = whereKey(state.seg);
  state.seg = {
    name: $('seg-name').value.trim(),
    length: $('seg-length').value,
    lengthUnit: $('seg-length-unit').value,
    mode: document.querySelector('input[name="seg-mode"]:checked').value,
    start: $('seg-start').value,
    end: $('seg-end').value,
    elevUnit: $('seg-elev-unit').value,
    net: $('seg-netv').value,
    netUnit: $('seg-net-unit').value,
    time: $('seg-time').value,
    find: document.querySelector('input[name="seg-find"]:checked').value,
    startPt: $('seg-startpt').value.trim(),
    endPt: $('seg-endpt').value.trim(),
    // A file with no laps shows a disabled picker: keep the lap typed for the next file.
    lap: $('seg-lap').disabled ? state.seg.lap : $('seg-lap').value,
    reverse: $('seg-reverse').checked,
  };
  state.elev = document.querySelector('input[name="seg-elev"]:checked').value;
  if (before !== whereKey(state.seg)) state.match = 0;
  renderFindMode();
  state.env = {
    tempC: $('env-temp').value,
    capKmh: $('env-cap').value,
    mode: $('env-mode').value,
    massStart: $('env-mass').checked,
  };
  state.secMode = document.querySelector('input[name="sec-mode"]:checked').value;
  state.sections.lengthMi = secStore($('sec-ref').value);
  updateCapPlaceholder();
  renderCeilings();
  renderSectionMode();
  saveInputs();
  schedulePlan();
}

function updateCapPlaceholder() {
  const twisty = rider ? val(rider.descentCapKmh?.twisty) : null;
  $('env-cap').placeholder =
    $('env-mode').value === 'steady'
      ? '40 (hand model)'
      : twisty
        ? `${twisty} (rider's twisty cap)`
        : '';
  const segLen = num(state.seg.length);
  const segMi = segLen > 0 ? (state.seg.lengthUnit === 'km' ? (segLen * 1000) / MI : segLen) : null;
  $('sec-ref').placeholder = segMi ? U().dist(segMi, 3) : 'segment length';
  const ref = num(state.sections.lengthMi);
  $('ref-sum').textContent = ref > 0 ? U().len(ref, 3) : 'the segment length';
}

const FIND_HINT = {
  elev: "Type what the segment's Strava page shows. The planner finds that stretch in your file.",
  points:
    'Paste the start and end of the climb as lat, lon (right-click the road in a map to copy ' +
    'them). The planner finds them on your file.',
  lap:
    'The course runs from the lap press to the next one. A known time ends it earlier. Length ' +
    'and net climb are optional.',
  whole:
    'The whole file is the climb: a route drawn from the bottom to the top, say. Length and net ' +
    'climb are optional.',
};

// Under the elevation choice: what the chosen source is, or why it can't be used with this file.
const ELEV_HINT = {
  noPos:
    "This file has no GPS positions, so it can't be placed by end points or given USGS elevation.",
  noAlt: 'This file has no elevation: choose USGS.',
  file:
    "The file's own altitude. Choose USGS for a route, or to check a barometer that may have " +
    'drifted.',
  dem:
    "USGS 3DEP: 1 m lidar where it exists, else about 10 m. The page sends the climb's positions " +
    '(nothing else) to the USGS elevation service.',
};

// Show the fields the chosen way of finding the climb uses.
function renderFindMode() {
  const s = state.seg;
  const bySearch = s.find === 'elev';
  $('seg-hint').textContent = FIND_HINT[s.find] ?? FIND_HINT.elev;
  $('find-elev').hidden = !bySearch;
  $('seg-ends').hidden = !bySearch || s.mode !== 'ends';
  $('seg-net').hidden = bySearch && s.mode !== 'net';
  $('seg-net-opt').textContent = bySearch
    ? '"Elev Difference", not total gain'
    : 'optional: scales the elevation to match';
  $('seg-length-opt').hidden = bySearch;
  $('find-points').hidden = s.find !== 'points';
  $('find-lap').hidden = s.find !== 'lap';
  const noAlt = ride?.info && !ride.info.hasAlt;
  const noPos = ride?.info && !ride.info.hasPos;
  const fileElev = state.elev === 'file';
  const needsPos = !fileElev || s.find === 'points'; // USGS elevation and end points both need GPS
  const hint = $('elev-hint');
  hint.classList.toggle('warn', (!!noAlt && fileElev) || (!!noPos && needsPos));
  hint.textContent =
    noPos && needsPos
      ? ELEV_HINT.noPos
      : noAlt && fileElev
        ? ELEV_HINT.noAlt
        : fileElev
          ? ELEV_HINT.file
          : ELEV_HINT.dem;
}

function renderMatches(found, match) {
  const el = $('matches');
  if (!found?.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const u = U();
  const label =
    `<div class="label">Found in the file (ride ${u.dUnit}). ` +
    'Pick another if the best guess is the wrong stretch.</div>';
  const option = (f, i) => {
    const best = i === 0 ? '<span class="best">Best</span> · ' : '';
    const watts = f.avgW ? ` · ~${Math.round(f.avgW)} W` : '';
    const text =
      `${best}${u.dist(f.startMi)}–${u.dist(f.endMi)} · ${u.len(f.lengthMi, 3)} · ` +
      `net ${u.elev(f.netFt)} · ${fmtTime(f.elapsedS)}${watts}`;
    return `<label class="match" title="Match score ${f.score.toFixed(2)} (lower is better)">
        <input type="radio" name="match" value="${i}" ${i === match ? 'checked' : ''}>
        <span>${text}</span>
      </label>`;
  };
  el.innerHTML = label + found.map(option).join('');
  el.querySelectorAll('input[name="match"]').forEach((r) =>
    r.addEventListener('change', () => {
      state.match = Number(r.value);
      saveInputs();
      schedulePlan(0);
    }),
  );
}

// ---------- input cards: folded to a summary once filled ----------
const CARDS = ['file', 'seg', 'sec', 'cond', 'rider'];
const cardEl = (k) => $(`card-${k}`);

function cardFilled(k) {
  if (k === 'file') return !!ride || ui.hasFile;
  if (k === 'seg') {
    const s = state.seg;
    if (s.find === 'points') return !!parseLatLon(s.startPt) && !!parseLatLon(s.endPt);
    if (s.find === 'lap') return Number(s.lap) >= 1;
    if (s.find === 'whole') return true;
    return num(s.length) > 0 && (s.mode === 'net' ? s.net !== '' : s.start !== '' || s.end !== '');
  }
  if (k === 'sec') return state.secMode === 'auto' || state.sections.rows.length > 0;
  return true; // conditions and the rider always have values
}

// A card is open until it's filled, or while the viewer keeps it open. This runs on page load
// and after whole-card actions (a file loaded or forgotten, the example), never while someone is
// typing.
function foldCards(only = CARDS) {
  for (const k of only) cardEl(k).open = !cardFilled(k) || ui.cards[k] === true;
}

function setupFolds() {
  for (const k of CARDS) {
    const el = cardEl(k);
    // A click on the header is the viewer's choice: opening keeps the card open across reloads,
    // closing forgets that.
    el.querySelector('summary').addEventListener('click', () => {
      if (!el.open) ui.cards[k] = true;
      else delete ui.cards[k];
      saveUi();
    });
  }
  // The overview can't measure itself while its card is folded; draw it at its real width on
  // opening.
  cardEl('file').addEventListener('toggle', () => {
    if (cardEl('file').open && ride?.info)
      drawOverview($('overview'), ride.info.overview, shaded(), U());
  });
  foldCards();
}

/** A folded card's summary: the main line (cut with an ellipsis when `clip`) and a sub-line. */
function sumHtml(main, sub, clip = false) {
  const open = clip ? `<span class="main clip" title="${esc(main)}">` : '<span class="main">';
  const subHtml = sub ? `<span class="sub">${esc(sub)}</span>` : '';
  return `${open}${esc(main)}</span>${subHtml}`;
}
const thousands = (x) => Number(x).toLocaleString();

// The one-line summaries on the folded cards. They restate inputs (and where the segment was
// found).
function renderSummaries() {
  $('sum-file').innerHTML = fileSummary();
  $('sum-seg').innerHTML = segmentSummary();
  $('sum-sec').innerHTML = sumHtml(sectionsSummary(), '');
  $('sum-cond').innerHTML = sumHtml(conditionsSummary(), '');
}

/** The file card: the file's name, then its date, length and duration, and what it lacks. */
function fileSummary() {
  if (!ride) return sumHtml('No file yet', '', true);
  const info = ride.info;
  const sub = info
    ? [
        fileDate(info),
        U().len(info.distanceMi, 1),
        info.durationS > 60 ? fmtTime(info.durationS) : null,
        info.hasPower ? null : 'no power',
        info.hasAlt ? null : 'no elevation',
      ]
        .filter(Boolean)
        .join(' · ')
    : 'Reading…';
  return sumHtml(ride.name, sub, true); // a long file name is cut with an ellipsis, not wrapped
}

/** The segment card: what was typed, then where the course was found in the file. */
function segmentSummary() {
  const u = U();
  const s = state.seg;
  const len = num(s.length);
  const bits = [s.name];
  if (s.find === 'lap') bits.push(s.lap ? `lap ${s.lap}` : 'a lap');
  else if (s.find === 'points') bits.push('by end points');
  else if (s.find === 'whole') bits.push('whole file');
  if (len > 0) bits.push(`${+len.toFixed(2)} ${s.lengthUnit}`);
  if (s.find === 'elev' && s.mode === 'ends') {
    if (s.start !== '' && s.end !== '')
      bits.push(`${thousands(s.start)}→${thousands(s.end)} ${s.elevUnit}`);
    else if (s.start !== '') bits.push(`from ${thousands(s.start)} ${s.elevUnit}`);
    else if (s.end !== '') bits.push(`to ${thousands(s.end)} ${s.elevUnit}`);
  } else if (s.net !== '') bits.push(`net ${thousands(s.net)} ${s.netUnit}`);
  if (s.reverse) bits.push('reversed');
  if (state.elev === 'dem') bits.push('USGS elevation');
  else if (state.elev === 'both') bits.push('checked by USGS');
  const found = lastResult?.found;
  const pick = found?.[lastResult.match];
  const which =
    !pick || found.length < 2
      ? ''
      : lastResult.match === 0
        ? ` · best of ${found.length} matches`
        : ` · match ${lastResult.match + 1} of ${found.length}`;
  const span = lastResult?.span;
  const where = pick
    ? `Found at ride ${u.dUnit} ${u.dist(pick.startMi)}–${u.dist(pick.endMi)}${which}`
    : span
      ? `At ride ${u.dUnit} ${u.dist(span.startMi)}–${u.dist(span.endMi)}`
      : '';
  return sumHtml(bits.filter(Boolean).join(' · ') || 'Not set yet', where);
}

/** The sections card: automatic, or how many typed sections and whether the last is a kick. */
function sectionsSummary() {
  const rows = state.sections.rows;
  if (state.secMode === 'auto') return 'Automatic (draft)';
  if (!rows.length) return 'None yet';
  const kick = rows[rows.length - 1].kick ? ' · finish kick' : '';
  return `${rows.length} section${rows.length === 1 ? '' : 's'}, typed${kick}`;
}

/** The conditions card: temperature, start, model and descent cap. */
function conditionsSummary() {
  const env = state.env;
  return [
    `${env.tempC === '' ? '—' : env.tempC} °C`,
    env.massStart ? 'mass start' : 'individual start',
    env.mode === 'steady' ? 'steady (hand model)' : 'dynamic model',
    env.capKmh !== '' ? `descent cap ${env.capKmh} km/h` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

// ---------- sections table ----------
const fmtMi = (x) => (x === '' || x == null ? '' : String(Math.round(Number(x) * 1000) / 1000));
// Section rows are kept in miles; the table shows and takes the rider's units.
const secShow = (mi) =>
  mi === '' || mi == null || !isFinite(Number(mi))
    ? (mi ?? '')
    : String(Math.round(U().d(Number(mi)) * 1000) / 1000);
const secStore = (v) =>
  v === '' || !isFinite(Number(v)) ? v : String(+U().toMi(Number(v)).toFixed(5));

function renderSections() {
  const tb = $('sec-table').querySelector('tbody');
  $('sec-from-h').textContent = `From ${U().dUnit}`;
  $('sec-to-h').textContent = `To ${U().dUnit}`;
  $('sec-ref-unit').textContent = U().dUnit;
  $('sec-ref').value = secShow(state.sections.lengthMi);
  const rows = state.sections.rows;
  // Automatic sections: the table is read-only.
  const off = state.secMode === 'auto' ? 'disabled' : '';
  const row = (r, k) => {
    const label = `Section ${k + 1}`;
    const name =
      `<input data-f="name" type="text" value="${esc(r.name)}" ` +
      `aria-label="${label} name" ${off}>`;
    const miles = (f, word) =>
      `<input data-f="${f}" type="number" step="0.01" min="0" value="${esc(secShow(r[f]))}" ` +
      `aria-label="${label} ${word} ${U().dUnit}" ${off}>`;
    const cap =
      `<input data-f="capOverCP" type="number" step="5" value="${esc(r.capOverCP ?? '')}" ` +
      `placeholder="—" aria-label="${label} cap over CP, watts" ${off}>`;
    const checked = r.kick ? 'checked' : '';
    const kick =
      k === rows.length - 1
        ? `<input data-f="kick" type="checkbox" ${checked} aria-label="Finish kick" ${off}>`
        : '';
    const del =
      `<button type="button" class="del" data-del="${k}" title="Remove section" ` +
      `aria-label="Remove section ${k + 1}" ${off}>×</button>`;
    return `<tr data-k="${k}">
      <td>${name}</td>
      <td>${miles('fromMi', 'from')}</td>
      <td>${miles('toMi', 'to')}</td>
      <td>${cap}</td>
      <td>${kick}</td>
      <td>${del}</td>
    </tr>`;
  };
  tb.innerHTML = rows.map(row).join('');
  validateSections();
}

function renderSectionMode() {
  const auto = state.secMode === 'auto';
  $('sec-table').classList.toggle('disabled', auto);
  $('auto-note').hidden = !auto;
  $('sec-table')
    .querySelectorAll('input, button')
    .forEach((n) => (n.disabled = auto));
  $('sec-add').disabled = auto;
}

function validateSections() {
  const rows = state.sections.rows;
  $('sec-table')
    .querySelectorAll('tbody tr')
    .forEach((tr) => {
      const r = rows[Number(tr.dataset.k)];
      tr.querySelector('[data-f="name"]').classList.toggle('invalid', !String(r.name ?? '').trim());
      for (const f of ['fromMi', 'toMi'])
        tr.querySelector(`[data-f="${f}"]`).classList.toggle(
          'invalid',
          r[f] === '' || r[f] == null || !isFinite(Number(r[f])),
        );
    });
}

function setupSections() {
  const tb = $('sec-table').querySelector('tbody');
  tb.addEventListener('input', (e) => {
    const inp = e.target;
    const k = Number(inp.closest('tr').dataset.k);
    const f = inp.dataset.f;
    const rows = state.sections.rows;
    const r = rows[k];
    const miles = f === 'fromMi' || f === 'toMi';
    if (f === 'kick') r.kick = inp.checked;
    else r[f] = miles ? secStore(inp.value) : inp.value;
    // Keep sections end to end: a section's end is the next one's start.
    if (f === 'toMi' && rows[k + 1]) {
      rows[k + 1].fromMi = r.toMi;
      tb.querySelector(`tr[data-k="${k + 1}"] [data-f="fromMi"]`).value = inp.value;
    }
    if (f === 'fromMi' && rows[k - 1]) {
      rows[k - 1].toMi = r.fromMi;
      tb.querySelector(`tr[data-k="${k - 1}"] [data-f="toMi"]`).value = inp.value;
    }
    validateSections();
    saveInputs();
    schedulePlan(400);
  });
  tb.addEventListener('change', (e) => {
    if (e.target.type === 'checkbox') return; // handled on input
  });
  tb.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const k = Number(b.dataset.del);
    const rows = state.sections.rows;
    const gone = rows[k];
    if (rows[k + 1]) rows[k + 1].fromMi = gone.fromMi;
    else if (rows[k - 1]) {
      rows[k - 1].toMi = gone.toMi;
      if (gone.kick) rows[k - 1].kick = true;
    }
    rows.splice(k, 1);
    renderSections();
    saveInputs();
    schedulePlan(0);
  });
  $('sec-add').addEventListener('click', () => {
    const rows = state.sections.rows;
    const end =
      num(state.sections.lengthMi) ||
      (state.seg.lengthUnit === 'km'
        ? (num(state.seg.length) * 1000) / MI
        : num(state.seg.length)) ||
      1;
    if (!rows.length) rows.push({ name: 'Climb', fromMi: '0', toMi: fmtMi(end) });
    else {
      // Split the last section in two, so the table stays end to end and a finish kick stays last.
      const last = rows[rows.length - 1];
      const a = Number(last.fromMi);
      const b = Number(last.toMi);
      const mid = fmtMi(isFinite(a) && isFinite(b) && b > a ? a + (b - a) / 2 : a);
      rows.splice(rows.length - 1, 0, { name: 'New section', fromMi: last.fromMi, toMi: mid });
      last.fromMi = mid;
    }
    renderSections();
    const inp = $('sec-table').querySelector(
      `tr[data-k="${Math.max(0, rows.length - 2)}"] [data-f="name"]`,
    );
    inp?.focus();
    inp?.select();
    saveInputs();
    schedulePlan(400);
  });
  $('sec-load').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      applySectionsJson(JSON.parse(await f.text()));
      setStatus(`Loaded sections from ${f.name}.`);
    } catch (err) {
      setStatus(`Couldn't read ${f.name}: ${err.message}`, 'error');
    }
  });
  $('sec-save').addEventListener('click', () => {
    const out = {
      name: state.seg.name || undefined,
      lengthMi: num(state.sections.lengthMi) || undefined,
      sections: buildRows(),
    };
    download(`${slug(state.seg.name || 'course')}-sections.json`, JSON.stringify(out, null, 2));
  });
}

function buildRows() {
  return state.sections.rows.map((r) => {
    const o = {
      ...r,
      name: String(r.name ?? '').trim(),
      fromMi: Number(r.fromMi),
      toMi: Number(r.toMi),
    };
    if (r.capOverCP === '' || r.capOverCP == null) delete o.capOverCP;
    else o.capOverCP = Number(r.capOverCP);
    if (!r.kick) delete o.kick;
    return o;
  });
}

function applySectionsJson(j) {
  if (!Array.isArray(j)) j = sectionsInMiles(j);
  const list = Array.isArray(j) ? sectionsInMiles({ sections: j }).sections : j.sections;
  if (!Array.isArray(list) || !list.length) throw new Error('no "sections" list');
  state.sections.rows = list.map((s) => ({
    ...s,
    name: s.name ?? '',
    fromMi: fmtMi(s.fromMi),
    toMi: fmtMi(s.toMi),
    capOverCP: s.capOverCP ?? '',
    kick: !!s.kick,
  }));
  state.sections.lengthMi = !Array.isArray(j) && j.lengthMi ? String(j.lengthMi) : '';
  if (!Array.isArray(j) && j.name && !state.seg.name) state.seg.name = j.name;
  state.secMode = 'typed';
  writeSegForm();
  renderSections();
  renderSectionMode();
  saveInputs();
  schedulePlan(0);
}

// ---------- rider ----------
const EXAMPLE_RIDER = '../examples/rider.json';
const RIDER_FIELDS = [
  { path: 'name', label: 'Name', type: 'text' },
  {
    path: 'units',
    label: 'Units',
    type: 'select',
    options: [
      ['imperial', 'Miles, feet, pounds'],
      ['metric', 'Kilometres, metres, kilograms'],
    ],
  },
  { group: 'Body and bike' },
  {
    path: 'totalMassKg',
    label: 'Total mass (rider, bike, kit)',
    unit: () => (imperial() ? 'lb' : 'kg'),
    view: (v) => (imperial() ? v / LB : v),
    store: (v) => (imperial() ? v * LB : v),
    digits: 1,
    step: 0.5,
  },
  { path: 'CdA', label: 'CdA', unit: 'm²', step: 0.005, digits: 3 },
  { path: 'Crr', label: 'Rolling resistance (Crr)', step: 0.0005, digits: 4 },
  { path: 'eta', label: 'Drivetrain efficiency', step: 0.005, digits: 3 },
  { group: 'Power' },
  // With three or more ceiling fits the range comes from them; a value typed here pins that day.
  {
    path: 'cp.good',
    label: 'CP, good day',
    unit: 'W',
    step: 1,
    digits: 0,
    pin: true,
    optional: () => (fitsRange() ? 'from fits' : ''),
  },
  {
    path: 'cp.normal',
    label: 'CP, normal day',
    unit: 'W',
    step: 1,
    digits: 0,
    pin: true,
    optional: () => (fitsRange() ? 'from fits' : 'good − 5'),
  },
  {
    path: 'cp.low',
    label: 'CP, low day',
    unit: 'W',
    step: 1,
    digits: 0,
    pin: true,
    optional: () => (fitsRange() ? 'from fits' : 'good − 10'),
  },
  {
    path: 'WpJ',
    label: 'W′ (reserve)',
    unit: 'kJ',
    view: (v) => v / 1000,
    store: (v) => v * 1000,
    step: 0.5,
    digits: 1,
  },
  { path: 'kickOverCP', label: 'Finish kick over CP', unit: 'W', step: 5, digits: 0 },
  {
    path: 'longEffort.fadePct',
    label: 'Long efforts: fade allowance',
    unit: '%',
    view: (v) => v * 100,
    store: (v) => v / 100,
    step: 0.5,
    digits: 1,
    optional: '0',
  },
  {
    path: 'longEffortK',
    label: 'Long-effort k (only with no long efforts on the curve)',
    step: 0.005,
    digits: 3,
    optional: 'none',
  },
  { group: 'Heart rate' },
  {
    path: 'lthr',
    label: 'Threshold heart rate (LTHR)',
    unit: 'bpm',
    step: 1,
    digits: 0,
    optional: 'no HR checks',
  },
  { group: 'Heat and descents' },
  { path: 'heat.T0', label: 'Heat cut starts at', unit: '°C', step: 1, digits: 0 },
  { path: 'heat.k1', label: 'Heat cut per °C above', step: 0.001, digits: 3 },
  { path: 'heat.acclimated', label: 'Heat acclimated (halves the cut)', type: 'checkbox' },
  { path: 'descentCapKmh.twisty', label: 'Descent cap, twisty', unit: 'km/h', step: 1, digits: 0 },
  { path: 'descentCapKmh.open', label: 'Descent cap, open road', unit: 'km/h', step: 1, digits: 0 },
];
const imperial = () => (rider?.units ?? 'imperial') === 'imperial';
/** Display units from the rider profile (miles and feet, or km and m). */
const U = () => displayUnits(rider?.units ?? 'imperial');
const getPath = (o, path) => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, path, v) {
  const ks = path.split('.');
  let a = o;
  for (const k of ks.slice(0, -1)) a = a[k] ??= {};
  const last = ks[ks.length - 1];
  if (v === undefined) delete a[last];
  else a[last] = v;
}

function renderRider() {
  $('rider-fields').innerHTML = RIDER_FIELDS.map(riderField).join('');
  renderCeilings();
  updateCapPlaceholder();
}

/** One entry of RIDER_FIELDS as HTML: a group heading, or a labelled input. */
function riderField(f, i) {
  if (f.group) return `<div class="group">${esc(f.group)}</div>`;
  const raw = getPath(rider, f.path);
  const v = val(raw);
  const label = esc(f.label);
  if (f.type === 'checkbox') {
    const input = `<input type="checkbox" data-i="${i}" ${v ? 'checked' : ''}>`;
    return `<label class="check" style="padding-top:0">${input} ${label}</label>`;
  }
  if (f.type === 'text') {
    const input = `<input type="text" data-i="${i}" value="${esc(v ?? '')}" maxlength="60">`;
    return `<label class="field wide">${label}${input}</label>`;
  }
  if (f.type === 'select') {
    const current = v ?? f.options[0][0];
    const options = f.options.map(([k, text]) => {
      const selected = current === k ? ' selected' : '';
      return `<option value="${k}"${selected}>${esc(text)}</option>`;
    });
    const select = `<select data-i="${i}">${options.join('')}</select>`;
    return `<label class="field wide">${label}${select}</label>`;
  }
  // A number: shown in the field's display unit, with where the value came from.
  const prov =
    raw && typeof raw === 'object' ? [raw.confidence, raw.source].filter(Boolean).join(': ') : '';
  const unit = typeof f.unit === 'function' ? f.unit() : f.unit;
  // A CP the fits replace (not pinned) shows empty, with "from fits" as its placeholder.
  const hidden = f.pin && fitsRange() && !(raw && typeof raw === 'object' && raw.pinned);
  const shown = v == null || hidden ? '' : Number((f.view ? f.view(v) : v).toFixed(f.digits ?? 3));
  const ph = typeof f.optional === 'function' ? f.optional() : (f.optional ?? '');
  const input =
    `<input type="number" data-i="${i}" step="${f.step}" value="${shown}" ` +
    `placeholder="${esc(ph)}" inputmode="decimal">`;
  const unitHtml = unit ? `<span class="unit">${esc(unit)}</span>` : '';
  const provHtml = prov ? `<span class="prov" title="${esc(prov)}">${esc(prov)}</span>` : '';
  return `<label class="field">${label}
      <span class="with-unit">${input}${unitHtml}</span>
      ${provHtml}
    </label>`;
}

function setupRider() {
  const el = $('rider-fields');
  // Where each number came from is hidden until asked for.
  const prov = $('prov-toggle');
  prov.checked = ui.prov;
  el.classList.toggle('show-prov', ui.prov);
  prov.addEventListener('change', () => {
    ui.prov = prov.checked;
    el.classList.toggle('show-prov', ui.prov);
    saveUi();
  });
  el.addEventListener('input', (e) => {
    const inp = e.target;
    const f = RIDER_FIELDS[Number(inp.dataset.i)];
    if (!f) return;
    const raw = getPath(rider, f.path);
    if (f.type === 'text') {
      rider[f.path] = inp.value.trim() || 'Rider';
      saveRider();
      renderCeilings();
      return;
    }
    if (f.type === 'select') {
      rider[f.path] = inp.value;
      if (f.path === 'units') setUnits();
      return;
    }
    let v;
    if (f.type === 'checkbox') v = inp.checked;
    else if (inp.value === '') {
      if (f.pin && fitsRange() && getPath(rider, f.path)?.pinned) {
        // Back to the range from the fits: keep the old value as the fallback, unpinned.
        const { pinned, ...rest } = getPath(rider, f.path);
        setPath(rider, f.path, rest);
        inp.classList.remove('invalid');
        saveRider();
        renderCeilings();
        schedulePlan(400);
        return;
      }
      if (!(typeof f.optional === 'function' ? f.optional() : f.optional)) {
        inp.classList.add('invalid');
        return;
      }
      v = undefined;
    } else {
      const x = Number(inp.value);
      if (!isFinite(x)) {
        inp.classList.add('invalid');
        return;
      }
      v = f.store ? f.store(x) : x;
    }
    inp.classList.remove('invalid');
    if (v === undefined) setPath(rider, f.path, undefined);
    else if (raw && typeof raw === 'object' && 'value' in raw)
      setPath(rider, f.path, {
        ...raw,
        value: v,
        source: 'edited in the web app',
        confidence: 'entered',
        date: today(),
        ...(f.pin ? { pinned: true } : {}),
      });
    else if (typeof v === 'boolean') setPath(rider, f.path, v);
    else
      setPath(rider, f.path, {
        value: v,
        source: 'edited in the web app',
        confidence: 'entered',
        date: today(),
        ...(f.pin ? { pinned: true } : {}),
      });
    const prov = inp.closest('.field')?.querySelector('.prov');
    if (prov) prov.textContent = 'entered: edited in the web app';
    saveRider();
    renderCeilings();
    updateCapPlaceholder();
    schedulePlan(400);
  });
  $('rider-save').addEventListener('click', () =>
    download(`${slug(rider?.name || 'rider')}-profile.json`, JSON.stringify(rider, null, 2)),
  );
  $('rider-load').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!j.cp || val(j.WpJ) == null) throw new Error('needs at least cp.good and WpJ');
      rider = j;
      saveRider();
      renderRider();
      setStatus(`Loaded the rider profile from ${f.name}.`);
      schedulePlan(0);
    } catch (err) {
      setStatus(`Couldn't read ${f.name}: ${err.message}`, 'error');
    }
  });
  $('rider-reset').addEventListener('click', async () => {
    const units = rider?.units;
    rider = structuredClone(defaultRider ?? (await fetchJson(EXAMPLE_RIDER)));
    if (units) rider.units = units;
    saveRider();
    renderRider();
    setStatus('Rider profile reset to the example rider.');
    schedulePlan(0);
  });
}

/** Redraw everything that shows a distance, height or mass after the units change. */
function setUnits() {
  const metric = U().metric;
  // Blank segment fields follow the new units; typed ones keep the unit they were typed in.
  const s = state.seg;
  if (s.length === '') s.lengthUnit = metric ? 'km' : 'mi';
  if (s.start === '' && s.end === '') s.elevUnit = metric ? 'm' : 'ft';
  if (s.net === '') s.netUnit = metric ? 'm' : 'ft';
  saveRider();
  writeSegForm();
  renderRider();
  renderSections();
  renderSummaries();
  if (ride?.info) {
    renderLapOptions();
    drawOverview($('overview'), ride.info.overview, shaded(), U());
  }
  if (lastResult?.found) renderMatches(lastResult.found, lastResult.match);
  saveInputs();
  schedulePlan(0);
}

/** Imperial for US, Liberian and Myanmar locales, metric everywhere else. */
const guessUnits = () => (/-(US|LR|MM)\b/.test(navigator.language || '') ? 'imperial' : 'metric');
/** Still on the example rider's numbers: mass, ceiling or LTHR not yet replaced. */
const isExample = () =>
  !!rider &&
  ['totalMassKg', 'cp.good', 'lthr'].some((k) => getPath(rider, k)?.confidence === 'example');

/** True when the profile's range comes from its ceiling fits (three or more recent ones). */
const fitsRange = () => !!rider && recentFits(rider).length >= 3;
const fmtDay = (iso) => {
  const d = new Date(`${iso}T12:00:00`);
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

function renderCeilings() {
  if (!rider) return;
  const typed = num(state.env.tempC);
  try {
    const temp = isFinite(typed) && typed != null ? typed : 15;
    const ceil = dayCeilings(rider, temp);
    const mass = val(rider.totalMassKg) ?? val(rider.massKg) + val(rider.bikeKitKg);
    const massText = imperial() ? `${Math.round(mass / LB)} lb` : `${mass.toFixed(1)} kg`;
    const who = `${massText} · W′ ${(val(rider.WpJ) / 1000).toFixed(1)} kJ`;
    const heat = ceil.heatCut > 0 ? `(heat cut ${percent(ceil.heatCut)}%)` : '';
    const days =
      `low ${Math.round(ceil.low)} · normal ${Math.round(ceil.normal)} · ` +
      `good ${Math.round(ceil.good)} W`;
    const heatHtml = heat ? ` <span class="muted">${heat}</span>` : '';
    $('ceilings').innerHTML = `<b>${esc(rider.name ?? 'Rider')}</b> · ${who}<br>
      <span class="muted">Ceilings at ${temp} °C:</span> ${days}${heatHtml}${rangeNote(ceil)}`;
    const normalAt = `Ceiling ${Math.round(ceil.normal)} W at ${temp} °C`;
    $('sum-rider').innerHTML = sumHtml(
      `${rider.name ?? 'Rider'} · ${who}`,
      isExample()
        ? 'Example numbers: open this card to put in yours'
        : `${normalAt}${heat ? ` ${heat}` : ''}`,
    );
    $('rider-example').hidden = !isExample();
  } catch {
    $('ceilings').textContent = 'The profile needs cp.good.';
    $('sum-rider').innerHTML = sumHtml('The profile needs cp.good.', '');
  }
}

/** Under the ceilings: where the day's range comes from (dayCeilings' answer). */
function rangeNote(ceil) {
  if (ceil.from !== 'fits')
    return (
      '<br><span class="muted">Good = the profile\'s good-day ceiling, normal 5 W under, ' +
      'low 10 W under. Three ceiling fits from <code>climbcard ceiling</code> make this a range from ' +
      'your own rides.</span>'
    );
  const first = esc(fmtDay(ceil.fits[0].date));
  const last = esc(fmtDay(ceil.fits.at(-1).date));
  const cps = ceil.fits.map((f) => Math.round(f.cp)).join(', ');
  return (
    `<br><span class="muted">From ${ceil.fits.length} ceiling fits, ${first}–${last} ` +
    `(${cps} W): median ${ceil.centre} ± ${ceil.halfWidth}. ` +
    'Add one with <code>climbcard ceiling</code>.</span>'
  );
}

// ---------- results ----------
const familyNote = {
  even: 'one target on every climb, for climbs over an hour',
  smooth: 'hand method: more power where slow',
  cushioned: 'optimum with the low-day cushion',
  optimum: 'fastest, reserve drawn hardest',
};
/** Fill for a target on the sequential ramp from the lowest target (lo) to the highest (hi). */
const seqFill = (P, lo, hi) => {
  const pct = Math.round(((P - lo) / (hi - lo || 1)) * 100);
  return `color-mix(in oklab, var(--seq-hi) ${pct}%, var(--seq-lo))`;
};
// The pacing table's target column writes the finish as a floor ("285+"), as the CLI does; every
// other column prints the engine's watts rounded to 5, as the CLI's check lines do.
const tgtText = (s, P = s.target.normal) => (P == null ? '—' : `${w5(P)}`);
/** A section's target as the pacing table writes it: a range, or a floor for the finish. */
const targetRange = (s) =>
  s.cls === 'finish' ? `${w5(s.target.normal) - 5}+` : `${s.range[0]}–${s.range[1]}`;
const longer = (scale) => (scale > 1 ? 'longer' : 'shorter');
// Table rows whose first cell is a label and the rest right-aligned numbers.
const numCells = (tag, xs) => xs.map((x) => `<${tag} class="r">${x}</${tag}>`).join('');
const numHead = (first, ...rest) =>
  `<thead><tr><th>${first}</th>${numCells('th', rest)}</tr></thead>`;
const numRow = (first, ...rest) => `<tr><td>${first}</td>${numCells('td', rest)}</tr>`;
/** ' open' for a fold the viewer left open (ui.det). */
const openAttr = (key) => (ui.det[key] ? ' open' : '');
/** One line of a facts list: a key, then HTML. */
const factItem = (k, html) => `<li><span class="k">${esc(k)}</span><span>${html}</span></li>`;

function onPlan(result, ms, req) {
  lastResult = result;
  lastMs = ms;
  lastReq = req;
  renderMatches(result.found, result.match);
  renderSummaries();
  if (ride?.info) drawOverview($('overview'), ride.info.overview, shaded(), U());
  if (result.error) {
    const where =
      {
        find: 'Finding the segment',
        elevation: 'Elevation',
        sections: 'Sections',
        plan: 'Planning',
      }[result.stage] ?? 'Planning';
    setStatus(`${where}: ${result.error}`, 'error');
    $('plan-out').classList.add('stale');
    // Unfold the card the error is about.
    if (result.stage === 'find' || result.stage === 'elevation') cardEl('seg').open = true;
    else if (result.stage === 'sections') cardEl('sec').open = true;
    return;
  }
  setStatus(''); // the footer says how long it took
  renderPlan(result, ms);
  if (wantRidden) requestRidden();
}

// The race card, block by block. renderPlan assembles it; each block function returns its HTML.
function renderPlan(r, ms) {
  const out = $('plan-out');
  $('empty').hidden = true;
  out.hidden = false;
  out.classList.remove('stale');
  const card = cardContext(r);
  // Opening the "Plan against ridden" row runs the comparison (setupResults); it isn't remembered
  // across reloads.
  const canCompare = !!ride?.info?.hasPower && !r.placed?.reversed;
  if (!canCompare) wantRidden = false;
  // The pacing table and the checks share a row; with the extra columns on, the table takes it all.
  const race = pacingBlock(card) + checksBlock(card);
  out.innerHTML =
    courseHeadBlock(card) +
    warningBlock(card) +
    profileBlock(card) +
    `<div class="race${ui.cols ? ' wide' : ''}" id="race">${race}</div>` +
    theDayBlock(card) +
    courseBlock(card) +
    moreDetailBlock(card, canCompare) +
    footBlock(card, ms);
  drawProfile($('profile-chart'), r, $('tooltip'));
}

/** What the blocks of the card share: the result, its plan and units, and the device's scale. */
function cardContext(r) {
  const p = r.plan;
  const targets = p.sections.map((s) => s.target.normal);
  // Section miles are on the reference length (Strava's, when typed from a Strava page). When the
  // course came from the rider's own recording, also show what lap distance on the head unit reads.
  const scale = r.device.scale;
  const fromDevice = !!ride?.info && ride.info.format !== 'gpx' && ride.info.fileType !== 'course';
  // More than 3% off is more than GPS: the stretch found isn't the one the length was typed for.
  const offPct = Math.abs(scale - 1) * 100;
  return {
    r,
    p,
    n: p.days.normal,
    secs: p.sections,
    u: displayUnits(p.env.units),
    lo: Math.min(...targets),
    hi: Math.max(...targets),
    scale,
    fromDevice,
    edge: fromDevice && Math.abs(scale - 1) > 0.005,
    offPct,
    tooFar: offPct > 3,
  };
}

// ----- The race card: what the page shows by default -----

/** The course name and length, the headline numbers, and the strategy in a few sentences. */
function courseHeadBlock({ r, p, n, u }) {
  const dem = r.elevation?.source === 'dem' ? ' · USGS elevation' : '';
  const sub = `${u.len(p.course.lengthMi)} · ${u.elev(p.course.gainFt)} of climbing${dem}`;
  const stat = (value, unit, label) => {
    const unitHtml = unit ? `<span class="u">${unit}</span>` : '';
    return (
      `<div class="stat"><div class="v">${value}${unitHtml}</div>` +
      `<div class="k">${label}</div></div>`
    );
  };
  const fin = p.finish;
  const kick = fin
    ? stat(
        `${w5(fin.P) - 5}+`,
        ' W',
        `Finish kick · ~${Math.round(fin.durS)} s from ${u.at(fin.fromMi)}`,
      )
    : '';
  const strategy = p.strategy?.length ? `<p class="strategy">${esc(p.strategy.join(' '))}</p>` : '';
  return `<div class="block course-head">
      <div>
        <h2>${esc(p.course.name)}</h2>
        <div class="course-sub">${sub}</div>
      </div>
      <div class="stats">
        ${stat(`~${fmtTime(n.time)}`, '', `Normal day · ${esc(p.chosen)} plan`)}
        ${stat(Math.round(n.ap), ' W', `Average power · NP ${Math.round(n.np)}`)}
        ${kick}
      </div>
      ${strategy}
    </div>`;
}

function warningBlock({ p }) {
  if (!p.warning) return '';
  return (
    '<div class="warning" role="alert"><span class="icon" aria-hidden="true">!</span>' +
    `<div><b>Warning.</b> ${esc(p.warning)}</div></div>`
  );
}

/** The profile chart's frame and legend; drawProfile fills in the chart. */
function profileBlock({ lo, hi }) {
  const range = `${Math.round(w5(lo))}–${Math.round(w5(hi))}`;
  const item = (key, text, title = '') =>
    `<span class="legend-item"${title ? ` title="${title}"` : ''}>${key}${text}</span>`;
  const line = (color) => `<span class="key-line" style="background:var(${color})"></span>`;
  const floorTitle = 'What the plan keeps back: the low-day cushion and the finish';
  return `<div class="block">
      <div class="block-head"><h3>Profile and reserve</h3>
        <div class="chart-title">
          ${item('<span class="key-ramp"></span>', `Target ${range} W`)}
          ${item(line('--series-1'), 'Reserve left')}
          ${item(line('--series-2'), 'Floor the plan keeps', floorTitle)}
        </div>
      </div>
      <div class="chart" id="profile-chart"></div>
    </div>`;
}

/** The pacing table, one row per section, with its notes. */
function pacingBlock(card) {
  const checked = ui.cols ? ' checked' : '';
  const toggle =
    `<label class="toggle"><input type="checkbox" id="cols-more"${checked}>` +
    ' Grade, low day, good day</label>';
  const rows = card.secs.map((s) => pacingRow(s, card)).join('');
  const notes = pacingNotes(card).map((x) => `<p class="foot-note">${x}</p>`);
  return `<div class="block">
      <div class="block-head"><h3>Pacing</h3>
        ${toggle}</div>
      <div class="table-wrap"><table class="data pacing${ui.cols ? ' more' : ''}" id="pacing-table">
        ${pacingHead(card)}
        <tbody>${rows}</tbody>
        ${pacingFoot(card)}
      </table></div>
      ${notes.join('')}
    </div>`;
}

// Cells marked "x" (grade, low day, good day, the section's class) show only with the extra
// columns on.
function pacingHead({ u, edge }) {
  const edgeTitle = 'What lap distance on your head unit should read';
  const cells = [
    `<th>${edge ? `Seg ${u.dUnit}` : u.place}</th>`,
    edge ? `<th title="${edgeTitle}">Edge ${u.dUnit}</th>` : '',
    '<th>Section</th>',
    '<th class="r x">Grade (max)</th>',
    '<th class="r">Target W</th>',
    '<th class="r x">Low day</th>',
    '<th class="r x">Good day</th>',
    '<th class="r">Lap</th>',
    '<th class="r">kJ <span class="brk">left</span></th>',
  ];
  return `<thead><tr>${cells.join('')}</tr></thead>`;
}

function pacingRow(s, { u, edge, scale, lo, hi }) {
  const edgeCell = edge
    ? `<td class="num">${u.dist(s.fromMi * scale)}–${u.dist(s.toMi * scale)}</td>`
    : '';
  const fill = seqFill(s.target.normal, lo, hi);
  const swatch = `<span class="swatch" style="background:${fill}"></span>`;
  const grade = `${percent(s.meanGrade)}% (${percent(s.steepGrade, 0)}%)`;
  return `<tr>
            <td class="num">${u.dist(s.fromMi)}–${u.dist(s.toMi)}</td>${edgeCell}
            <td>${swatch}${esc(s.name)} <span class="cls x">${esc(s.cls)}</span></td>
            <td class="r x">${grade}</td>
            <td class="r tgt">${targetRange(s)}</td>
            <td class="r x">${tgtText(s, s.target.low)}</td>
            <td class="r x">${tgtText(s, s.target.good)}</td>
            <td class="r">${fmtTime(s.lap)}</td>
            <td class="r">${s.reserveEndKJ.toFixed(0)}</td>
          </tr>`;
}

function pacingFoot({ r, p, n, edge }) {
  const ft = r.profile.ft;
  const avgGrade = ((ft.at(-1) - ft[0]) * FT) / (p.course.lengthMi * MI);
  const cells = [
    '<td></td>',
    edge ? '<td></td>' : '',
    '<td>Whole climb</td>',
    `<td class="r x">${percent(avgGrade)}% avg</td>`,
    `<td class="r"><span class="fit">AP ${Math.round(n.ap)} / NP ${Math.round(n.np)}</span></td>`,
    `<td class="r x">${fmtTime(p.days.low?.time)}</td>`,
    `<td class="r x">${fmtTime(p.days.good?.time)}</td>`,
    `<td class="r">${fmtTime(n.time)}</td>`,
    '<td></td>',
  ];
  return `<tfoot><tr>${cells.join('')}</tr></tfoot>`;
}

/** The notes under the pacing table (HTML). */
function pacingNotes({ r, u, edge, scale, offPct, tooFar }) {
  const notes = ["Targets are for a normal day. Lap is elapsed time at the section's end."];
  if (edge) {
    const allow = tooFar
      ? ' See the warning under Course.'
      : ' GPS distance varies a percent or two between rides, so allow ±2%.';
    notes.push(
      `Edge ${u.dUnit} is what lap distance on your head unit should read: your recording ` +
        `measured this climb ${offPct.toFixed(1)}% ${longer(scale)} than the reference length.` +
        allow,
    );
  }
  const st = r.start;
  if (st?.lat != null) {
    const source = st.elevSource ? `, ${esc(st.elevSource)}` : '';
    const at = `${st.lat.toFixed(5)}, ${st.lon.toFixed(5)}`;
    notes.push(`Press lap at the start: <b>${at}</b> (${u.elev(st.elevFt)}${source}).`);
  }
  return notes;
}

// Each check says where to look and what lap NP should read; its low-day and good-day re-plan is
// one click away.
function checksBlock({ p, n, secs, u }) {
  let body;
  if (p.checks.length) {
    const cards = p.checks.map((c, i) => checkCard(c, i, secs, u)).join('');
    const hrNote =
      'The heart-rate triggers come from your LTHR and how much of the climb is left: the more ' +
      'still to go, the lower the low-day trigger.';
    body = `<div class="checks">${cards}</div>
      <p class="foot-note">${hrNote}</p>`;
  } else {
    const why =
      n.time < 720
        ? 'No checks: the climb is short enough to ride the plan as written.'
        : 'No checks: no section boundary falls where a check belongs. Split the longest section ' +
          'to add one.';
    body = `<p class="muted" style="margin:0">${why}</p>`;
  }
  return `<div class="block">
      <h3>Checks</h3>
      ${body}
    </div>`;
}

/** One check: when it comes, what lap NP reads, the heart-rate rule, and the re-plan from there. */
function checkCard(c, i, secs, u) {
  const when =
    `<b>Check ${i + 1}</b> · ${u.at(c.atMi)} · about ${fmtTime(c.lapTime)} in, ` +
    `${fmtTime(c.remainingS)} to go`;
  const hrRule = c.hr
    ? `<ul class="hr-rule">
          <li><b>HR ${c.hr.low}+</b> → low day</li>
          <li><b>HR ${c.hr.good} or less</b>, legs good → good day</li>
          <li>In between → stay on the targets</li>
        </ul>`
    : '<div class="what">No threshold heart rate in the profile, so no heart-rate trigger.</div>';
  const noHr =
    `The ${esc(c.kind)} check, at the start of ${esc(c.section)}. No heart rate: if holding lap ` +
    `NP ${w5(c.lapNP)} took everything, low day; if it felt controlled, stay.`;
  const easeLow = c.ifLow
    ? ''
    : '<div class="ease">Low day: no plan reaches the line from here. Ease off now.</div>';
  const easeGood = c.ifGood ? '' : '<div class="ease">Good day: no re-plan found from here.</div>';
  const key = `replan${i}`;
  const summary = '<summary>Low-day and good-day targets from here</summary>';
  return `<div class="check-card">
        <div class="when">${when}</div>
        <div class="np">On plan, lap NP reads about <b>${w5(c.lapNP)} W</b></div>
        ${hrRule}
        <div class="what">${noHr}</div>
        ${easeLow}
        ${easeGood}
        <details class="sub" data-ui="${key}"${openAttr(key)}>${summary}
        ${replanTable(c, secs)}
        </details>
      </div>`;
}

/** From a check to the line: the low-day and good-day re-plans beside the plan's targets. */
function replanTable(c, secs) {
  const from = secs.findIndex((s) => s.name === c.section && Math.abs(s.fromMi - c.atMi) < 1e-6);
  const rows = secs.slice(from >= 0 ? from : 0);
  const lowBy = Object.fromEntries((c.ifLow ?? []).map((x) => [x.section, x.P]));
  const goodBy = Object.fromEntries((c.ifGood ?? []).map((x) => [x.section, x.P]));
  const replan = (s, P) => (P != null ? tgtText(s, P) : '—');
  const row = (s) =>
    numRow(esc(s.name), replan(s, lowBy[s.name]), tgtText(s), replan(s, goodBy[s.name]));
  return `<table class="data">${numHead('From here', 'Low day', 'Plan', 'Good day')}
        <tbody>${rows.map(row).join('')}</tbody></table>`;
}

/** "The day": where the day's range and the long-effort limits came from. */
function theDayBlock({ p }) {
  const facts = [['Range', rangeFact(p)]];
  const long = longEffortFact(p);
  if (long) facts.push(['Long effort', long]);
  const finish = finishFact(p);
  if (finish) facts.push(['Finish', finish]);
  return `<div class="block">
      <h3>The day</h3>
      <ul class="facts">${facts.map(([k, v]) => factItem(k, esc(v))).join('')}</ul>
    </div>`;
}

function rangeFact(p) {
  const { low, normal, good } = p.days;
  const cl = p.env.ceilings;
  const days =
    `Low ${Math.round(low?.CP)} · normal ${Math.round(normal.CP)} · ` +
    `good ${Math.round(good?.CP)} W`;
  const heat = p.env.heatCut > 0 ? `, less ${percent(p.env.heatCut)}% for ${p.env.tempC} °C` : '';
  if (cl.from !== 'fits')
    return `${days} from the profile's good-day ceiling (fewer than three ceiling fits)${heat}.`;
  const cps = cl.fits.map((f) => f.cp);
  const spread = `${Math.round(Math.min(...cps))}–${Math.round(Math.max(...cps))} W`;
  return (
    `${days}: the median of your last ${cl.fits.length} ceiling fits (${spread}) ` +
    `± ${cl.halfWidth}${heat}.`
  );
}

function longEffortFact(p) {
  const L = p.env.long;
  if (L.normalNP == null) return null;
  const { low, normal, good } = p.days;
  const capOf = (d) => Math.round(d?.npCeiling ?? 0) || '—';
  const from =
    L.from === 'curve'
      ? 'from your best NP for efforts this long'
      : 'from the k rule: the profile has no long efforts';
  const fade = L.fadePct ? `, less ${percent(L.fadePct)}% for fade` : '';
  const even = L.even ? ' Paced evenly: one target on every climb.' : '';
  const reserve = normal.npCeiling == null ? ' The reserve limits this plan before that does.' : '';
  return (
    `About ${fmtTime(normal.time)}, so NP before the finish is held to ` +
    `${Math.round(L.normalNP)} W on a normal day (${capOf(low)} low, ${capOf(good)} good), ` +
    `${from}${fade}.${even}${reserve}`
  );
}

function finishFact(p) {
  const fin = p.finish;
  const held = fin?.cap != null && fin.P >= fin.cap - 1;
  if (!held) return null;
  const even = p.env.long.even;
  const why = even
    ? 'the long-effort line plus the kick margin'
    : '95% of your best for that duration';
  const limit = even
    ? ' On a climb this long the long-effort ceiling limits you, not the reserve.'
    : '';
  return (
    `Held to ${Math.round(fin.cap)} W, ${why}; ` +
    `about ${Math.round(fin.leftKJ)} kJ stays unspent.${limit}`
  );
}

/** "Course": where the course came from, and whether two elevation sources agree on it. */
function courseBlock(card) {
  const placed = placedText(card);
  const flag = lengthFlag(card);
  const flagHtml = flag ? ` <span class="flag">${esc(flag)}</span>` : '';
  return `<div class="block">
      <h3>Course</h3>
      <ul class="facts">
        ${placed ? factItem('Where', esc(placed) + flagHtml) : ''}
        ${factItem('Elevation', elevationLines(card).join(' '))}
      </ul>
    </div>`;
}

/** How the course was placed in the file. */
function placedText({ r, u }) {
  const pl = r.placed;
  const sp = r.span;
  const at = sp ? `ride ${u.dUnit} ${u.dist(sp.startMi)}–${u.dist(sp.endMi)}` : '';
  let text = '';
  if (pl?.by === 'lap') {
    const cut = pl.cutS != null ? `, ended at the known time ${fmtTime(pl.cutS)}` : '';
    text = `Lap ${pl.lap.n} of the file, ${at}${cut}.`;
  } else if (pl?.by === 'points')
    text =
      `By its end points: ${at}. The file passes ${Math.round(pl.startMissM)} m from the start ` +
      `point and ${Math.round(pl.endMissM)} m from the end point.`;
  else if (pl?.by === 'whole') text = `The whole file, ${u.len(r.device.lengthMi)}.`;
  else if (pl) text = `Matched by elevation: ${at}.`;
  if (pl?.reversed)
    text += ' Reversed: built from a ride down the road, so only its shape is used.';
  return text;
}

/** When the stretch found is more than 3% off the reference length: say so, and what to check. */
function lengthFlag({ r, p, u, scale, offPct, tooFar }) {
  if (!tooFar) return '';
  const fix =
    r.placed?.by === 'lap'
      ? "The lap press may not be at the segment's start: type the known time to end the lap, " +
        'or place it by its end points.'
      : 'Check that it is the same stretch the length was typed for.';
  return (
    `This stretch is ${u.len(r.device.lengthMi)} on your file, ${offPct.toFixed(1)}% ` +
    `${longer(scale)} than the ${u.len(p.course.lengthMi, 3)} the sections are measured on, so ` +
    `the plan ${scale > 1 ? 'squeezes' : 'stretches'} it to fit. ${fix}`
  );
}

/** The course's elevation: its source, and what the cross-check found (HTML fragments). */
function elevationLines({ r, fromDevice }) {
  const ev = r.elevation ?? {};
  const lines = [];
  if (ev.dem) {
    const { label, resM, missing } = ev.dem;
    const res = resM ? `, about ${resM < 2 ? resM.toFixed(0) : Math.round(resM)} m resolution` : '';
    const gaps = missing ? `; ${missing} points had no value` : '';
    const how = ev.source === 'dem' ? 'Planned on' : "Your file's, checked against";
    lines.push(esc(`${how} ${label}${res}${gaps}.`));
    if (ev.comparison) {
      const scaleHint =
        'Plan on both, or type the reference net climb (Strava\'s "Elev Difference") to scale ' +
        'to it.';
      const [totals, ...flags] = describeComparison(ev.comparison, 'your file', 'USGS', {
        scaleHint,
      });
      lines.push(`<span class="ok">${esc(totals)}</span>`);
      for (const f of flags) lines.push(`<span class="flag">${esc(f)}</span>`);
      if (!flags.length)
        lines.push('<span class="ok">No level shifts or spikes between them.</span>');
    } else lines.push('<span class="ok">The file has no elevation of its own to compare.</span>');
  } else
    lines.push(
      fromDevice
        ? "Your file's own (the device's altimeter). Choose USGS in the segment card to check it."
        : "The route file's own.",
    );
  const elevScale = r.device.elevScale;
  if (Math.abs(elevScale - 1) > 1e-9)
    lines.push(`<span class="ok">Scaled ×${elevScale.toFixed(3)} to the net climb typed.</span>`);
  return lines;
}

// ----- For checking the model: folded by default -----

// One folded row of "More detail". What's open is remembered (setupResults).
const fold = (key, title, hint, body) =>
  `<details data-ui="${key}"${openAttr(key)}><summary><span class="t">${title}</span>` +
  `<span class="hint">${hint}</span></summary><div class="more-body">${body}</div></details>`;

function moreDetailBlock(card, canCompare) {
  const days = fold(
    'days',
    'Read the day',
    'low, normal and good day: time, ceiling, AP and NP',
    daysHtml(card),
  );
  const plans = fold(
    'plans',
    'The three plans compared',
    'smooth, cushioned and optimum, section by section',
    plansHtml(card),
  );
  const notes = fold(
    'notes',
    'Finish, model and notes',
    'conditions, ceilings, device distance, where the work goes',
    notesHtml(card),
  );
  return `<div class="block more">
      <h3>More detail</h3>
      ${days}
      ${plans}
      ${notes}
      ${riddenRow(card, canCompare)}
    </div>`;
}

/** "Read the day": the low, normal and good days side by side. */
function daysHtml({ p }) {
  const day = (k) => {
    const d = p.days[k];
    if (!d)
      return (
        `<div class="day"><div class="k">${k}</div>` +
        '<div class="v">—</div><div class="s">no plan</div></div>'
      );
    const title = `${k[0].toUpperCase() + k.slice(1)} day · ceiling ${Math.round(d.CP)} W`;
    const cap = d.npCeiling ? ` · long-effort NP cap ${Math.round(d.npCeiling)}` : '';
    const time = fmtTime(d.time);
    return `<div class="day ${k}"><div class="k">${title}</div><div class="v">~${time}</div>
        <div class="s">AP ${Math.round(d.ap)} · NP ${Math.round(d.np)}${cap}</div></div>`;
  };
  return `<div class="days">${['low', 'normal', 'good'].map(day).join('')}</div>`;
}

/** "The three plans compared": each family's targets and reserve, section by section. */
function plansHtml({ p, secs }) {
  const families = p.families;
  const chosen = families.find((f) => f.name === p.chosen);
  const cls = (f) => (f.name === p.chosen ? 'chosen' : '');
  const note = familyNote[p.chosen] ? ` (${esc(familyNote[p.chosen])})` : '';
  const lead =
    `The plan is <b>${esc(p.chosen)}</b>${note}. Normal day. The simplest plan within 15 s or 1% ` +
    'of the fastest wins, if it passes the low-day check.';
  const head = families.map((f) => {
    const tick = f.name === p.chosen ? ' ✓' : '';
    return `<th class="r ${cls(f)}">${f.name}${tick}</th><th class="r ${cls(f)}">kJ left</th>`;
  });
  const row = (s, k) => {
    const cells = families.map((f) => {
      const target = f.powers ? tgtText(s, f.powers[k]) : '—';
      const left = f.reserveKJ ? f.reserveKJ[k].toFixed(1) : '—';
      return `<td class="r ${cls(f)}">${target}</td><td class="r ${cls(f)} muted">${left}</td>`;
    });
    return `<tr><td>${esc(s.name)}</td>${cells.join('')}</tr>`;
  };
  const footRow = (label, cell) => {
    const cells = families.map((f) => `<td class="r ${cls(f)}" colspan="2">${cell(f)}</td>`);
    return `<tr><td>${label}</td>${cells.join('')}</tr>`;
  };
  const against = (f) =>
    f.name === p.chosen ? '—' : isFinite(f.time) ? signed(f.time - chosen.time) : '—';
  return `<p class="lead">${lead}</p>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Section</th>${head.join('')}</tr></thead>
        <tbody>${secs.map(row).join('')}</tbody>
        <tfoot>
          ${footRow('Time', (f) => fmtTime(f.time))}
          ${footRow('Against the plan', against)}
          ${footRow('Passes the low-day check', (f) => (f.passesFloor ? 'yes' : 'no'))}
        </tfoot>
      </table></div>`;
}

/** "Finish, model and notes": the conditions and the course, then the notes. */
function notesHtml(card) {
  const { r, p, u } = card;
  const env = p.env;
  const heat = env.heatCut > 0 ? ` (heat cut ${percent(env.heatCut)}%)` : '';
  const start = lastReq?.env?.massStart ? 'mass start' : 'individual start';
  const sections = r.auto ? 'automatic sections (draft)' : 'typed sections';
  const sources = { dem: 'USGS', device: 'device', course: 'route file' };
  const source = sources[p.course.source] ?? p.course.source;
  const sp = r.span;
  const at = sp ? ` · ride ${u.dUnit} ${u.dist(sp.startMi)}–${u.dist(sp.endMi)}` : '';
  const model =
    `Model ${esc(env.mode)} · ${env.tempC} °C${heat} · descent cap ${env.capKmh} km/h · ` +
    `reserve ${(env.Wp / 1000).toFixed(0)} kJ · ${start} · ${sections}`;
  const course =
    `${u.len(p.course.lengthMi)} · ${u.elev(p.course.gainFt)} of climbing ` +
    `(${esc(source)} elevation)${at}`;
  const items = modelNotes(card).map((x) => `<li>${x}</li>`);
  return `<p class="lead">${model}<br>
      ${course}</p>
      <ul class="notes">${items.join('')}</ul>`;
}

/** The notes list: the finish, the ceilings, device distance, sections, flags, where work goes. */
function modelNotes({ r, p, n, u, scale, offPct }) {
  const fin = p.finish;
  const notes = [];
  if (fin) {
    const kick = `${w5(fin.P) - 5}+ W for about ${Math.round(fin.durS)} s`;
    notes.push(
      `Finish: from ${u.at(fin.fromMi)}, ${kick}, starting with ${fin.reserveKJ.toFixed(1)} kJ ` +
        `(kick reserve: ${p.env.kickOverCP} W over CP).`,
    );
  }
  const cpOf = (d) => (d ? Math.round(d.CP) : '—');
  const { low, good } = p.days;
  notes.push(
    `Ceiling (CP for the day): ${cpOf(n)} W. Low day ${cpOf(low)}, good day ${cpOf(good)}.`,
  );
  if (Math.abs(scale - 1) > 0.005) {
    const lap = fin
      ? ` At ${u.at(fin.fromMi)} the lap distance on the head unit reads about ` +
        `${u.dist(fin.fromMi * scale)}.`
      : '';
    notes.push(
      `Your device measured this ${offPct.toFixed(1)}% ${longer(scale)} than the reference ` +
        `length (${u.len(r.device.lengthMi, 3)} against ${u.len(p.course.lengthMi, 3)}).${lap}`,
    );
  }
  if (r.auto) {
    const list = (xs) => xs.map((x) => u.dist(x)).join(' ');
    notes.push(`Automatic sections (draft, ${u.dUnit}): ${list(r.auto.boundariesMi)}.`);
    const m = r.auto.matched;
    if (m)
      notes.push(
        `Typed sections: ${list(r.auto.typedMi)} (${m.hits} of ${m.of} boundaries matched ` +
          `within ${u.len(0.1, 1)}).`,
      );
  }
  if (p.course.flags.length) {
    const flags = p.course.flags.map((f) => `${esc(f.note)} at ${u.at(f.atM / MI)}`);
    notes.push(`Elevation flags: ${flags.join('; ')}.`);
  }
  const share = (k) => `${percent(p.energyShare[k], 0)}%`;
  notes.push(
    `Where the work goes: gravity ${share('gravity')}, rolling ${share('rolling')}, ` +
      `air ${share('air')}.`,
  );
  notes.push(
    'On the reserve chart, the floor is what the plan keeps back: the low-day cushion and the ' +
      'finish.',
  );
  return notes;
}

/** "Plan against ridden": a fold that runs the comparison, or a line on why there is none. */
function riddenRow({ r }, canCompare) {
  const title = '<span class="t">Plan against ridden</span>';
  if (!canCompare) {
    const why = r.placed?.reversed
      ? 'the course is built from a ride down the road'
      : 'this file has no power';
    return `<div class="more-off">${title}<span class="hint">${why}</span></div>`;
  }
  const hint =
    '<span class="hint">what you rode in this file, against the model and this plan</span>';
  const dem =
    r.elevation?.source === 'dem' ? " The model runs on your file's own elevation here." : '';
  const lead =
    'What you rode on this stretch of the file, against the model at your own power (what ' +
    `<code>climbcard check</code> prints) and section by section against this plan.${dem}`;
  return `<details id="ridden-block"${wantRidden ? ' open' : ''}><summary>${title}${hint}</summary>
      <div class="more-body"><p class="lead">${lead}</p>
      <div id="ridden-out"></div></div></details>`;
}

/** The footer: engine version, planning time, what left the browser, and the JSON download. */
function footBlock({ r, p }, ms) {
  const sent = r.elevation?.dem
    ? "the climb's positions went to USGS for elevation; nothing else left this browser"
    : 'nothing left this browser';
  const seconds = (ms / 1000).toFixed(2);
  const took = `Engine ${esc(p.engine)} · planned in ${seconds} s in a web worker · ${sent}`;
  return (
    `<div class="foot"><span>${took}</span>` +
    '<button type="button" id="plan-json" class="ghost small">Download plan JSON</button></div>'
  );
}

// One set of listeners for the results, which are redrawn on every plan.
function setupResults() {
  const out = $('plan-out');
  // "toggle" doesn't bubble, so catch it on the way down. A redraw fires it again for rows drawn
  // open.
  out.addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (d.id === 'ridden-block') {
        if (d.open === wantRidden) return;
        wantRidden = d.open;
        if (wantRidden) requestRidden();
        else $('ridden-out').innerHTML = '';
        return;
      }
      const k = d.dataset?.ui;
      if (k && !!ui.det[k] !== d.open) {
        ui.det[k] = d.open;
        saveUi();
      }
    },
    true,
  );
  out.addEventListener('change', (e) => {
    if (e.target.id !== 'cols-more') return;
    ui.cols = e.target.checked;
    $('pacing-table').classList.toggle('more', ui.cols);
    $('race').classList.toggle('wide', ui.cols); // the wider table takes the full row
    saveUi();
  });
  out.addEventListener('click', (e) => {
    const p = lastResult?.plan;
    if (p && e.target.closest('#plan-json'))
      download(`${slug(p.course.name)}-plan.json`, JSON.stringify(p, null, 2));
  });
}

function requestRidden() {
  if (!lastResult?.plan || !ride?.info || !lastReq) return;
  $('ridden-out').innerHTML = '<p class="muted small">Comparing…</p>';
  worker.postMessage({
    type: 'check',
    seq: ++seq,
    id: ride.id,
    req: lastReq,
    sections: lastResult.plan.sections,
  });
}

function renderRidden(res, err) {
  const el = $('ridden-out');
  if (!el || !wantRidden) return;
  if (err) {
    el.innerHTML = `<p class="ease">${esc(err)}</p>`;
    return;
  }
  const rd = res.ridden;
  const totals =
    `<b>Ridden ${fmtTime(rd.time)}</b> · AP ${Math.round(rd.ap)} · NP ${Math.round(rd.np)} ` +
    `over ${U().len(rd.lengthMi, 3)} (device distance)`;
  const kappa =
    `Climbing scale that matches this ride (dynamic model): <b>${res.kappa.toFixed(3)}</b>. ` +
    '1.000 means mass, power meter and elevation agree; below 1, you climbed faster than the ' +
    'model says your power allows. One ride is not a calibration.';
  const runs = res.runs.map((x) =>
    numRow(esc(x.label), fmtTime(x.time), `${signed(x.delta)} (${percent(x.pct)}%)`),
  );
  const sections = res.sections.map((s) =>
    numRow(
      esc(s.name),
      s.plannedW != null ? w5(s.plannedW) : '—',
      s.riddenW != null ? Math.round(s.riddenW) : '—',
      fmtTime(s.plannedLap),
      fmtTime(s.riddenLap),
    ),
  );
  el.innerHTML = `
    <p style="margin:10px 0 6px">${totals}</p>
    <div class="two">
      <div class="table-wrap"><table class="data">
        ${numHead(`Model at your own power, ${res.env.tempC} °C`, 'Time', 'Against ridden')}
        <tbody>${runs.join('')}</tbody>
      </table>
      <p class="muted small">${kappa}</p></div>
      <div class="table-wrap"><table class="data">
        ${numHead('Section', 'Plan W', 'Ridden W', 'Plan lap', 'Ridden lap')}
        <tbody>${sections.join('')}</tbody>
      </table></div>
    </div>`;
}

// ---------- helpers ----------
const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'ride';
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function fetchJson(path) {
  const r = await fetch(new URL(path, import.meta.url));
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

// Sample rides in examples/ (the author's own climbs, recorded on a Garmin Edge, no GPS positions).
// Choosing one fills in everything, the file included, so a first visit shows a plan at once.
const EXAMPLES = {
  'mt-charlie': {
    name: 'Mountain Charlie',
    seg: {
      find: 'elev',
      length: '4.027',
      lengthUnit: 'mi',
      mode: 'ends',
      start: '850',
      end: '1934',
      elevUnit: 'ft',
    },
    env: { tempC: '13', massStart: true },
  },
  'diablo-north-gate': {
    name: 'Diablo North Gate',
    seg: { find: 'lap', lap: '2', time: '36:27' },
    env: { tempC: '10', capKmh: '30', massStart: true },
  },
  'mt-hamilton': {
    name: 'Mt Hamilton',
    seg: { find: 'lap', lap: '2' },
    env: { tempC: '12', capKmh: '45' },
  },
};

async function loadExample(key) {
  const ex = EXAMPLES[key];
  if (!ex) return;
  setStatus(`Loading the ${ex.name} example…`, 'busy');
  try {
    const [sections, bytes] = await Promise.all([
      fetchJson(`../examples/${key}-sections.json`),
      fetch(new URL(`../examples/${key}.tcx`, import.meta.url)).then((r) => {
        if (!r.ok) throw new Error(`${key}.tcx: ${r.status}`);
        return r.arrayBuffer();
      }),
    ]);
    state.seg = { ...DEFAULT_INPUTS.seg, name: ex.name, ...ex.seg };
    state.elev = 'file';
    state.env = { ...DEFAULT_INPUTS.env, ...ex.env };
    state.match = 0;
    applySectionsJson(sections);
    loadFile(`${key}.tcx`, bytes);
    foldCards(['file', 'seg', 'sec', 'env']);
  } catch (e) {
    setStatus(`Couldn't load the example: ${e.message}`, 'error');
  }
}

// ---------- start ----------
async function start() {
  $('inputs').addEventListener('submit', (e) => e.preventDefault());
  writeSegForm();
  renderSections();
  renderSectionMode();
  renderSummaries();
  setupFolds();
  setupFileInput();
  setupSections();
  setupRider();
  setupResults();
  for (const id of [
    'seg-name',
    'seg-length',
    'seg-length-unit',
    'seg-start',
    'seg-end',
    'seg-elev-unit',
    'seg-netv',
    'seg-net-unit',
    'seg-time',
    'seg-startpt',
    'seg-endpt',
    'seg-lap',
    'seg-reverse',
    'env-temp',
    'env-cap',
    'env-mode',
    'env-mass',
    'sec-ref',
  ]) {
    $(id).addEventListener('input', readSegForm);
  }
  const radios = ['seg-mode', 'seg-find', 'seg-elev', 'sec-mode'].map((n) => `input[name="${n}"]`);
  document
    .querySelectorAll(radios.join(', '))
    .forEach((r) => r.addEventListener('change', readSegForm));
  $('example').addEventListener('change', (e) => {
    loadExample(e.target.value);
    e.target.value = '';
  });

  try {
    defaultRider = await fetchJson(EXAMPLE_RIDER);
  } catch {
    defaultRider = null;
  }
  if (!rider && defaultRider) {
    // First visit: the example rider, in the units this browser's locale suggests.
    rider = structuredClone(defaultRider);
    rider.units = guessUnits();
    saveRider();
    if (U().metric) {
      const s = state.seg;
      if (s.length === '') s.lengthUnit = 'km';
      if (s.start === '' && s.end === '') s.elevUnit = 'm';
      if (s.net === '') s.netUnit = 'm';
      writeSegForm();
    }
  }
  renderRider();

  let resizeT = null;
  new ResizeObserver(() => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => {
      if (lastResult?.plan && !$('plan-out').hidden)
        drawProfile($('profile-chart'), lastResult, $('tooltip'));
      if (ride?.info) drawOverview($('overview'), ride.info.overview, shaded(), U());
    }, 120);
  }).observe($('results'));

  const last = await files.get();
  if (last?.bytes) loadFile(last.name, last.bytes, { remember: false });
  else if (ui.hasFile) {
    // The remembered file is gone (storage cleared): show the drop zone again.
    ui.hasFile = false;
    saveUi();
    foldCards(['file']);
  }
}

start();
