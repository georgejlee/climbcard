// Read GPX tracks and routes into the same samples as tcx.js. Distance comes from positions.
import { fillDistance } from './geo.js';

const attr = (s, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']([-\\d.eE+]+)["']`).exec(s);
  return m ? Number(m[1]) : null;
};
const tag = (s, re) => {
  const m = re.exec(s);
  return m ? Number(m[1]) : null;
};

/** @param {string} text */
export function parseGpx(text) {
  const samples = [];
  let t0 = null;
  // One pass per point: a self-closing <trkpt .../> must not swallow the next point's body.
  const ptRe = /<(trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  let m;
  let i = 0;
  while ((m = ptRe.exec(text))) {
    const head = m[2] ?? '';
    const body = m[3] ?? '';
    const time = /<time>([^<]+)<\/time>/.exec(body);
    let t = i;
    if (time) {
      const ms = Date.parse(time[1]);
      if (t0 === null) t0 = ms;
      t = (ms - t0) / 1000;
    }
    samples.push({
      t,
      dist: null,
      alt: tag(body, /<ele>([-\d.]+)<\/ele>/),
      lat: attr(head, 'lat'),
      lon: attr(head, 'lon'),
      hr: tag(body, /<(?:\w+:)?hr>(\d+)<\/(?:\w+:)?hr>/),
      cad: tag(body, /<(?:\w+:)?cad>(\d+)<\/(?:\w+:)?cad>/),
      speed: null,
      power: tag(
        body,
        /<(?:\w+:)?(?:power|watts|PowerInWatts)>(\d+)<\/(?:\w+:)?(?:power|watts|PowerInWatts)>/i,
      ),
      temp: tag(body, /<(?:\w+:)?atemp>([-\d.]+)<\/(?:\w+:)?atemp>/),
    });
    i++;
  }
  fillDistance(samples);
  return {
    format: 'gpx',
    start: t0 === null ? null : new Date(t0).toISOString(),
    samples,
    laps: [],
  };
}
