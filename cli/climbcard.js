#!/usr/bin/env node
// Climbcard command line. `climbcard --help` (or `node cli/climbcard.js --help`) lists the commands.
//
//   node cli/climbcard.js plan  --file ride.tcx --segment "length=4.027mi,start=850ft,end=1934ft" \
//                        --sections examples/mt-charlie-sections.json --rider my-profile.json \
//                        [--auto] [--mode dynamic|steady] [--temp 13] [--cap 29] [--mass-start]
//                        [--json out.json]
//   node cli/climbcard.js check --file ride.tcx --segment "..." --rider ... [--temp 24] [--cap 28]
//   node cli/climbcard.js laps  --file ride.fit
//        List the laps, to pick one with --lap.
//   Segment keys: length=, start=, end=, net= (net climb, Strava's "Elev Difference"), time=.
//   --lap N      take the course from lap N (Garmin numbering) instead of searching by
//                elevation; time= ends it early, net= scales the elevation, length= lines up
//                typed section miles.
//   --reverse    build the climb from a ride that went down it (plan and find only).
//   --whole      the file is just the climb (a route of the segment): use all of it.
//   --elev file|dem|both
//                elevation from the file (default), from USGS 3DEP, or the file's with a DEM
//                cross-check. A file with no altitude uses the DEM. --dem-provider opentopodata
//                is the fallback. Lookups send only the course's coordinates and are cached
//                (cli/paths.js: data/cache/ in a checkout, ~/.cache/climbcard when installed).
//   node cli/climbcard.js course --file route.gpx --whole [--elev both] [--segment ...]
//        The course alone: length, climbing, start point, elevation checks.
//   node cli/climbcard.js find  --file ride.tcx --segment "..."
//        Show the best matching windows for a segment.
//   node cli/climbcard.js strava setup --client-id N --client-secret S
//        Once, from your Strava API app.
//   node cli/climbcard.js strava auth
//        Once, signs in through a browser.
//   node cli/climbcard.js strava segment <link or id>
//        Fetch and summarize; 7-day cache.
//   --strava <link or id>
//                with --file: place the segment on your own file by its start and end points
//                (your geometry and elevation, Strava's checked against it). Without --file: build
//                the course from Strava's line and altitude (expires after 7 days).
//                Run Strava commands yourself: Strava API data must not reach an LLM.
//   --start lat,lon --end lat,lon
//                place the climb on your file by its end points, typed from a map.
//   node cli/climbcard.js ceiling --file ride.fit (--lap N | --segment ... | --start/--end | --whole) \
//                          [--wp 19000 | --rider profile.json] [--temp 12] [--name Diablo]
//        The day's ceiling from a hard effort: the CP at which the reserve just empties, for W′
//        and W′ ± 4 kJ, and whether the effort looks emptied. Prints a line for the profile's
//        cp.fits. Efforts of 30 minutes or more also print a long-effort point (duration, NP)
//        for powerCurve.
//   node cli/climbcard.js curve --file a.fit [b.fit ...] [--json bests.json]
//        Best average power by duration across ride files, for the profile's powerCurve (kick
//        cap).

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadRideFile } from '../engine/io/load.js';
import { scaleCourse, rebin, binAverage } from '../engine/course/build.js';
import { lapList } from '../engine/course/window.js';
import { courseFromFile, autoName, startFor, parseSegmentSpec } from '../engine/plan/request.js';
import { segmentTarget, segmentSummary } from '../engine/strava/segment.js';
import { stravaSetup, stravaAuth, loadSegment, expiresIn } from './strava.js';
import { describeComparison } from '../engine/course/elevation.js';
import { fileCache } from './cache.js';
import { DEM_CACHE_FILE } from './paths.js';
import { typedSections, sectionsInMiles } from '../engine/course/sections.js';
import { actualOnCourse } from '../engine/course/actual.js';
import { makePlan } from '../engine/plan/plan.js';
import { simulate } from '../engine/model/physics.js';
import { normalizedPower, mean } from '../engine/model/np.js';
import { physicsOf, val, dayCeilings } from '../engine/rider.js';
import { fitClimbingScale } from '../engine/model/calibrate.js';
import { ceilingFit, meanMax, CURVE_DURATIONS } from '../engine/model/curve.js';
import { resample1Hz } from '../engine/course/actual.js';
import { basename } from 'node:path';
import { autoSection, boundaryMatch } from '../engine/plan/autosection.js';
import { fmtTime, MI, FT, w5 } from '../engine/format.js';
import { displayUnits } from '../engine/units.js';

// Display units for everything printed: the profile's, or --units metric|imperial.
let U = displayUnits('imperial');
/** Metres -> display distance text; metres -> display height number. */
const dm = (m, k = 2) => U.dist(m / MI, k);
const em = (m) => Math.round(U.e(m / FT)).toFixed(0);

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      out[k] = v;
    } else out._.push(a);
  }
  return out;
}

