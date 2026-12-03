// Elevation sources for a course and the cross-check between two of them (design section 5.3).
// A course line (ride, route or segment) can carry its own altitude, take a DEM's, or both, so
// the barometer's day-to-day error and a DEM's spikes can be seen side by side.

import { interp } from './build.js';
import { demElevations } from '../elev/dem.js';

const FT = 0.3048;

/** Positions every `stepM` metres along the samples' line between two distances. */
export function linePoints(samples, startDist, endDist, stepM = 20) {
  const fix = samples.filter((s) => s.dist !== null && s.lat != null && s.lon != null);
  if (fix.length < 2) throw new Error('This file has no positions, so a DEM cannot be used for it');
  const xs = fix.map((s) => s.dist);
  const d0 = startDist ?? xs[0];
  const d1 = endDist ?? xs[xs.length - 1];
  const n = Math.max(2, Math.round((d1 - d0) / stepM) + 1);
  const step = (d1 - d0) / (n - 1);
  const lat = fix.map((s) => s.lat);
  const lon = fix.map((s) => s.lon);
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = d0 + i * step;
    out.push({ dist: d, lat: interp(xs, lat, d), lon: interp(xs, lon, d) });
  }
  return out;
}

/**
 * Samples between two distances with their altitude replaced by DEM elevation (interpolated from
 * points every `stepM` metres). Other fields are kept, so a ride's power and time stay usable.
 * @returns {Promise<{samples:object[], dem:{provider:string, label:string, resM:number|null,
 *                    missing:number, points:number, fetched:number}}>}
 */
export async function withDemElevation(
  samples,
  { startDist, endDist, stepM = 20, ...demOpts } = {},
) {
  const pts = linePoints(samples, startDist, endDist, stepM);
  const r = await demElevations(pts, demOpts);
  const ok = pts.map((p, i) => ({ d: p.dist, z: r.z[i] })).filter((x) => x.z !== null);
  if (ok.length < 2) throw new Error(`${r.label} has no elevation for this course`);
  const xs = ok.map((x) => x.d);
  const zs = ok.map((x) => x.z);
  const lo = pts[0].dist;
  const hi = pts[pts.length - 1].dist;
  const out = samples
    .filter((s) => s.dist !== null && s.dist >= lo - 1e-6 && s.dist <= hi + 1e-6)
    .map((s) => ({ ...s, alt: interp(xs, zs, s.dist) }));
  // Keep the window's exact ends even where the file has no sample there.
  if (!out.length || out[0].dist > lo + 1e-6)
    out.unshift({
      ...pts[0],
      t: null,
      alt: zs[0],
      power: null,
      hr: null,
      cad: null,
      speed: null,
      temp: null,
    });
  if (out[out.length - 1].dist < hi - 1e-6)
    out.push({
      ...pts[pts.length - 1],
      t: null,
      alt: zs[zs.length - 1],
      power: null,
      hr: null,
      cad: null,
      speed: null,
      temp: null,
    });
  const res = r.resM.filter((v) => v != null).sort((a, b) => a - b);
  return {
    samples: out,
    dem: {
      provider: r.provider,
      label: r.label,
      resM: res.length ? res[res.length >> 1] : null,
      missing: pts.length - ok.length,
      points: pts.length,
      fetched: r.fetched,
    },
  };
}

/**
 * Compare two elevation profiles of the same course (section 5.3's three disagreements):
 * - a level shift: the difference between them steps by more than `shiftM` within 200 m and stays;
 * - spikes: grades differ by more than `spikePts` points over 100 m with no lasting offset;
 * - scale: total climbing differs by more than 3%, which the app reports but cannot resolve.
 * @param {{s:number[], z:number[]}} a  e.g. the barometric profile
 * @param {{s:number[], z:number[]}} b  e.g. the DEM profile
 */
export function compareElevation(a, b, { shiftM = 10, spikePts = 5 } = {}) {
  const L = Math.min(a.s[a.s.length - 1], b.s[b.s.length - 1]);
  const step = 50;
  const s = [];
  for (let x = 0; x <= L + 1e-6; x += step) s.push(x);
  const za = s.map((x) => interp(a.s, a.z, x));
  const zb = s.map((x) => interp(b.s, b.z, x));
  const d = za.map((v, i) => zb[i] - za[i]);
  const gain = (z) => z.reduce((g, v, i) => (i && v > z[i - 1] ? g + v - z[i - 1] : g), 0);
  const levelShifts = [];
  const w = 4; // 200 m
  for (let i = w; i + w < d.length; i++) {
    const before = d.slice(i - w, i).reduce((x, y) => x + y, 0) / w;
    const after = d.slice(i, i + w).reduce((x, y) => x + y, 0) / w;
    const later = d.slice(i + w, Math.min(d.length, i + 3 * w));
    const stays = later.length && later.every((v) => Math.abs(v - after) < shiftM / 2);
    if (
      Math.abs(after - before) > shiftM &&
      stays &&
      (!levelShifts.length || s[i] - levelShifts.at(-1).atM > 400)
    ) {
      levelShifts.push({ atM: s[i], stepM: after - before });
    }
  }
  const spikes = [];
  for (let i = 2; i < s.length; i++) {
    const ga = (za[i] - za[i - 2]) / (2 * step);
    const gb = (zb[i] - zb[i - 2]) / (2 * step);
    if (Math.abs(ga - gb) * 100 > spikePts && (!spikes.length || s[i] - spikes.at(-1).atM > 150)) {
      spikes.push({ atM: s[i - 1], gradeA: ga, gradeB: gb });
    }
  }
  const gA = gain(za);
  const gB = gain(zb);
  const scale = gA > 0 ? gB / gA - 1 : 0;
  return {
    gainA: gA,
    gainB: gB,
    netA: za[za.length - 1] - za[0],
    netB: zb[zb.length - 1] - zb[0],
    scale,
    scaleFlag: Math.abs(scale) > 0.03,
    levelShifts,
    spikes,
    rmsM: Math.sqrt(d.reduce((x, v) => x + (v - d[0]) ** 2, 0) / d.length),
  };
}

/**
 * One-line summaries of a comparison, in feet, for the command line and the page. The first line is
 * the totals; any after it are disagreements worth a look. `scaleHint` says how to fix a scale gap.
 */
export function describeComparison(
  c,
  nameA,
  nameB,
  { scaleHint = 'Plan on both, or scale to a reference net climb with net=.' } = {},
) {
  const ft = (m) => Math.round(m / FT);
  const mile = (m) => (m / 1609.344).toFixed(2);
  const scale = `${c.scale >= 0 ? '+' : ''}${(c.scale * 100).toFixed(1)}%`;
  const out = [
    `Climbing: ${nameA} ${ft(c.gainA)} ft, ${nameB} ${ft(c.gainB)} ft (${scale}). ` +
      `Net: ${ft(c.netA)} vs ${ft(c.netB)} ft.`,
  ];
  if (c.scaleFlag) out.push(`They disagree on total climbing by more than 3%. ${scaleHint}`);
  for (const l of c.levelShifts)
    out.push(
      `Level shift of ${ft(l.stepM)} ft at mile ${mile(l.atM)}: one source jumped ` +
        '(a barometer reset or a bad stitch).',
    );
  if (c.spikes.length) {
    const n = c.spikes.length;
    out.push(
      `${n} spot${n > 1 ? 's' : ''} where the grades differ by more than 5 points over 100 m ` +
        `(first at mile ${mile(c.spikes[0].atM)}): check those pitches on the map.`,
    );
  }
  return out;
}
