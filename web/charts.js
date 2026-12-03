// Inline SVG charts: the course profile with target power and the reserve curve (stacked, one
// shared mile axis, each with its own y axis), and a small whole-file overview. No libraries.

import { displayUnits } from '../engine/units.js';

const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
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
const w5 = (P) => 5 * Math.round(P / 5);
const svgSize = (W, H) => `viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"`;
// Attributes several chart elements share.
const NUM_TEXT = 'font-size="11" fill="var(--muted)" class="num"'; // axis numbers
const INK_TEXT = 'font-size="11" fill="var(--ink-2)"'; // titles and labels
const SURFACE_STROKE = 'stroke="var(--surface)" stroke-width="2"'; // a gap in the page colour
const ROUND_2PX = 'stroke-width="2" stroke-linejoin="round" stroke-linecap="round"';

function niceStep(span, target) {
  const raw = span / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  const n = xs.length;
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const f = (x - xs[lo]) / (xs[hi] - xs[lo] || 1);
  return ys[lo] + f * (ys[hi] - ys[lo]);
}

/** Whole-file elevation with the chosen match shaded. */
export function drawOverview(el, overview, match, u = displayUnits()) {
  const W = Math.max(200, el.clientWidth || 340);
  const H = 56;
  const { mi, ft } = overview;
  if (mi.length < 2) {
    el.innerHTML = '';
    return;
  }
  const x0 = mi[0];
  const x1 = mi[mi.length - 1];
  const zMin = Math.min(...ft);
  const zMax = Math.max(...ft);
  const X = (m) => ((m - x0) / (x1 - x0 || 1)) * W;
  const Y = (z) => H - 4 - ((z - zMin) / (zMax - zMin || 1)) * (H - 10);
  const line = mi
    .map((m, i) => `${i ? 'L' : 'M'}${X(m).toFixed(1)},${Y(ft[i]).toFixed(1)}`)
    .join('');
  let band = '';
  let where = '';
  if (match) {
    const a = X(match.startMi);
    const b = X(match.endMi);
    const width = Math.max(2, b - a).toFixed(1);
    const edge = (x) =>
      `<line x1="${x}" x2="${x}" y1="0" y2="${H}" stroke="var(--accent)" stroke-width="1"/>`;
    const rect = `<rect x="${a.toFixed(1)}" y="0" width="${width}" height="${H}"`;
    band = `${rect} fill="var(--accent-wash)"/>
      ${edge(a)}${edge(b)}`;
    where = `, segment at ${u.dUnit} ${u.dist(match.startMi, 1)} to ${u.dist(match.endMi, 1)}`;
  }
  const label = `Elevation over the whole file, ${f1(u.d(x1 - x0))} ${u.dUnit}${where}`;
  const stroke = 'stroke="var(--profile-line)" stroke-width="1.5" stroke-linejoin="round"';
  el.innerHTML = `<svg ${svgSize(W, H)} role="img" aria-label="${label}">
    ${band}
    <path d="${line}L${W},${H}L0,${H}Z" fill="var(--accent-wash)" stroke="none"/>
    <path d="${line}" fill="none" ${stroke}/>
  </svg>`;
}

/**
 * Profile (elevation with section boundaries), target-power strip, reserve curve. Hover anywhere
 * for mile, elevation, grade, section, target and reserve.
 * @param {HTMLElement} el
 * @param {object} result  planFromRide output (plan, profile)
 * @param {HTMLElement} tip  tooltip element
 * @param {object} [u]  display units (engine/units.js); the plan's own by default
 */
