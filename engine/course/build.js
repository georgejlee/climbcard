// Turn samples (from a ride or a course file) into a course: elevation every STEP metres,
// smoothed, with grade, gain and data-quality flags. Design §5.2, appendix A.2.

export const STEP = 10; // metres between course points

/** Linear interpolation of y at x on a sorted xs array. */
export function interp(xs, ys, x) {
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

/** Gaussian smoothing on a uniform grid; sigma in grid steps. Edges use the available window. */
export function gaussianSmooth(ys, sigmaSteps) {
  if (sigmaSteps <= 0) return ys.slice();
  const r = Math.ceil(3 * sigmaSteps);
  const w = [];
  for (let k = -r; k <= r; k++) w.push(Math.exp(-(k * k) / (2 * sigmaSteps * sigmaSteps)));
  const out = new Array(ys.length);
  for (let i = 0; i < ys.length; i++) {
    let s = 0;
    let ws = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j < 0 || j >= ys.length) continue;
      s += w[k + r] * ys[j];
      ws += w[k + r];
    }
    out[i] = s / ws;
  }
  return out;
}

const SIGMA_M = { device: 25, course: 40, dem: 60 };

/**
 * Build a course from samples between two ride distances.
 * @param {import('../io/tcx.js').Sample[]} samples
 * @param {{startDist?:number, endDist?:number, source?:'device'|'course'|'dem', name?:string}} opts
 */
export function buildCourse(samples, opts = {}) {
  const pts = samples.filter((s) => s.dist !== null && s.alt !== null);
  // Keep distance strictly increasing (devices repeat a value while stopped).
  const xs = [];
  const zs = [];
  const lat = [];
  const lon = [];
  for (const p of pts) {
    if (xs.length && p.dist <= xs[xs.length - 1]) continue;
    xs.push(p.dist);
    zs.push(p.alt);
    lat.push(p.lat);
    lon.push(p.lon);
  }
  const d0 = opts.startDist ?? xs[0];
  const d1 = opts.endDist ?? xs[xs.length - 1];
  const n = Math.max(2, Math.round((d1 - d0) / STEP) + 1);
  const step = (d1 - d0) / (n - 1);
  const source = opts.source ?? 'device';
  const sigma = SIGMA_M[source] / step;
  // Smooth over a padded window so the ends are not pulled toward the interior, then trim.
  const padN = Math.ceil(3 * sigma);
  const padLo = Math.max(0, Math.min(padN, Math.floor((d0 - xs[0]) / step)));
  const padHi = Math.max(0, Math.min(padN, Math.floor((xs[xs.length - 1] - d1) / step)));
  const zPad = [];
  for (let i = -padLo; i < n + padHi; i++) zPad.push(interp(xs, zs, d0 + i * step));
  const zSm = gaussianSmooth(zPad, sigma);
  const s = [];
  const zRaw = [];
  const z = [];
  // Positions: interpolate between fixes only, skipping dropouts (never toward 0,0).
  const fix = xs.map((_, i) => i).filter((i) => lat[i] != null && lon[i] != null);
  const hasPos = fix.length >= 2;
  const xsP = fix.map((i) => xs[i]);
  const latP = fix.map((i) => lat[i]);
  const lonP = fix.map((i) => lon[i]);
  const la = [];
  const lo = [];
  for (let i = 0; i < n; i++) {
    const x = d0 + i * step;
    s.push(i * step);
    zRaw.push(zPad[i + padLo]);
    z.push(zSm[i + padLo]);
    if (hasPos) {
      la.push(interp(xsP, latP, x));
      lo.push(interp(xsP, lonP, x));
    }
  }
  return finishCourse({
    name: opts.name ?? 'course',
    s,
    z,
    zRaw,
    lat: hasPos ? la : null,
    lon: hasPos ? lo : null,
    source,
    rideStart: d0,
    distScale: 1,
  });
}