async function loadCourse(a, { needPower = false } = {}) {
  let seg = null;
  if (a.strava) {
    seg = await loadSegment(a.strava);
    const { id, name, distance } = seg.segment;
    const cached = seg.fromCache ? ', from the cache' : '';
    console.log(
      `Strava segment ${id}, "${name}": ${dm(distance)} ${U.dUnit}${cached}. ` +
        `Strava data expires in ${expiresIn(seg.fetchedAt)}.`,
    );
  }
  if (!a.file && !seg) throw new Error('Needs --file <ride or route>, or --strava <segment>');
  const ride = a.file
    ? loadRideFile(a.file)
    : { format: 'strava', fileType: 'course', samples: seg.samples, laps: [] };
  // With Strava: the page's numbers become the segment target; anything typed in --segment wins.
  let segment = a.segment === true ? null : a.segment;
  let position = null;
  if (a.start || a.end) position = { start: latLon(a.start, 'start'), end: latLon(a.end, 'end') };
  if (seg) {
    const typed = segment ? parseSegmentSpec(segment, { lap: true }) : {};
    segment = { ...segmentTarget(seg.segment, seg.samples), ...typed };
    if (a.file)
      position = {
        start: [seg.samples[0].lat, seg.samples[0].lon],
        end: [seg.samples.at(-1).lat, seg.samples.at(-1).lon],
      };
    else delete segment.netM; // the course is Strava's own altitude: nothing to scale
  }
  if (needPower && !ride.samples.some((x) => x.power != null && x.power > 0))
    throw new Error('This file has no power, so there is nothing to compare');
  const elev = a.elev === true ? 'both' : (a.elev ?? 'file');
  if (!['file', 'dem', 'both'].includes(elev)) throw new Error('--elev is file, dem or both');
  const cache = fileCache(DEM_CACHE_FILE);
  let r;
  try {
    r = await courseFromFile(ride.samples, segment, {
      name: a.name ?? seg?.segment.name ?? 'course',
      lap: a.lap,
      laps: ride.laps,
      reverse: !!a.reverse,
      whole: !!a.whole || (seg && !a.file),
      position,
      elev,
      dem: {
        provider: a['dem-provider'] ?? 'usgs3dep',
        cache,
        onProgress: (d, n) => process.stderr.write(`\rElevation lookups ${d}/${n}`),
      },
    });
  } finally {
    cache.save();
  }
  if (r.dem && r.dem.fetched) process.stderr.write('\n');
  printPlacement(r, { a, seg, position });
  printElevation(r);
  // Distances are the head unit's own in a recorded ride; a route or GPX gets them from positions.
  const fromDevice = ride.format !== 'gpx' && ride.fileType !== 'course';
  return { ride, ...r, fromDevice };
}

/** --start / --end "lat,lon" -> [lat, lon]. */
function latLon(v, k) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(v ?? ''));
  if (!m) throw new Error(`--${k} needs "lat,lon", for example --${k} 37.4381,-121.8728`);
  return [Number(m[1]), Number(m[2])];
}

/** How the course was placed: a lap, the end points, Strava's line, the whole file, reversed. */
function printPlacement(r, { a, seg, position }) {
  const length = `${dm(r.device.length)} ${U.dUnit}`;
  const reversed = r.reversed ? ', reversed' : '';
  if (r.lap) {
    const cut = r.target.elapsedS != null ? ` (cut at time=${fmtTime(r.target.elapsedS)})` : '';
    console.log(
      `Course from lap ${r.lap.n}: ride ${U.at(r.lap.startDist / MI)}, ${length}${cut}${reversed}.`,
    );
  } else if (position) {
    const { startMissM, endMissM, startDist, endDist } = r.pick;
    console.log(
      'Placed on your file by its start and end points ' +
        `(missed by ${Math.round(startMissM)} m and ${Math.round(endMissM)} m): ` +
        `ride ${U.dUnit} ${dm(startDist)}–${dm(endDist)}, ${length} on your device.`,
    );
  } else if (seg && !a.file)
    console.log(
      "Course built from Strava's line and altitude. Plan from your own file once you have " +
        'ridden it.',
    );
  else if (a.whole) console.log(`Course from the whole file${reversed}: ${length}.`);
  else if (r.reversed)
    console.log('Course from the ride reversed: the climb is built from a descent of it.');
}

