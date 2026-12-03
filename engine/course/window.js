// Where a course sits inside a ride file, when finding it by elevation isn't enough:
// - a lap press: the rider hit lap at the bottom, so the window starts exactly there (the barometer
//   can drift tens of feet between days, which moves an elevation-based match);
// - reversed: a climb built from a ride that descended it (only the road's shape is used).

import { interp } from './build.js';

const withDist = (samples) => samples.filter((s) => s.dist !== null && s.t != null);

/** Ride distance at a ride time (seconds from the start), by interpolation. */
export function distAtTime(samples, t) {
  const pts = withDist(samples);
  if (!pts.length) throw new Error('This file has no distance');
  return interp(
    pts.map((p) => p.t),
    pts.map((p) => p.dist),
    t,
  );
}

/**
 * Laps as Garmin Connect numbers them (lap 1 starts at the start of the ride).
 * @param samples  ride samples
 * @param lapStarts  lap start times in seconds from the ride start (parsed.laps)
 */
export function lapList(samples, lapStarts) {
  const pts = withDist(samples);
  if (!pts.length || !lapStarts?.length) return [];
  const tEnd = pts[pts.length - 1].t;
  // Lap 1 can start a little before the first recorded point (Garmin: 73 s on Nov 14); clamp it
  // to 0.
  const starts = [
    ...new Set(lapStarts.filter((t) => t != null && t < tEnd).map((t) => Math.max(0, t))),
  ].sort((a, b) => a - b);
  return starts.map((t0, i) => {
    const t1 = i + 1 < starts.length ? starts[i + 1] : tEnd;
    const inLap = pts.filter((p) => p.t >= t0 && p.t <= t1);
    const alts = inLap.filter((p) => p.alt !== null);
    const pw = inLap.filter((p) => p.power != null);
    const d0 = distAtTime(pts, t0);
    const d1 = distAtTime(pts, t1);
    return {
      n: i + 1,
      startS: t0,
      durationS: t1 - t0,
      startDist: d0,
      endDist: d1,
      distM: d1 - d0,
      netM: alts.length > 1 ? alts[alts.length - 1].alt - alts[0].alt : null,
      avgW: pw.length ? pw.reduce((a, p) => a + p.power, 0) / pw.length : null,
    };
  });
}

/**
 * The stretch of ride covered by lap `n` (Garmin numbering). By default it runs to the next lap
 * press; `durationS` (for example the segment's time on Strava) ends it earlier or later instead.
 * @returns {{startDist:number, endDist:number, lap:object}}
 */
export function lapWindow(samples, lapStarts, n, { durationS } = {}) {
  const laps = lapList(samples, lapStarts);
  if (!laps.length) throw new Error('This file has no laps');
  const lap = laps[n - 1];
  if (!lap) throw new Error(`Lap ${n} isn't in this file: it has laps 1–${laps.length}`);
  const endDist = durationS != null ? distAtTime(samples, lap.startS + durationS) : lap.endDist;
  if (!(endDist > lap.startDist)) throw new Error(`Lap ${n} covers no distance`);
  return { startDist: lap.startDist, endDist, lap };
}

/**
 * The same road ridden the other way: distance measured from the far end, points in reverse order.
 * Power, heart rate, cadence and speed belong to the original direction, so they are dropped.
 */
export function reverseSamples(samples) {
  const pts = withDist(samples);
  if (!pts.length) throw new Error('This file has no distance');
  const D = pts[pts.length - 1].dist;
  const T = pts[pts.length - 1].t;
  return pts
    .slice()
    .reverse()
    .map((p) => ({
      ...p,
      t: T - p.t,
      dist: D - p.dist,
      power: null,
      hr: null,
      cad: null,
      speed: null,
    }));
}
