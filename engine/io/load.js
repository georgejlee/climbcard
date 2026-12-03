// Pick a reader by file extension. Gzipped files (.fit.gz from a Strava archive) are unzipped
// first.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseTcx } from './tcx.js';
import { parseGpx } from './gpx.js';
import { parseFit } from './fit.js';
import { fillDistance } from './geo.js';

/**
 * Node-only loader used by the CLI and tests. The browser will pass bytes to the parsers directly.
 */
export function loadRideFile(path) {
  let bytes = readFileSync(path);
  let name = path.toLowerCase();
  if (name.endsWith('.gz')) {
    bytes = gunzipSync(bytes);
    name = name.slice(0, -3);
  }
  let parsed;
  if (name.endsWith('.fit')) parsed = parseFit(bytes);
  else if (name.endsWith('.tcx')) parsed = parseTcx(bytes.toString('utf8'));
  else if (name.endsWith('.gpx')) parsed = parseGpx(bytes.toString('utf8'));
  else throw new Error(`Unsupported file type: ${path}`);
  fillDistance(parsed.samples);
  return parsed;
}