/** The elevation's source, the cross-check against a DEM, and scaling to the typed net climb. */
function printElevation(r) {
  if (r.dem) {
    const { label, resM, missing } = r.dem;
    const how = r.elevSource === 'dem' ? 'planned on' : 'checked against';
    const res = resM ? `, about ${resM < 2 ? resM.toFixed(0) : Math.round(resM)} m resolution` : '';
    const gaps = missing ? `; ${missing} points had no value` : '';
    console.log(`Elevation: ${how} ${label}${res}${gaps}.`);
  }
  if (r.comparison) {
    const fileName = r.elevSource === 'dem' ? 'file' : 'your file';
    for (const line of describeComparison(r.comparison, fileName, 'DEM')) console.log(`  ${line}`);
  }
  if (r.elevScale !== 1)
    console.log(
      `Elevation scaled ×${r.elevScale.toFixed(3)} to match the net climb of ` +
        `${em(r.target.netM)} ${U.eUnit}.`,
    );
}

async function cmdStrava(a) {
  const sub = a._[1];
  if (sub === 'setup') return stravaSetup(a);
  if (sub === 'auth') return stravaAuth(a);
  if (sub === 'segment') {
    const seg = await loadSegment(a._[2] ?? a.strava);
    const m = segmentSummary(seg.segment);
    console.log(`${m.name} (segment ${m.id}${m.city ? `, ${m.city}` : ''})`);
    const gain = m.totalGainM != null ? `, ${em(m.totalGainM)} ${U.eUnit} of climbing` : '';
    console.log(
      `${dm(m.lengthM)} ${U.dUnit} at ${m.averageGrade}% (max ${m.maximumGrade}%), ` +
        `${em(m.elevationLowM)}–${em(m.elevationHighM)} ${U.eUnit}${gain}.`,
    );
    console.log(`Start ${m.start?.join(', ')}  End ${m.end?.join(', ')}`);
    const from = seg.fromCache ? 'From the cache' : 'Fetched now';
    console.log(`${from}; Strava data expires in ${expiresIn(seg.fetchedAt)}.`);
    return;
  }
  throw new Error('Use: climbcard strava setup | auth | segment <link or id>');
}

async function cmdCourse(a) {
  const r = await loadCourse(a);
  const { device } = r;
  const st = startFor(r);
  const [z0, z1] = [device.z[0], device.z.at(-1)];
  console.log(
    `\n${dm(device.length)} ${U.dUnit}, ${em(device.gain)} ${U.eUnit} of climbing, ` +
      `net ${em(z1 - z0)} ${U.eUnit} (${em(z0)} → ${em(z1)} ${U.eUnit}).`,
  );
  if (st.lat != null) {
    const source = st.elevSource ? `, ${st.elevSource}` : '';
    console.log(
      `Starts at ${st.lat.toFixed(5)}, ${st.lon.toFixed(5)} (${U.elev(st.elevFt)}${source}). ` +
        'Press lap there.',
    );
  }
  if (device.flags.length) console.log(flagsLine(device.flags));
}

/** "Elevation flags: spike at mile 1.20; ..." */
const flagsLine = (flags) =>
  `Elevation flags: ${flags.map((f) => `${f.type} at ${U.at(f.atM / MI)}`).join('; ')}`;

function cmdLaps(a) {
  const ride = loadRideFile(a.file);
  const laps = lapList(ride.samples, ride.laps);
  if (!laps.length) return console.log('No laps in this file.');
  // The lap number left-aligned in 5 columns, then right-aligned columns of these widths.
  const widths = [9, 9, 9, 8, 8, 7];
  const line = (n, cells) => pad(n, 5) + cells.map((c, i) => pad(c, widths[i], true)).join('');
  const distance = U.metric ? 'Km' : 'Miles';
  console.log(
    line('Lap', ['Starts', 'Time', `Ride ${U.dUnit}`, distance, `Net ${U.eUnit}`, 'Avg W']),
  );
  for (const l of laps) {
    const net = l.netM == null ? '—' : em(l.netM);
    const w = l.avgW == null ? '—' : l.avgW.toFixed(0);
    const cells = [fmtTime(l.startS), fmtTime(l.durationS), dm(l.startDist), dm(l.distM), net, w];
    console.log(line(l.n, cells));
  }
}

const pad = (s, n, right = false) => (right ? String(s).padStart(n) : String(s).padEnd(n));

/** Wrap text at `width` columns on spaces. */
function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

/**
 * Print a table with each column as wide as its longest entry plus two spaces. The last `rightCols`
 * columns are right-aligned (numbers and times); the rest are left-aligned.
 */
function printTable(head, rows, rightCols = 0) {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const firstRight = head.length - rightCols;
  const line = (cells) =>
    cells
      .map((c, i) =>
        i < firstRight ? pad(c, widths[i] + 2) : pad(c, widths[i] + (i > firstRight ? 2 : 0), true),
      )
      .join('')
      .trimEnd();
  console.log(line(head));
  for (const r of rows) console.log(line(r));
}

