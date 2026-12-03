// Read a ride or route file from bytes: FIT, TCX or GPX, optionally gzipped (.fit.gz from a Strava
// archive). No Node APIs, so the browser and the web worker use it; it also runs under Node 20+.
// The command line keeps using load.js, which reads paths.
import { parseTcx } from './tcx.js';
import { parseGpx } from './gpx.js';
import { parseFit } from './fit.js';
import { fillDistance } from './geo.js';

const asBytes = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
export const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
const isFitHeader = (b) =>
  b.length >= 12 && String.fromCharCode(b[8], b[9], b[10], b[11]) === '.FIT';

/** Unzip gzip bytes with the platform's DecompressionStream (browsers, workers, Node 18+). */
export async function gunzip(bytes) {
  if (typeof DecompressionStream === 'undefined')
    throw new Error('This browser cannot unzip .gz files. Unzip the file first.');
  const stream = new Blob([asBytes(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 'fit' | 'tcx' | 'gpx' from the file name, or from the content when the name has no known
 * extension.
 */
export function sniffFormat(bytes, name = '') {
  const n = name.toLowerCase().replace(/\.gz$/, '');
  for (const ext of ['fit', 'tcx', 'gpx']) if (n.endsWith(`.${ext}`)) return ext;
  const b = asBytes(bytes);
  if (isFitHeader(b)) return 'fit';
  const head = new TextDecoder().decode(b.subarray(0, 2048));
  if (/<TrainingCenterDatabase/i.test(head)) return 'tcx';
  if (/<gpx[\s>]/i.test(head)) return 'gpx';
  throw new Error(
    `Can't tell what kind of file "${name || 'this'}" is. ` +
      'Use a FIT, TCX or GPX file (gzipped is fine).',
  );
}

/** Parse plain (not gzipped) bytes. Same result as load.js: samples with distance filled in. */
export function parseRideBytes(bytes, name = '') {
  const b = asBytes(bytes);
  const fmt = sniffFormat(b, name);
  let parsed;
  if (fmt === 'fit') parsed = parseFit(b);
  else {
    const text = new TextDecoder().decode(b);
    parsed = fmt === 'tcx' ? parseTcx(text) : parseGpx(text);
  }
  fillDistance(parsed.samples);
  return parsed;
}

/** Parse bytes that may be gzipped (by magic number, whatever the name says). */
export async function loadRideBytes(bytes, name = '') {
  let b = asBytes(bytes);
  let n = name;
  if (isGzip(b)) {
    b = await gunzip(b);
    n = n.replace(/\.gz$/i, '');
  }
  return parseRideBytes(b, n);
}
