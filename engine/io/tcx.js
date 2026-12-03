// Read a Garmin TCX file into plain samples. No XML library: TCX is regular enough for patterns.

/**
 * @typedef {Object} Sample
 * @property {number} t      seconds since the first sample
 * @property {number|null} dist  metres along the ride (device distance)
 * @property {number|null} alt   metres
 * @property {number|null} lat
 * @property {number|null} lon
 * @property {number|null} hr
 * @property {number|null} cad
 * @property {number|null} speed  m/s
 * @property {number|null} power  W
 * @property {number|null} temp   °C
 */

const num = (s, re) => {
  const m = re.exec(s);
  return m ? Number(m[1]) : null;
};

/**
 * @param {string} text
 * @returns {{format:string, start:string|null, samples:Sample[], laps:number[]}}
 */
export function parseTcx(text) {
  const samples = [];
  let t0 = null;
  const tpRe = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/g;
  let m;
  while ((m = tpRe.exec(text))) {
    const s = m[1];
    const time = /<Time>([^<]+)<\/Time>/.exec(s);
    if (!time) continue;
    const ms = Date.parse(time[1]);
    if (t0 === null) t0 = ms;
    samples.push({
      t: (ms - t0) / 1000,
      dist: num(s, /<DistanceMeters>([-\d.]+)<\/DistanceMeters>/),
      alt: num(s, /<AltitudeMeters>([-\d.]+)<\/AltitudeMeters>/),
      lat: num(s, /<LatitudeDegrees>([-\d.]+)<\/LatitudeDegrees>/),
      lon: num(s, /<LongitudeDegrees>([-\d.]+)<\/LongitudeDegrees>/),
      hr: num(s, /<HeartRateBpm>\s*<Value>(\d+)<\/Value>/),
      cad: num(s, /<Cadence>(\d+)<\/Cadence>/),
      speed: num(s, /<(?:\w+:)?Speed>([-\d.]+)<\/(?:\w+:)?Speed>/),
      power: num(s, /<(?:\w+:)?Watts>(\d+)<\/(?:\w+:)?Watts>/),
      temp: null,
    });
  }
  const laps = [];
  const lapRe = /<Lap StartTime="([^"]+)"/g;
  while ((m = lapRe.exec(text))) if (t0 !== null) laps.push((Date.parse(m[1]) - t0) / 1000);
  return { format: 'tcx', start: t0 === null ? null : new Date(t0).toISOString(), samples, laps };
}