async function cmdFind(a) {
  if (a.lap || a.whole)
    throw new Error(
      'find searches by elevation; with --lap or --whole there is nothing to search. ' +
        'Use course, plan or laps.',
    );
  const { found, device, reversed } = await loadCourse(a);
  console.log(
    `Best matches (${reversed ? `${U.dUnit} from the end of the ride` : `ride ${U.dUnit}`}):`,
  );
  for (const f of found) {
    const watts = f.avgW == null ? '' : `  ~${f.avgW.toFixed(0)} W`;
    console.log(
      `  ${dm(f.startDist)}–${dm(f.endDist)} ${U.dUnit}  length ${dm(f.len, 3)} ${U.dUnit}  ` +
        `net ${em(f.net)} ${U.eUnit}  ${fmtTime(f.elapsed)}${watts}  score ${f.score.toFixed(2)}`,
    );
  }
  console.log(
    `Course from the best match: ${dm(device.length, 3)} ${U.dUnit}, ` +
      `${em(device.gain)} ${U.eUnit} of climbing, ${device.flags.length} elevation flags.`,
  );
}

/** 1 Hz power and heart rate over a stretch of ride distance (the window a course was built on). */
function effortSeconds(samples, startDist, endDist) {
  const pts = samples.filter((s) => s.dist !== null && s.t != null);
  // From the moment the rider leaves the start (not while standing there before a mass start) to
  // the moment they reach the end.
  let i0 = 0;
  while (i0 < pts.length - 1 && pts[i0 + 1].dist <= startDist) i0++;
  let i1 = i0;
  while (i1 < pts.length - 1 && pts[i1].dist < endDist) i1++;
  const t0 = pts[i0].t;
  const t1 = pts[i1].t;
  const sec = resample1Hz(
    samples.filter((s) => s.t != null),
    Math.round(t0),
    Math.round(t1),
  );
  return { p: sec.map((x) => x.power ?? 0), hr: sec.map((x) => x.hr ?? null), t0, t1 };
}

async function cmdCeiling(a) {
  if (a.reverse) throw new Error('ceiling fits the power you rode; a reversed course has none');
  const r = await loadCourse(a, { needPower: true });
  const rider = a.rider ? readRider(a) : null;
  const Wp = Number(a.wp ?? (rider ? val(rider.WpJ) : 19000));
  const { p, hr } = effortSeconds(r.ride.samples, r.span.startDist, r.span.endDist);
  const fit = ceilingFit(p, hr, Wp);
  if (!fit)
    throw new Error(
      'The reserve never runs out at any ceiling from 50 to 600 W here: not a hard effort',
    );
  const kJ = (w) => (w / 1000).toFixed(0);
  console.log(
    `\nEffort: ${fmtTime(fit.durS)}, AP ${fit.ap.toFixed(0)}, NP ${normalizedPower(p).toFixed(0)}.`,
  );
  // The CP at the other reserve sizes tried (W′ ± 4 kJ).
  const others = fit.alt.map((x) => `${x.cp == null ? '—' : x.cp.toFixed(1)} at ${kJ(x.wpJ)} kJ`);
  console.log(`Ceiling: CP ${fit.cp.toFixed(1)} W at W′ ${kJ(Wp)} kJ (${others.join(', ')}).`);
  console.log(
    `Lowest reserve ${fmtTime(fit.lowAtS)} in (${Math.round(fit.lowAtFrac * 100)}% of the way); ` +
      `${fit.endKJ.toFixed(1)} kJ at the end of the stretch.`,
  );
  console.log(`${fit.emptied ? 'Emptied' : 'Not emptied'}: ${fit.why}.`);
  if (fit.durS > 3600)
    console.log(
      'Over an hour, CP and the reserve no longer describe the limit: use this effort as a ' +
        'long-effort point on the power curve (climbcard curve), not as a ceiling fit.',
    );
  const date = r.ride.start?.slice(0, 10) ?? null;
  const ride = a.name ?? basename(a.file ?? 'ride');
  const entry = {
    date,
    ride,
    cp: Math.round(fit.cp * 10) / 10,
    wpJ: Wp,
    durS: fit.durS,
    emptied: fit.emptied,
    tempC: a.temp != null ? Number(a.temp) : null,
  };
  if (fit.durS <= 3600) console.log(`\nFor the profile's cp.fits:\n${JSON.stringify(entry)}`);
  // A whole effort's NP, not a sliding window inside a longer ride: an 80-minute window around a
  // hard hour plus easy riding has a higher NP than anything the rider could hold for 80 minutes.
  if (fit.durS >= 1800) {
    const point = { s: fit.durS, np: Math.round(normalizedPower(p)), ride, date };
    console.log(
      `\nFor the profile's powerCurve.points (long-effort ceiling):\n${JSON.stringify(point)}`,
    );
  }
}