/**
 * Copy of a course stretched to a reference length (for example Strava's segment length, so that
 * section miles typed from a Strava-based card line up). The rider's device distance differs by a
 * few percent on twisty roads; distScale records the factor so lap distances can be converted back.
 */
export function scaleCourse(course, lengthM) {
  const f = lengthM / course.length;
  return finishCourse({
    ...course,
    s: course.s.map((x) => x * f),
    distScale: (course.distScale ?? 1) * f,
  });
}

/**
 * Copy of a course with its climbing scaled about the start: z -> z0 + f·(z - z0). Used to match a
 * reference net climb (Strava's "Elev Difference" or USGS), because a barometric altimeter's net
 * climb on the same road varies 2–4% from day to day (design §5.3).
 */
export function scaleElevation(course, f) {
  const z0 = course.z[0];
  const sc = (z) => z.map((v) => z0 + (v - z0) * f);
  return finishCourse({
    ...course,
    z: sc(course.z),
    zRaw: course.zRaw ? sc(course.zRaw) : null,
    elevScale: (course.elevScale ?? 1) * f,
  });
}

function finishCourse(c) {
  const n = c.s.length;
  const grade = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) grade[i] = (c.z[i + 1] - c.z[i]) / (c.s[i + 1] - c.s[i]);
  let gain = 0;
  for (let i = 1; i < n; i++) if (c.z[i] > c.z[i - 1]) gain += c.z[i] - c.z[i - 1];
  const course = { ...c, grade, length: c.s[n - 1], gain, flags: [] };
  course.flags = elevationFlags(course);
  return course;
}

/**
 * Coarser copy of a course with points every binM metres (the hand-run models used 0.05 mi bins).
 * Returns the binned course and, for each bin, the range of fine pieces it covers.
 */
export function rebin(course, binM) {
  const sM = [];
  for (let x = 0; x < course.length - 1e-6; x += binM) sM.push(x);
  sM.push(course.length);
  const z = sM.map((x) => interp(course.s, course.z, x));
  const step = course.s[1] - course.s[0];
  const pieces = [];
  for (let b = 0; b < sM.length - 1; b++)
    pieces.push([Math.round(sM[b] / step), Math.round(sM[b + 1] / step)]);
  const coarse = finishCourse({ ...course, s: sM, z, zRaw: z.slice(), lat: null, lon: null });
  return { course: coarse, pieces };
}

/** Time-weighted average of a per-piece quantity over each bin from rebin(). */
export function binAverage(values, pieceTimes, pieces) {
  return pieces.map(([a, b]) => {
    let e = 0;
    let t = 0;
    for (let i = a; i < b; i++) {
      e += values[i] * pieceTimes[i];
      t += pieceTimes[i];
    }
    return t > 0 ? e / t : (values[a] ?? 0);
  });
}

/** Single-source checks from appendix A.2. Roads do not do these things. */
export function elevationFlags(course) {
  const flags = [];
  const { s, z } = course;
  const per = Math.max(1, Math.round(30 / (s[1] - s[0])));
  let run = 0;
  for (let i = 0; i < course.grade.length; i++) {
    run = Math.abs(course.grade[i]) > 0.25 ? run + 1 : 0;
    if (run === per)
      flags.push({
        type: 'steep_over_25pct',
        atM: s[i],
        note: 'Grade over 25% for more than 30 m',
      });
  }
  const w = Math.max(1, Math.round(100 / (s[1] - s[0])));
  for (let i = w; i + 2 * w < s.length; i += w) {
    const g0 = (z[i] - z[i - w]) / (s[i] - s[i - w]);
    const g1 = (z[i + w] - z[i]) / (s[i + w] - s[i]);
    const g2 = (z[i + 2 * w] - z[i + w]) / (s[i + 2 * w] - s[i + w]);
    if (Math.abs(g1 - g0) > 0.12 && Math.abs(g1 - g2) > 0.12) {
      flags.push({
        type: 'grade_spike',
        atM: s[i],
        note: '100 m grade differs from both neighbours by over 12 points',
      });
    }
  }
  return flags;
}
