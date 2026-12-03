// Strava segment geometry through the official API (design section 3.6). Pure functions plus a
// small client that takes `fetch` and a token getter, so it runs under Node and, later, in a
// browser behind the sign-in relay.
//
// Strava's rules for what comes back (its API Policy, as of June 2026):
// - Raw objects are cached for at most 7 days (the command line purges data/api-cache/strava/).
// - They never go to an LLM, including in a prompt or context window. So don't paste this output
//   into a chat, and don't have an AI assistant run the commands that print it.
// - They are shown only to the rider whose token fetched them, and are left out of exports.
// A plan keeps only the segment's id and name, and its geometry from the rider's own file
// whenever there is one.

import { haversine } from '../io/geo.js';

export const DEFAULT_BASE_URL = 'https://www.strava.com/api/v3';
export const CACHE_DAYS = 7;

/**
 * "https://www.strava.com/segments/6860329", "strava.com/segments/6860329?x" or "6860329"
 * → 6860329.
 */
export function parseSegmentRef(input) {
  const m = /(?:segments\/)?(\d{3,})/.exec(String(input ?? '').trim());
  if (!m) throw new Error(`Not a Strava segment link or id: "${input}"`);
  return Number(m[1]);
}

/**
 * @param {{baseUrl?:string, getAccessToken:()=>Promise<string>, fetch?:Function}} o
 */
export function stravaClient({
  baseUrl = DEFAULT_BASE_URL,
  getAccessToken,
  fetch: fetchFn = globalThis.fetch,
}) {
  async function get(path) {
    const token = await getAccessToken();
    const r = await fetchFn(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 401)
      throw new Error('Strava refused the token (401). Run "climbcard strava auth" again.');
    if (r.status === 404) throw new Error('Strava has no such segment, or it is private (404).');
    if (r.status === 429)
      throw new Error('Strava rate limit reached (429). Try again in 15 minutes.');
    if (!r.ok) throw new Error(`Strava answered ${r.status}`);
    return r.json();
  }
  return {
    getSegment: (id) => get(`/segments/${id}`),
    getSegmentStreams: (id) =>
      get(`/segments/${id}/streams?keys=latlng,distance,altitude&key_by_type=true`),
  };
}

/** Streams → the same sample shape the file readers produce (no time, power or heart rate). */
export function streamsToSamples(streams) {
  const ll = streams.latlng?.data ?? [];
  const dist = streams.distance?.data ?? [];
  const alt = streams.altitude?.data ?? [];
  if (!ll.length || ll.length !== dist.length)
    throw new Error('Strava returned no usable line for this segment');
  return ll.map(([lat, lon], i) => ({
    t: null,
    dist: dist[i],
    alt: alt[i] ?? null,
    lat,
    lon,
    power: null,
    hr: null,
    cad: null,
    speed: null,
    temp: null,
  }));
}

/** What the segment's page shows, as a segment target (metres), for the finder and net= scaling. */
export function segmentTarget(segment, samples) {
  const t = { lengthM: segment.distance };
  if (samples?.length) {
    t.startAltM = samples[0].alt;
    t.endAltM = samples[samples.length - 1].alt;
    if (t.startAltM != null && t.endAltM != null) t.netM = t.endAltM - t.startAltM;
  }
  return t;
}

/** A short, plain summary for the rider (not for export). */
export function segmentSummary(segment) {
  return {
    id: segment.id,
    name: segment.name,
    lengthM: segment.distance,
    averageGrade: segment.average_grade,
    maximumGrade: segment.maximum_grade,
    elevationLowM: segment.elevation_low,
    elevationHighM: segment.elevation_high,
    totalGainM: segment.total_elevation_gain ?? null,
    start: segment.start_latlng,
    end: segment.end_latlng,
    city: segment.city ?? null,
  };
}

/**
 * Where a segment runs on the rider's own file, by position (design §3.5):
 * the first point within `tolM` of the segment's start, then the point nearest its end that comes
 * after it. Works on rides and routes; distances come back in the file's own distance.
 * @returns {{startDist:number, endDist:number, startMissM:number, endMissM:number}}
 */
export function windowByPosition(samples, start, end, { tolM = 40, minLengthM = 0 } = {}) {
  const pts = samples.filter((s) => s.dist !== null && s.lat != null && s.lon != null);
  if (pts.length < 2)
    throw new Error('This file has no positions, so the segment cannot be placed on it');
  const dStart = pts.map((p) => haversine(p.lat, p.lon, start[0], start[1]));
  // The first pass of the start: the run of points within tolM of it (standing at a start line
  // makes GPS jitter), and the closest point of that run. Ties go to the last, where the ride left.
  let i0 = -1;
  for (let i = 0; i < pts.length; i++) {
    if (dStart[i] > tolM) continue;
    let j = i;
    i0 = i;
    while (j + 1 < pts.length && dStart[j + 1] <= tolM) {
      j++;
      if (dStart[j] <= dStart[i0]) i0 = j;
    }
    break;
  }
  if (i0 < 0)
    throw new Error(
      `The file never comes within ${tolM} m of the segment's start ` +
        `(closest ${Math.round(Math.min(...dStart))} m)`,
    );
  let i1 = -1;
  let best = Infinity;
  for (let i = i0 + 1; i < pts.length; i++) {
    if (pts[i].dist - pts[i0].dist < minLengthM) continue;
    const d = haversine(pts[i].lat, pts[i].lon, end[0], end[1]);
    if (d < best) {
      best = d;
      i1 = i;
    }
    if (best <= tolM && d > 5 * tolM) break; // past the end and moving away: the first pass wins
  }
  if (i1 < 0 || best > tolM)
    throw new Error(
      `The file never comes within ${tolM} m of the segment's end after its start ` +
        `(closest ${Math.round(best)} m)`,
    );
  return { startDist: pts[i0].dist, endDist: pts[i1].dist, startMissM: dStart[i0], endMissM: best };
}