function cmdCurve(a) {
  const files = [a.file, ...a._.slice(1)].filter((f) => typeof f === 'string');
  if (!files.length) throw new Error('Needs --file <ride> [more rides ...]');
  const best = CURVE_DURATIONS.map((s) => ({ s, W: null, wFrom: null }));
  for (const f of files) {
    const ride = loadRideFile(f);
    const pts = ride.samples.filter((x) => x.t != null);
    if (!pts.some((x) => x.power != null)) continue;
    const p = resample1Hz(pts, pts[0].t, pts.at(-1).t).map((x) => x.power ?? 0);
    const label = `${basename(f)}${ride.start ? ` (${ride.start.slice(0, 10)})` : ''}`;
    meanMax(p).forEach((m, i) => {
      if (m.W != null && (best[i].W == null || m.W > best[i].W))
        Object.assign(best[i], { W: m.W, wFrom: label });
    });
  }
  const dur = (s) => (s < 120 ? `${s} s` : `${Math.round(s / 60)} min`);
  console.log(`${pad('Duration', 10)}${pad('Best W', 8, true)}  from`);
  for (const b of best) {
    if (b.W == null) continue;
    console.log(`${pad(dur(b.s), 10)}${pad(b.W.toFixed(0), 8, true)}  ${b.wFrom}`);
  }
  console.log(
    'Long-effort points (NP of a whole effort) come from climbcard ceiling, not from windows inside ' +
      'a ride.',
  );
  if (a.json) {
    const points = best.filter((b) => b.W != null).map((b) => ({ s: b.s, W: Math.round(b.W) }));
    writeFileSync(
      a.json,
      JSON.stringify({ files: files.map((f) => basename(f)), points }, null, 2),
    );
    console.log(`Wrote ${points.length} points to ${a.json}.`);
  }
}

const EXAMPLE_RIDER = fileURLToPath(new URL('../examples/rider.json', import.meta.url));
const readRider = (a) => {
  if (!a.rider) {
    // Without --rider, plan for the bundled example rider so a first run works; say so.
    console.error(
      `No --rider given: using the example rider (${EXAMPLE_RIDER}). Copy it, put in your own ` +
        'numbers, and pass --rider your-profile.json.',
    );
    return JSON.parse(readFileSync(EXAMPLE_RIDER, 'utf8'));
  }
  return JSON.parse(readFileSync(a.rider, 'utf8'));
};

async function cmdCheck(a) {
  if (a.reverse)
    throw new Error('check compares the model with the power you rode; a reversed course has none');
  const { ride, device } = await loadCourse(a, { needPower: true });
  const rider = readRider(a);
  const phys = physicsOf(rider);
  const tempC = Number(a.temp ?? 20);
  const cap = Number(a.cap ?? val(rider.descentCapKmh?.twisty) ?? 29);
  const act = actualOnCourse(ride.samples, device);
  const p1 = act.sec.map((x) => x.power);
  const powers = `AP ${mean(p1).toFixed(0)}  NP ${normalizedPower(p1).toFixed(0)}`;
  console.log(
    `Ridden: ${fmtTime(act.total)}  ${powers}  over ${dm(device.length, 3)} ${U.dUnit} ` +
      '(device distance)',
  );
  const runs = [
    ['steady, 0.05 mi bins, 40 km/h cap (hand model)', null],
    ['dynamic, 40 km/h cap', { mode: 'dynamic', cap: 40 }],
    [`dynamic, ${cap} km/h cap`, { mode: 'dynamic', cap }],
  ];
  for (const [label, o] of runs) {
    let total;
    if (!o) {
      total = steadyBinned(device, act, phys, tempC);
    } else {
      total = simulate(device, act.power, phys, { mode: o.mode, tempC, cap: o.cap / 3.6 }).total;
    }
    const d = total - act.total;
    const pct = ((d / act.total) * 100).toFixed(1);
    console.log(
      `  ${pad(label, 48)} ${fmtTime(total)}  ${d >= 0 ? '+' : ''}${d.toFixed(0)} s (${pct}%)`,
    );
  }
  const fit = fitClimbingScale(device, act.power, act.total, phys, {
    mode: 'dynamic',
    tempC,
    cap: cap / 3.6,
  });
  console.log(
    `Climbing scale that matches this ride (dynamic model): ${fit.kappa.toFixed(3)}. ` +
      '1.000 means mass, power meter and elevation agree.',
  );
  console.log(
    'A value below 1 means you climbed faster than the model says your power allows. ' +
      'One ride is not a calibration: fit it across several climbs.',
  );
}

function steadyBinned(course, act, phys, tempC) {
  const dt = act.time.slice(1).map((t, i) => t - act.time[i]);
  const { course: cb, pieces } = rebin(course, 0.05 * MI);
  return simulate(cb, binAverage(act.power, dt, pieces), phys, {
    mode: 'steady',
    tempC,
    cap: 40 / 3.6,
  }).total;
}

