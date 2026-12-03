// In-ride checks and the low-day reserve floor. Design §6.3–6.4, appendix A.5–A.6.
//
// Names used here (docs/appendix-a-model.md, A.6):
//   K, j        number of sections; boundary j is the start of section j
//   T, t        the plan's total time, and the elapsed time at a boundary, s
//   D, E, S, H  a boundary's score terms: the share of the work above CP still to come, an easy
//               section to read heart rate on, time to settle in, just after a dip or descent
//   X           1 when within 240 s of a check already chosen
//   CP, Wp, w   the day's ceiling (W), W′ (the reserve's size, J), reserve left (J)
//   acc         seconds above the low-day CP since the last check

import { updateReserve } from '../model/reserve.js';

const EASY_FOR_LOOKING = new Set(['dip', 'flat', 'false flat', 'bench']);
const AFTER_EASING = new Set(['dip', 'descent']);

/**
 * Choose check points at section boundaries (boundary j = start of section j).
 * @param sections  classified sections
 * @param run       evaluator run() of the normal plan
 * @param day       normal day {CP}
 * @param {{massStart?:boolean}} o
 * @returns {{boundary:number, kind:'early'|'main', t:number}[]}
 */
export function chooseChecks(sections, run, day, o = {}) {
  const K = sections.length;
  const T = run.total;
  const above = run.secs.map((s) => Math.max(0, s.P - day.CP) * s.time);
  const totalAbove = above.reduce((a, b) => a + b, 0) || 1;
  const cands = [];
  for (let j = 1; j < K; j++) {
    const t = run.secs[j - 1].lap;
    const D = above.slice(j).reduce((a, b) => a + b, 0) / totalAbove;
    const next = sections[j];
    const E =
      EASY_FOR_LOOKING.has(next.cls) || (next.cls === 'climb' && next.steepGrade < 0.08) ? 1 : 0;
    const S = Math.min(1, t / 600);
    // Heart rate drops on a dip or descent, so a check straight after one can't read the day.
    const H = AFTER_EASING.has(sections[j - 1].cls) ? 3 : 0;
    cands.push({ boundary: j, t, base: 3 * D + 2 * E + S - H });
  }
  const chosen = [];
  const pick = (kind, lo, hi) => {
    let best = null;
    for (const c of cands) {
      if (c.t < lo || c.t > hi) continue;
      const X = chosen.some((x) => Math.abs(x.t - c.t) < 240) ? 1 : 0;
      const score = c.base - 2 * X;
      if (!best || score > best.score) best = { ...c, score };
    }
    if (best) chosen.push({ boundary: best.boundary, kind, t: best.t });
  };
  const firstAbove = run.secs[0].P > day.CP;
  // Over an hour the early read decides the level for the rest (Hamilton: mile 3.4, 21 of 97
  // minutes), so there is always one, at 15–30% of the way.
  const long = T > 3600;
  if (T >= 720 && (o.massStart || firstAbove || long))
    pick('early', long ? 0.15 * T : 180, long ? 0.3 * T : 420);
  const before = chosen.length;
  pick('main', 0.4 * T, 0.55 * T);
  // Long sections can leave no boundary in that window; widen it rather than go without.
  if (chosen.length === before) pick('main', 0.3 * T, 0.65 * T);
  return chosen.sort((a, b) => a.boundary - b.boundary);
}

/**
 * Floor at each boundary: (CP_normal − CP_low) × seconds above CP_low since the last check,
 * + 0.5 kJ.
 * Applies up to the last check; after it the rider has switched to the targets for their day.
 */
export function floorsFromChecks(run, checks, normalCP, lowCP, kickFloor = 0) {
  const K = run.secs.length;
  const floors = new Array(K + 1).fill(0);
  const lastCheck = checks.length ? Math.max(...checks.map((c) => c.boundary)) : 0;
  const checkAt = new Set(checks.map((c) => c.boundary));
  let acc = 0;
  for (let j = 1; j <= K; j++) {
    const s = run.secs[j - 1];
    if (s.P > lowCP) acc += s.time;
    if (j <= lastCheck) floors[j] = (normalCP - lowCP) * acc + 500;
    if (checkAt.has(j)) acc = 0;
  }
  if (K >= 1) floors[K - 1] = Math.max(floors[K - 1], kickFloor);
  return floors;
}

/**
 * A rider whose CP is at the low end follows the normal targets to check c. Returns their reserve
 * at each check (worst case: no earlier switch).
 */
export function lowRiderReserveAtChecks(run, checks, lowCP, Wp) {
  return checks.map((c) => {
    let w = Wp;
    let min = w;
    for (let k = 0; k < c.boundary; k++) {
      const s = run.secs[k];
      w = Math.min(Wp, updateReserve(w, s.P, s.time, lowCP, Wp));
      min = Math.min(min, w);
    }
    return { boundary: c.boundary, reserve: w, min };
  });
}
