// Power curve and the day's ceiling from a ride (design §4.4, §6.5; appendix A.3).
//
// Bests are mean-maximal power (W) over sliding windows of a 1 Hz series. Long-effort points (np)
// are whole efforts' NP from `climbcard ceiling`: NP over a window inside a longer ride mixes a hard hour
// with easy riding and overstates what the rider could hold. curveAt() reads between points in
// log-duration.

import { reserveSeries, cpFloor } from './reserve.js';

/** Durations the curve command reports, in seconds. */
export const CURVE_DURATIONS = [
  5, 15, 30, 60, 90, 120, 180, 300, 600, 1200, 1800, 2400, 3600, 4800, 5400, 6000,
];

/** Best average power for each duration (s). Durations longer than the series give null. */
export function meanMax(p, durs = CURVE_DURATIONS) {
  const pre = new Float64Array(p.length + 1);
  for (let i = 0; i < p.length; i++) pre[i + 1] = pre[i] + p[i];
  return durs.map((d) => {
    if (d > p.length) return { s: d, W: null, at: null };
    let best = -1;
    let at = 0;
    for (let i = 0; i + d <= p.length; i++) {
      const a = pre[i + d] - pre[i];
      if (a > best) [best, at] = [a, i];
    }
    return { s: d, W: best / d, at };
  });
}

/**
 * Value of a curve at a duration, interpolated linearly in log-duration between the two nearest
 * points that have it. Beyond the longest point it keeps falling at the slope of the last two
 * points (never rising); below the shortest it gives null.
 * @param {{s:number}[]} points  sorted or not; each with the key asked for
 * @param {number} durS
 * @param {'W'|'np'} key
 */
export function curveAt(points, durS, key = 'W') {
  const pts = (points ?? []).filter((p) => p[key] != null && p.s > 0).sort((a, b) => a.s - b.s);
  if (!pts.length || durS < pts[0].s) return null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (durS >= a.s && durS <= b.s) {
      const f = Math.log(durS / a.s) / Math.log(b.s / a.s);
      return a[key] + f * (b[key] - a[key]);
    }
  }
  const last = pts[pts.length - 1];
  if (durS === last.s || pts.length === 1) return last[key];
  const prev = pts[pts.length - 2];
  const slope = Math.min(0, (last[key] - prev[key]) / Math.log(last.s / prev.s));
  return last[key] + slope * Math.log(durS / last.s);
}

/**
 * The day's ceiling from one hard effort (appendix A.3): the CP at which the reserve just touches
 * zero, for W′ and W′ ± 4 kJ, starting full. Plus where the low point falls and whether the
 * effort looks emptied: either the low point is at the line, or near it 30 s power fell more than
 * 8% while heart rate stayed within 3 bpm of its peak.
 * @param {number[]} p   1 Hz power over the effort
 * @param {number[]} hr  1 Hz heart rate (nulls allowed)
 * @param {number} Wp    J
 */
export function ceilingFit(p, hr, Wp) {
  const cp = cpFloor(p, Wp);
  if (cp == null) return null;
  const alt = [Wp - 4000, Wp + 4000].map((w) => ({ wpJ: w, cp: cpFloor(p, w) }));
  const w = reserveSeries(p, 1, cp, Wp);
  let m = 0;
  for (let i = 1; i < w.length; i++) if (w[i] < w[m]) m = i;
  const n = p.length;
  const avg = (a, b) => {
    const xs = p.slice(Math.max(0, a), Math.min(n, b));
    return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
  };
  const atLine = m >= n - Math.max(30, 0.03 * n);
  let fade = false;
  if (!atLine) {
    const before = avg(m - 60, m - 30);
    const after = avg(m + 30, m + 60);
    const hs = hr.filter((x) => x != null);
    const peak = hs.length
      ? Math.max(...hr.slice(0, Math.min(n, m + 60)).filter((x) => x != null))
      : null;
    const near = hr.slice(Math.max(0, m - 30), Math.min(n, m + 30)).filter((x) => x != null);
    const hrNear = near.length ? near.reduce((s, x) => s + x, 0) / near.length : null;
    fade =
      before != null &&
      after != null &&
      after < 0.92 * before &&
      peak != null &&
      hrNear != null &&
      peak - hrNear <= 3;
  }
  return {
    cp,
    wpJ: Wp,
    alt,
    lowAtS: m,
    lowAtFrac: m / n,
    endKJ: w[n - 1] / 1000,
    emptied: atLine || fade,
    why: atLine
      ? 'reserve empty at the line'
      : fade
        ? 'power faded at the low point with heart rate near its peak'
        : 'reserve recovered after its low point and power held: ' +
          'a floor on the day, not the ceiling',
    durS: n,
    ap: avg(0, n),
  };
}