async function cmdPlan(a) {
  const r = await loadCourse(a);
  const { device, target, fromDevice } = r;
  const rider = readRider(a);
  if (!a.sections && !a.auto)
    throw new Error('Needs --sections <file.json>, or --auto for automatic sections');
  const secFile = sectionsInMiles(a.sections ? JSON.parse(readFileSync(a.sections, 'utf8')) : {});
  // Section miles typed from a Strava-based card are on Strava's distance; stretch the course to
  // match.
  const refLen = secFile.lengthMi ? secFile.lengthMi * MI : (target.lengthM ?? device.length);
  const course = scaleCourse(device, refLen);
  course.name =
    a.name ??
    secFile.name ??
    (a.file ? basename(a.file).replace(/\.(fit|tcx|gpx)(\.gz)?$/i, '') : 'course');
  const mode = a.mode ?? 'dynamic';
  let sections;
  if (a.auto) {
    const ceil = dayCeilings(rider, Number(a.temp ?? 15));
    const auto = autoSection(
      course,
      physicsOf(rider),
      { CP: ceil.normal, Wp: val(rider.WpJ) },
      { mode: 'steady', tempC: Number(a.temp ?? 15), capKmh: 40, kick: true },
    );
    sections = auto.sections.map((s, k) => ({ ...s, name: autoName(s, k, auto.sections) }));
    const list = (xs) => xs.map((x) => U.dist(x)).join(' ');
    console.log(`Automatic sections (draft, ${U.dUnit}): ${list(auto.boundariesMi)}`);
    if (secFile.sections) {
      const ref = [
        ...secFile.sections.map((s) => s.fromMi),
        secFile.lengthMi ?? secFile.sections.at(-1).toMi,
      ];
      const m = boundaryMatch(auto.boundariesMi, ref);
      console.log(
        `Typed sections:              ${list(ref)}  ` +
          `(${m.hits} of ${m.of} matched within ${U.len(0.1, 1)})`,
      );
    }
  } else sections = typedSections(course, secFile.sections);
  const plan = makePlan(course, sections, rider, {
    mode,
    tempC: Number(a.temp ?? 15),
    capKmh: a.cap ? Number(a.cap) : mode === 'steady' ? 40 : undefined,
    massStart: !!a['mass-start'],
    units: a.units,
  });
  if (a.json) writeFileSync(a.json, JSON.stringify(plan, null, 2));
  printPlan(plan, device, { fromDevice, start: startFor(r) });
}

function printPlan(p, device, { fromDevice = true, start = null } = {}) {
  printPlanHead(p);
  printPacing(p, device, { fromDevice, start });
  printDays(p);
  printChecks(p);
  printAlternatives(p);
  printFinish(p);
  if (p.course.flags.length) console.log(flagsLine(p.course.flags));
}

/** The course, the strategy, the conditions and the predicted time. */
function printPlanHead(p) {
  const { course, env } = p;
  const n = p.days.normal;
  console.log(
    `\n${course.name}: ${U.len(course.lengthMi)}, ${U.elev(course.gainFt)} of climbing ` +
      `(${course.source} elevation)`,
  );
  // Lead with the strategy in a few sentences, as the race cards do.
  if (p.strategy?.length) console.log(`\n${wrap(p.strategy.join(' '), 100)}\n`);
  console.log(
    `Plan: ${p.chosen}. Model ${env.mode}, ${env.tempC} °C, descent cap ${env.capKmh} km/h, ` +
      `reserve ${(env.Wp / 1000).toFixed(0)} kJ.`,
  );
  if (p.warning) console.log(`Warning: ${p.warning}`);
  console.log(
    `Predicted ~${fmtTime(n.time)} at AP ${n.ap.toFixed(0)} / NP ${n.np.toFixed(0)} ` +
      `(ceiling ${n.CP} W).\n`,
  );
}

/** The pacing table, then how far the head unit's lap distance is off, and where to press lap. */
function printPacing(p, device, { fromDevice, start }) {
  // Section miles are on the reference length (Strava's, when typed from a Strava profile). When
  // the course came from the rider's own recording, also show what lap distance on the head unit
  // will read.
  const scale = device.length / (p.course.lengthMi * MI);
  const edge = fromDevice && Math.abs(scale - 1) > 0.005;
  const head = [
    `Seg ${U.dUnit}`,
    ...(edge ? [`Edge ${U.dUnit}`] : []),
    'Section',
    'Grade (max)',
    'Target W',
    'Lap',
    'Left kJ',
  ];
  const rows = p.sections.map((s) => [
    `${U.dist(s.fromMi)}–${U.dist(s.toMi)}`,
    ...(edge ? [`${U.dist(s.fromMi * scale)}–${U.dist(s.toMi * scale)}`] : []),
    s.name,
    `${(s.meanGrade * 100).toFixed(1)}% (${(s.steepGrade * 100).toFixed(0)}%)`,
    s.cls === 'finish' ? `${w5(s.target.normal) - 5}+` : `${s.range[0]}–${s.range[1]}`,
    fmtTime(s.lap),
    s.reserveEndKJ.toFixed(0),
  ]);
  printTable(head, rows, 2);
  if (edge)
    console.log(
      `Edge ${U.dUnit}: your recording measured this ${((scale - 1) * 100).toFixed(1)}% ` +
        `${scale > 1 ? 'longer' : 'shorter'} than the reference length. GPS distance varies a ` +
        'percent or two from ride to ride on the same road, so treat lap distance as ±2%.',
    );
  if (start?.lat != null) {
    const source = start.elevSource ? `, ${start.elevSource}` : '';
    console.log(
      `Press lap at the start: ${start.lat.toFixed(5)}, ${start.lon.toFixed(5)} ` +
        `(${U.elev(start.elevFt)}${source}).`,
    );
  }
}