export function drawProfile(el, result, tip, u = displayUnits(result.plan.env.units)) {
  const { plan, profile } = result;
  // Positions stay in miles (the plan's); heights are drawn in the display unit.
  const E = profile.ft.map(u.e);
  const W = Math.max(320, el.clientWidth || 800);
  const L = 50;
  const R = 14;
  const pw = W - L - R;
  const T = 18; // check labels
  const eH = 170; // elevation plot
  const sTop = T + eH + 6;
  const sH = 22; // target strip
  const rTop = sTop + sH + 26;
  const rH = 110; // reserve plot
  const axisY = rTop + rH;
  const H = axisY + 24;
  const len = plan.course.lengthMi;
  const X = (m) => L + (m / len) * pw;

  // Elevation axis.
  const zMin = Math.min(...E);
  const zMax = Math.max(...E);
  const zStep = niceStep(zMax - zMin || 100, 5);
  const z0 = Math.floor(zMin / zStep) * zStep;
  const z1 = Math.ceil(zMax / zStep) * zStep;
  const YE = (z) => T + eH - ((z - z0) / (z1 - z0 || 1)) * eH;
  // Reserve axis: 0 to W′.
  const wMax = plan.env.Wp / 1000;
  const wStep = niceStep(wMax, 4);
  const YR = (kj) => rTop + rH - (Math.max(0, kj) / wMax) * rH;

  const parts = [];
  // Gridlines and y labels.
  const gridline = (y, label, stroke = 'var(--grid)') => [
    `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${stroke}" stroke-width="1"/>`,
    `<text x="${L - 6}" y="${y + 4}" text-anchor="end" ${NUM_TEXT}>${label}</text>`,
  ];
  for (let z = z0; z <= z1 + 1e-6; z += zStep)
    parts.push(...gridline(YE(z), Math.round(z).toLocaleString()));
  parts.push(`<text x="${L}" y="${T - 6}" ${INK_TEXT}>Elevation, ${u.eUnit}</text>`);
  for (let w = 0; w <= wMax + 1e-6; w += wStep)
    parts.push(...gridline(YR(w), w, w === 0 ? 'var(--axis)' : 'var(--grid)'));
  parts.push(`<text x="${L}" y="${rTop - 8}" ${INK_TEXT}>Reserve left, kJ (normal day)</text>`);
  // Mile ticks along the bottom. The last one carries the unit, so the unit never lands on a tick
  // label.
  const lenD = u.d(len);
  const mStep = niceStep(lenD, Math.max(3, Math.min(10, Math.floor(pw / 70))));
  const ticks = [];
  for (let d = 0; d <= lenD + 1e-6; d += mStep) ticks.push(d);
  ticks.forEach((d, i) => {
    const x = X(u.toMi(d));
    const unit = i === ticks.length - 1 ? ` ${u.dUnit}` : '';
    parts.push(`<line x1="${x}" x2="${x}" y1="${axisY}" y2="${axisY + 4}" stroke="var(--axis)"/>`);
    parts.push(
      `<text x="${x}" y="${axisY + 16}" text-anchor="middle" ${NUM_TEXT}>` +
        `${+d.toFixed(2)}${unit}</text>`,
    );
  });

  // Elevation: wash plus 2px line, section boundaries as hairlines.
  const pl = profile.mi
    .map((m, i) => `${i ? 'L' : 'M'}${X(m).toFixed(1)},${YE(E[i]).toFixed(1)}`)
    .join('');
  parts.push(`<path d="${pl}L${X(len)},${T + eH}L${X(0)},${T + eH}Z" fill="var(--accent-wash)"/>`);
  for (const s of plan.sections.slice(1)) {
    const x = X(s.fromMi);
    const z = interp(profile.mi, E, s.fromMi);
    parts.push(`<line x1="${x}" x2="${x}" y1="${YE(z)}" y2="${T + eH}" ${SURFACE_STROKE}/>`);
  }
  parts.push(`<path d="${pl}" fill="none" stroke="var(--profile-line)" ${ROUND_2PX}/>`);

  // Target strip: one block per section, 2px surface gap, sequential blue by normal-day target.
  const Ps = plan.sections.map((s) => s.target.normal);
  const pMin = Math.min(...Ps);
  const pMax = Math.max(...Ps);
  plan.sections.forEach((s, k) => {
    const a = X(s.fromMi) + (k ? 1 : 0);
    const b = X(s.toMi) - (k < plan.sections.length - 1 ? 1 : 0);
    const t = (s.target.normal - pMin) / (pMax - pMin || 1);
    const pct = Math.round(t * 100);
    const r = k === 0 || k === plan.sections.length - 1 ? 4 : 2;
    const width = Math.max(1, b - a).toFixed(1);
    const fill = `color-mix(in oklab, var(--seq-hi) ${pct}%, var(--seq-lo))`;
    parts.push(
      `<rect x="${a.toFixed(1)}" y="${sTop}" width="${width}" height="${sH}" rx="${r}" ` +
        `style="fill: ${fill}"/>`,
    );
    const label = s.cls === 'finish' ? `${w5(s.target.normal) - 5}+` : `${w5(s.target.normal)}`;
    if (b - a >= label.length * 7 + 8) {
      // Ink comes from CSS (--on-seq-lo / --on-seq-hi), so it stays right when the theme flips.
      const ink = t > 0.6 ? 'var(--on-seq-hi)' : 'var(--on-seq-lo)';
      const mid = ((a + b) / 2).toFixed(1);
      parts.push(
        `<text x="${mid}" y="${sTop + 15}" text-anchor="middle" font-size="11" font-weight="600" ` +
          `style="fill: ${ink}" class="num">${label}</text>`,
      );
    }
  });

  // Reserve: floor segments (what the plan keeps for a low day and the finish), then the curve.
  const curve = plan.reserveCurve;
  plan.floorsKJ.forEach((fk, j) => {
    if (j === 0 || fk <= 0 || j > plan.sections.length) return;
    const s = plan.sections[j - 1];
    parts.push(
      `<line x1="${X(s.fromMi)}" x2="${X(s.toMi)}" y1="${YR(fk)}" y2="${YR(fk)}" ` +
        'stroke="var(--series-2)" stroke-width="2" stroke-linecap="round"/>',
    );
  });
  const rl = curve
    .map((c, i) => `${i ? 'L' : 'M'}${X(Math.min(len, c.mi)).toFixed(1)},${YR(c.kJ).toFixed(1)}`)
    .join('');
  const rEnd = X(Math.min(len, curve.at(-1).mi));
  parts.push(
    `<path d="${rl}L${rEnd},${rTop + rH}L${X(0)},${rTop + rH}Z" fill="var(--accent-wash)"/>`,
  );
  parts.push(`<path d="${rl}" fill="none" stroke="var(--series-1)" ${ROUND_2PX}/>`);
  if (plan.finish) {
    const x = X(plan.finish.fromMi);
    const y = YR(plan.finish.reserveKJ);
    const kJ = plan.finish.reserveKJ.toFixed(1);
    parts.push(`<circle cx="${x}" cy="${y}" r="4.5" fill="var(--series-1)" ${SURFACE_STROKE}/>`);
    parts.push(
      `<text x="${x - 8}" y="${y - 8}" text-anchor="end" ${INK_TEXT} class="num">` +
        `${kJ} kJ at the kick</text>`,
    );
  }

  // Checks: a line through both plots, labelled at the top. The label goes on one line where
  // there's room before the next check (or the edge), on two lines on a narrow chart, and left of
  // its line last.
  const textW = (t) => t.length * 6; // 11px labels, a little generous
  const marks = plan.checks.map((c, i) => ({
    x: X(c.atMi),
    name: `Check ${i + 1}`,
    at: fmtTime(c.lapTime),
  }));
  const room = (i) => (marks[i + 1]?.x ?? W) - marks[i].x - 8;
  const oneLine = marks.every((m, i) => textW(`${m.name} · ${m.at}`) <= room(i));
  marks.forEach((m, i) => {
    parts.push(
      `<line x1="${m.x}" x2="${m.x}" y1="${T - 2}" y2="${axisY}" ` +
        'stroke="var(--ink-2)" stroke-width="1" opacity="0.55"/>',
    );
    const left = !oneLine && Math.max(textW(m.name), textW(m.at)) > room(i);
    const tx = left ? m.x - 4 : m.x + 4;
    const anchor = left ? ' text-anchor="end"' : '';
    parts.push(
      oneLine
        ? `<text x="${tx}" y="${T + 9}" ${INK_TEXT}>${m.name} · ${m.at}</text>`
        : `<text y="${T + 9}" ${INK_TEXT}${anchor}>` +
            `<tspan x="${tx}">${m.name}</tspan><tspan x="${tx}" dy="12">${m.at}</tspan></text>`,
    );
  });

  // Hover layer.
  parts.push(`<g class="hover" visibility="hidden">
      <rect class="hl" y="${T}" height="${eH}" fill="var(--ink)" opacity="0.05"/>
      <line class="cx" y1="${T}" y2="${axisY}" stroke="var(--ink)" stroke-width="1" opacity="0.6"/>
      <circle class="pe" r="4.5" fill="var(--profile-line)" ${SURFACE_STROKE}/>
      <circle class="pr" r="4.5" fill="var(--series-1)" ${SURFACE_STROKE}/>
    </g>
    <rect class="hit" x="${L}" y="${T}" width="${pw}" height="${axisY - T}" fill="transparent"/>`);

  const label =
    'Course profile with target power by section and the reserve curve. The pacing table below ' +
    'has the same numbers.';
  el.innerHTML = `<svg ${svgSize(W, H)} role="img" aria-label="${label}">${parts.join('')}</svg>`;

  const svg = el.querySelector('svg');
  const g = svg.querySelector('.hover');
  const hit = svg.querySelector('.hit');
  const set = (sel, attrs) => {
    const n = g.querySelector(sel);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  };
  const move = (ev) => {
    const box = svg.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * W;
    const mi = Math.min(len, Math.max(0, ((px - L) / pw) * len));
    const k = Math.max(
      0,
      plan.sections.findIndex((s) => mi >= s.fromMi - 1e-9 && mi <= s.toMi + 1e-9),
    );
    const s = plan.sections[k];
    const z = interp(profile.mi, E, mi);
    const gr = interp(profile.mi, profile.grade, mi);
    const kj = interp(
      curve.map((c) => c.mi),
      curve.map((c) => c.kJ),
      mi,
    );
    const x = X(mi);
    g.setAttribute('visibility', 'visible');
    set('.cx', { x1: x, x2: x });
    set('.pe', { cx: x, cy: YE(z) });
    set('.pr', { cx: x, cy: YR(kj) });
    set('.hl', { x: X(s.fromMi), width: Math.max(1, X(s.toMi) - X(s.fromMi)) });
    const tgt =
      s.cls === 'finish' ? `${w5(s.target.normal) - 5}+ W` : `${s.range[0]}–${s.range[1]} W`;
    const row = (k, v) => `<div class="row"><span>${k}</span><span>${v}</span></div>`;
    tip.innerHTML = `<b>${esc(s.name)}</b> <span class="muted">${esc(s.cls)}</span>
      ${row(u.place, u.dist(mi))}
      ${row('Elevation', `${Math.round(z).toLocaleString()} ${u.eUnit}`)}
      ${row('Grade here', `${(gr * 100).toFixed(1)}%`)}
      ${row('Section target', tgt)}
      ${row('Lap at section end', fmtTime(s.lap))}
      ${row('Reserve here', `${kj.toFixed(1)} kJ`)}`;
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = ev.clientX + 14;
    if (left + tw > window.innerWidth - 8) left = ev.clientX - tw - 14;
    let top = ev.clientY - th - 12;
    if (top < 8) top = ev.clientY + 16;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${top}px`;
  };
  const leave = () => {
    g.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', leave);
}
