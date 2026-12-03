// Find a segment inside a ride or route without Strava's API (design section 5.2, step 2).
// The rider types the segment's length and its net climb ("Elev Difference") or start/end
// elevations from its Strava page; optionally the elapsed time of a known effort. Net climb, not
// total gain: the windows are compared end to end.
//
// Device distance and Strava's map distance differ by a few percent on twisty roads (Mt Charlie:
// the Edge measured 4.107 mi for Strava's 4.027), so the length is matched within a tolerance and
// elevation does most of the work.

/**
 * @param {import('../io/tcx.js').Sample[]} samples  with dist and alt
 * @param {{lengthM:number, lengthTol?:number, netM?:number, startAltM?:number, endAltM?:number,
 *          elapsedS?:number}} target
 * @returns {{startDist:number, endDist:number, elapsed:number, avgW:number|null, net:number,
 *            score:number}[]} best first
 */
export function findSegment(samples, target) {
  const tol = target.lengthTol ?? 0.05;
  const raw = samples.filter((s) => s.dist !== null && s.alt !== null);
  // Thin to about one point per 10 m so the pair search stays fast on long rides.
  const pts = [];
  for (const p of raw) if (!pts.length || p.dist - pts[pts.length - 1].dist >= 10) pts.push(p);
  const found = [];
  let jLo = 0;
  for (let i = 0; i < pts.length; i++) {
    if (target.startAltM != null && Math.abs(pts[i].alt - target.startAltM) > 40) continue;
    while (jLo < pts.length && pts[jLo].dist - pts[i].dist < target.lengthM * (1 - tol)) jLo++;
    if (jLo >= pts.length) break;
    for (
      let j = jLo;
      j < pts.length && pts[j].dist - pts[i].dist <= target.lengthM * (1 + tol);
      j++
    ) {
      const net = pts[j].alt - pts[i].alt;
      const len = pts[j].dist - pts[i].dist;
      let score = (Math.abs(len / target.lengthM - 1) / tol) * 0.5;
      if (target.netM != null)
        score += Math.abs(net - target.netM) / Math.max(30, Math.abs(target.netM) * 0.05);
      if (target.startAltM != null) score += Math.abs(pts[i].alt - target.startAltM) / 3;
      if (target.endAltM != null) score += Math.abs(pts[j].alt - target.endAltM) / 3;
      const elapsed = pts[j].t - pts[i].t;
      if (target.elapsedS != null) score += Math.abs(elapsed - target.elapsedS) / 60;
      found.push({ startDist: pts[i].dist, endDist: pts[j].dist, elapsed, net, len, score, i, j });
    }
  }
  found.sort((a, b) => a.score - b.score);
  const out = [];
  for (const f of found) {
    if (out.every((o) => Math.abs(o.startDist - f.startDist) > 200)) out.push(f);
    if (out.length === 3) break;
  }
  // Average power by sample (approximate with smart recording; for display only).
  for (const f of out) {
    let e = 0;
    let tt = 0;
    for (const s of raw) {
      if (s.dist < f.startDist || s.dist > f.endDist || s.power == null) continue;
      tt++;
      e += s.power;
    }
    f.avgW = tt ? e / tt : null;
  }
  return out;
}
