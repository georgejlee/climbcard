// Map a ride's own power onto a course built from the same ride (distance-based).
// Aligning another ride by position isn't built yet.

/**
 * Resample samples to 1 Hz by linear interpolation in time. Gaps over maxGapS are filled with 0 W.
 */
export function resample1Hz(samples, t0, t1, maxGapS = 10) {
  const out = [];
  let k = 0;
  for (let t = t0; t <= t1; t += 1) {
    while (k < samples.length - 2 && samples[k + 1].t < t) k++;
    const a = samples[k];
    const b = samples[k + 1] ?? a;
    const span = b.t - a.t || 1;
    const f = Math.min(1, Math.max(0, (t - a.t) / span));
    const lerp = (x, y) => (x == null || y == null ? (x ?? y) : x + f * (y - x));
    out.push({
      t,
      dist: lerp(a.dist, b.dist),
      alt: lerp(a.alt, b.alt),
      power: span > maxGapS ? 0 : (lerp(a.power, b.power) ?? 0),
      hr: lerp(a.hr, b.hr),
      speed: lerp(a.speed, b.speed),
    });
  }
  return out;
}

/**
 * Time-weighted power on each course piece, plus the actual time at each course point.
 * @param samples  ride samples (same ride the course was built from)
 * @param course   from buildCourse, with rideStart
 */
export function actualOnCourse(samples, course) {
  const startD = course.rideStart;
  const endD = startD + course.length;
  const pts = samples.filter((s) => s.dist !== null);
  let i0 = pts.findIndex((s) => s.dist >= startD);
  let i1 = pts.findIndex((s) => s.dist >= endD);
  // A course built to the file's last point can end a hair past it after rounding.
  if (i1 < 0 && pts.length && endD - pts[pts.length - 1].dist < 1) i1 = pts.length - 1;
  if (i0 < 0 || i1 < 0) throw new Error('Course is not inside this ride');
  i0 = Math.max(0, i0 - 1);
  const sec = resample1Hz(pts, pts[i0].t, pts[i1].t);
  const n = course.s.length;
  const eSum = new Array(n - 1).fill(0);
  const tSum = new Array(n - 1).fill(0);
  const tAt = new Array(n).fill(null);
  for (let k = 1; k < sec.length; k++) {
    const sMid = 0.5 * (sec[k].dist + sec[k - 1].dist) - startD;
    const piece = Math.floor(sMid / (course.s[1] - course.s[0]));
    if (piece < 0 || piece >= n - 1) continue;
    eSum[piece] += sec[k].power;
    tSum[piece] += 1;
  }
  // Time at each course point by interpolating distance -> time.
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = startD + course.s[i];
    while (k < sec.length - 2 && sec[k + 1].dist < d) k++;
    const a = sec[k];
    const b = sec[k + 1] ?? a;
    const f = b.dist > a.dist ? (d - a.dist) / (b.dist - a.dist) : 0;
    tAt[i] = a.t + Math.min(1, Math.max(0, f)) * (b.t - a.t);
  }
  const t0 = tAt[0];
  const time = tAt.map((t) => t - t0);
  // Pieces crossed in under a second get the power of the second that covered them.
  const power = new Array(n - 1);
  let last = 0;
  for (let i = 0; i < n - 1; i++) {
    if (tSum[i] > 0) last = eSum[i] / tSum[i];
    power[i] = last;
  }
  const inEffort = sec.filter((x) => x.dist >= startD && x.dist <= endD);
  return { power, time, total: time[n - 1], sec: inEffort };
}