/** "Read the day": where the range came from, then the low, normal and good days. */
function printDays(p) {
  console.log('\nRead the day:');
  for (const line of rangeLines(p)) console.log(`  ${line}`);
  for (const k of ['low', 'normal', 'good']) {
    const d = p.days[k];
    if (!d) continue;
    const cap = d.npCeiling ? `  (long-effort NP cap ${d.npCeiling.toFixed(0)})` : '';
    console.log(
      `  ${pad(k, 7)} ceiling ${d.CP} W  ~${fmtTime(d.time)}  AP ${d.ap.toFixed(0)}  ` +
        `NP ${d.np.toFixed(0)}${cap}`,
    );
  }
}

/** Each check: where and when, what lap NP should read, and the targets for a low or good day. */
function printChecks(p) {
  console.log('\nChecks:');
  if (!p.checks.length)
    console.log(
      '  None: no section boundary falls where a check belongs. Split the longest section to ' +
        'add one.',
    );
  const show = (xs) =>
    xs
      ? xs.map((x) => `${x.section} ${w5(x.P)}`).join(', ')
      : 'no plan reaches the line from here: ease off now';
  for (const c of p.checks) {
    console.log(
      `  ${c.kind} at ${U.at(c.atMi)} (${c.section}), about ${fmtTime(c.lapTime)} in, ` +
        `${fmtTime(c.remainingS)} to go: lap NP about ${w5(c.lapNP)}`,
    );
    if (c.hr) {
      console.log(`    HR ${c.hr.low} or more -> low day: ${show(c.ifLow)}`);
      console.log(`    HR ${c.hr.good} or less, legs good -> good day: ${show(c.ifGood)}`);
      console.log(`    In between: stay on the targets.`);
    } else {
      console.log(`    low day  -> ${show(c.ifLow)}`);
      console.log(`    good day -> ${show(c.ifGood)}`);
    }
    console.log(
      `    No heart rate: if holding lap NP ${w5(c.lapNP)} took everything, low day; ` +
        'if it felt controlled, stay.',
    );
  }
}

/** The plan families' times on a normal day, and whether each passes the low-day check. */
function printAlternatives(p) {
  console.log('\nAlternatives (normal day):');
  for (const f of p.families) {
    const passes = f.passesFloor ? 'yes' : 'no';
    console.log(`  ${pad(f.name, 10)} ${fmtTime(f.time)}  passes low-day floor: ${passes}`);
  }
}

/** The finish kick, and what holds it back when it is capped. */
function printFinish(p) {
  const fin = p.finish;
  if (!fin) return;
  console.log(
    `\nFinish: from ${U.at(fin.fromMi)}, ${w5(fin.P) - 5}+ W for about ${Math.round(fin.durS)} ` +
      `s, starting with ${fin.reserveKJ.toFixed(1)} kJ.`,
  );
  if (fin.cap != null && fin.P >= fin.cap - 1) {
    const even = p.env.long.even;
    const why = even
      ? ' (long-effort ceiling + the kick margin)'
      : ' (95% of your best for that duration)';
    const end = even
      ? ': on a climb this long the long-effort ceiling limits you, not the reserve.'
      : '.';
    console.log(
      `  Held to the kick cap of ${Math.round(fin.cap)} W${why}; ` +
        `${fin.leftKJ.toFixed(0)} kJ stays unspent${end}`,
    );
  }
}

