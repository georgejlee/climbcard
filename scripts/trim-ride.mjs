#!/usr/bin/env node
// Trim one lap of a ride file into a golden-test fixture: time, distance, altitude, power, heart
// rate and speed, with no positions and times counted from the first kept point.
//
//   node scripts/trim-ride.mjs data/rides/2026-11-21-diablo-ng.fit --lap 3 [--margin 60] \
//     > fixtures/diablo/nov21-climb.json
//
// The fixture keeps `margin` seconds either side of the lap, and the lap's start and end as `laps`,
// so a test can take the course by `lap: 2` (lap 1 the lead-in, lap 3 the run-out) as from the
// original.

import { basename } from 'node:path';
import { loadRideFile } from '../engine/io/load.js';
import { lapList } from '../engine/course/window.js';

const argv = process.argv.slice(2);
const file = argv[0];
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? Number(argv[i + 1]) : d;
};
const n = opt('lap', null);
const margin = opt('margin', 60);
if (!file || !n) {
  console.error('Use: node scripts/trim-ride.mjs <ride file> --lap N [--margin 60]');
  process.exit(1);
}
const ride = loadRideFile(file);
const lap = lapList(ride.samples, ride.laps)[n - 1];
if (!lap) throw new Error(`No lap ${n} in ${file}`);
const t0 = lap.startS - margin;
const t1 = lap.startS + lap.durationS + margin;
const kept = ride.samples.filter((s) => s.t != null && s.t >= t0 && s.t <= t1 && s.dist !== null);
const base = kept[0].t;
const d0 = Math.floor(kept[0].dist);
const r = (x, k) => (x == null ? null : Math.round(x * k) / k);
const out = {
  source:
    `Edge recording ${basename(file)} (${ride.start?.slice(0, 10)}), lap ${n} with ${margin} s ` +
    'either side. No GPS positions; times from the first kept point; ' +
    `distance from ${d0} m into the ride.`,
  fields: ['t', 'dist', 'alt', 'power', 'hr', 'speed'],
  laps: [0, r(lap.startS - base, 10), r(lap.startS + lap.durationS - base, 10)],
  samples: kept.map((s) => [
    r(s.t - base, 10),
    r(s.dist - d0, 10),
    r(s.alt, 10),
    s.power ?? null,
    s.hr ?? null,
    r(s.speed, 1000),
  ]),
};
process.stdout.write(JSON.stringify(out) + '\n');
