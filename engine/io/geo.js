const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Fill sample.dist from positions where the file has none. Mutates and returns samples. */
export function fillDistance(samples) {
  if (samples.length === 0 || samples.every((s) => s.dist !== null)) return samples;
  const withDist = samples.filter((s) => s.dist !== null).length;
  if (withDist > samples.length / 2) {
    // The device recorded distance but dropped it on some points: carry the last value forward.
    let last = 0;
    for (const s of samples) {
      if (s.dist === null) s.dist = last;
      else last = s.dist;
    }
    return samples;
  }
  let d = 0;
  let prev = null;
  for (const s of samples) {
    if (s.lat !== null && s.lon !== null) {
      if (prev) d += haversine(prev.lat, prev.lon, s.lat, s.lon);
      prev = s;
    }
    s.dist = d;
  }
  return samples;
}