/** Where the day's range and the long-effort ceiling came from, in a line or two each. */
function rangeLines(p) {
  const c = p.env.ceilings;
  const out = [];
  if (c.from === 'fits') {
    const xs = c.fits.map((f) => f.cp);
    const spread = `${Math.round(Math.min(...xs))}–${Math.round(Math.max(...xs))} W`;
    out.push(
      `Range from your last ${xs.length} ceiling fits (${spread}): ` +
        `median ${c.centre} ± ${c.halfWidth} W.`,
    );
  } else
    out.push(
      "Range: good = the profile's good-day ceiling (cp.good), normal 5 W under, low 10 W under. " +
        'Three ceiling fits from climbcard ceiling make it a range from your own rides.',
    );
  if (p.env.heatCut > 0)
    out.push(`Heat: ${(p.env.heatCut * 100).toFixed(1)}% off for ${p.env.tempC} °C.`);
  const L = p.env.long;
  if (L.normalNP != null) {
    const from =
      L.from === 'curve'
        ? 'from your best NP for this long'
        : 'from the k rule (no long efforts in the profile)';
    const fade = L.fadePct ? `, less ${(L.fadePct * 100).toFixed(0)}% for fade` : '';
    const even = L.even ? ' Paced evenly: one target on every climb.' : '';
    out.push(
      `Long effort (~${fmtTime(p.days.normal.time)}): NP before the finish held to ` +
        `${Math.round(L.normalNP)} on a normal day, ${from}${fade}.${even}`,
    );
  }
  return out;
}

// The --help text, as it prints. A backslash at the end of a line joins it to the next (the first
// one keeps the opening line whole); a doubled backslash prints one.
const USAGE = `\
Climbcard: a section-by-section pacing plan for a climb, from a ride or route file.

Usage: climbcard <command> [options]        (from a checkout: node cli/climbcard.js <command> ...)

Commands
  plan      The plan: strategy, pacing table, low/normal/good days, checks, finish.
  check     The model's time at the ride's own power, against the time you rode.
  laps      The file's laps (Garmin numbering), to pick one with --lap.
  find      The stretches of a ride that best match a segment's length and elevations.
  course    The course alone: length, climbing, start point, elevation check.
  ceiling   The day's ceiling (CP) from a hard effort, as a line for your profile.
  curve     Best average power by duration across ride files.
  web       Start the web page on http://127.0.0.1:8417/web/ (local only).
  strava    setup | auth | segment: the optional Strava segment connector.

Where the climb is (plan, check, course, ceiling)
  --file <ride.fit|.fit.gz|.tcx|.gpx>
  --segment "length=4.027mi,start=850ft,end=1934ft"   search by length and elevations
            (keys: length, start, end, net = net climb, time = a known effort to end it)
  --lap N | --whole | --start lat,lon --end lat,lon | --reverse
  --elev file|dem|both     elevation from the file, from USGS 3DEP, or the file's checked by USGS

Plan options
  --sections <file.json>   typed sections (fromMi/toMi or fromKm/toKm), or --auto
  --rider <profile.json>   your profile (start from examples/rider.json); the example rider \
if left out
  --temp <°C>  --cap <descent km/h>  --mass-start  --mode dynamic|steady  --units imperial|metric
  --name <text>  --json <out.json>

Examples
  climbcard plan --file examples/mt-charlie.tcx --segment "length=4.027mi,start=850ft,end=1934ft" \\
                    --sections examples/mt-charlie-sections.json --temp 13 --mass-start
  climbcard laps --file my-ride.fit
  climbcard web

Docs: https://github.com/georgejlee/climbcard#readme`;

async function cmdWeb(a) {
  const { createStaticServer, HOST, DEFAULT_PORT } = await import('../scripts/serve.mjs');
  const port = Number(a.port) || DEFAULT_PORT;
  const server = createStaticServer({ port });
  await new Promise((resolve, reject) => {
    server.on('error', (e) =>
      reject(
        e.code === 'EADDRINUSE'
          ? new Error(`Port ${port} is in use. Try: climbcard web --port ${port + 1}`)
          : e,
      ),
    );
    server.listen(port, HOST, resolve);
  });
  console.log(`Climbcard: http://${HOST}:${port}/web/  (local only; Ctrl-C stops it)`);
  await new Promise(() => {});
}

const a = args(process.argv.slice(2));
const cmd = a._[0];
try {
  if (a.units && !['metric', 'imperial'].includes(a.units))
    throw new Error('--units is metric or imperial');
  let profileUnits = null;
  try {
    profileUnits = a.rider ? JSON.parse(readFileSync(a.rider, 'utf8')).units : null;
  } catch {
    /* a bad --rider is reported by the command that reads it */
  }
  U = displayUnits(a.units ?? profileUnits ?? 'imperial');
  if (cmd === 'plan') await cmdPlan(a);
  else if (cmd === 'check') await cmdCheck(a);
  else if (cmd === 'find') await cmdFind(a);
  else if (cmd === 'course') await cmdCourse(a);
  else if (cmd === 'laps') cmdLaps(a);
  else if (cmd === 'ceiling') await cmdCeiling(a);
  else if (cmd === 'curve') cmdCurve(a);
  else if (cmd === 'strava') await cmdStrava(a);
  else if (cmd === 'web') await cmdWeb(a);
  else if (a.version || cmd === 'version')
    console.log(
      JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
    );
  else {
    console.log(USAGE);
    process.exit(cmd && cmd !== 'help' && !a.help ? 1 : 0);
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
