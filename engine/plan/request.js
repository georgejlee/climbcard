// One plan request, start to finish: ride samples + segment + sections + rider + conditions ->
// plan. These are the steps `climbcard plan` runs (cli/climbcard.js loadCourse and cmdPlan), as pure functions
// the web worker can call. Plain JSON in and out, so a request can cross postMessage.
//
// Keep this in step with cli/climbcard.js until the command line calls it too.

import { findSegment } from '../course/find.js';
import { buildCourse, scaleCourse, scaleElevation } from '../course/build.js';
import { withDemElevation, compareElevation } from '../course/elevation.js';
import { lapList, lapWindow, reverseSamples } from '../course/window.js';
import { windowByPosition } from '../strava/segment.js';
import { typedSections, sectionsInMiles } from '../course/sections.js';
import { makePlan } from './plan.js';
import { autoSection, boundaryMatch } from './autosection.js';
import { physicsOf, val, dayCeilings } from '../rider.js';
import { parseTime, parseLength, MI, FT } from '../format.js';

/**
 * @typedef {Object} SegmentTarget  what findSegment takes (metres and seconds)
 * @property {number} lengthM
 * @property {number} [startAltM]
 * @property {number} [endAltM]
 * @property {number} [netM]       net climb (Strava's "Elev Difference"), not total gain
 * @property {number} [elapsedS]   time of a known effort
 *
 * @typedef {Object} PlanRequest
 * @property {SegmentTarget|string} segment  object, or the CLI's
 *                                  "length=4.027mi,start=850ft,end=1934ft"
 * @property {number} [match]       which of findSegment's matches to use (0 = best)
 * @property {number} [lap]         take the course from this lap (Garmin numbering) instead of a
 *                                  match
 * @property {number[]} [laps]      the file's lap start times (parsed.laps), needed with `lap`
 * @property {boolean} [reverse]    build the climb from a ride that went down it
 * @property {string} [name]
 * @property {{lengthMi?:number, name?:string, sections?:object[]}} [sections]  same shape as a
 *                                  sections JSON file
 * @property {boolean} [auto]       automatic sections (draft) instead of the typed ones
 * @property {object} rider         profile (examples/rider.json shape; docs/rider-profile.md)
 * @property {{mode?:'steady'|'dynamic', tempC?:number, capKmh?:number|null,
 *             massStart?:boolean}} [env]
 */

/**
 * "length=4.027mi,start=850ft,end=1934ft,net=1084ft,time=26:43" -> SegmentTarget (same keys as
 * the CLI). With `{ lap: true }` the course comes from a lap press, so no key is required.
 */
export function parseSegmentSpec(spec, { lap = false } = {}) {
  const t = {};
  for (const part of String(spec).split(',')) {
    if (!part.trim()) continue;
    const [k, v] = part.split('=').map((x) => x.trim());
    if (k === 'length') t.lengthM = parseLength(v);
    else if (k === 'start') t.startAltM = parseLength(v);
    else if (k === 'end') t.endAltM = parseLength(v);
    else if (k === 'net') t.netM = parseLength(v);
    else if (k === 'gain')
      throw new Error(
        'Use net= for the net climb (Strava\'s "Elev Difference"), not total elevation gain',
      );
    else if (k === 'time') t.elapsedS = parseTime(v);
    else throw new Error(`Unknown segment key "${k}"`);
  }
  return checkTarget(t, { lap });
}

function checkTarget(t, { lap = false } = {}) {
  if (lap) return t;
  if (!(t.lengthM > 0)) throw new Error('The segment needs a length');
  if (t.startAltM == null && t.endAltM == null && t.netM == null) {
    throw new Error(
      'The segment needs start and end elevations, or its net climb, to be found in the file',
    );
  }
  return t;
}

/**
 * "Wall 2", "Dip 1", "Finish": class plus an ordinal (design 5.4, last naming fallback). Same as
 * the CLI.
 */
export function autoName(s, k, all) {
  if (s.cls === 'finish') return 'Finish';
  const label =
    {
      climb: 'Climb',
      steep: 'Steep',
      wall: 'Wall',
      kicker: 'Kicker',
      bench: 'Easier bit',
      dip: 'Dip',
      descent: 'Descent',
      flat: 'Flat',
      'false flat': 'False flat',
    }[s.cls] ?? s.cls;
  const n = all.slice(0, k + 1).filter((x) => x.cls === s.cls).length;
  return `${label} ${n}`;
}

/**
 * Where the course sits in the file: the chosen segment match, lap `lap` (Garmin numbering, ended
 * early by the segment's time= if given), or the whole file (a route of just the climb), optionally
 * reversed (a climb built from a ride that went down it).
 * `position` ({start:[lat,lon], end:[lat,lon]}) places it by the segment's end points instead.
 * `span` is the same stretch in the original file's distance (for shading it on the file's
 * profile).
 * @returns {{target, found, pick:{startDist:number,endDist:number},
 *            span:{startDist:number,endDist:number}, src:object[], lap:object|null,
 *            reversed:boolean, whole:boolean}}
 */
export function selectWindow(
  samples,
  segment,
  { match = 0, lap = null, laps = null, reverse = false, whole = false, position = null } = {},
) {
  const useLap = lap != null && lap !== '';
  const noSearch = useLap || !!whole || !!position;
  const target =
    segment == null || segment === ''
      ? checkTarget({}, { lap: noSearch })
      : typeof segment === 'string'
        ? parseSegmentSpec(segment, { lap: noSearch })
        : checkTarget({ ...segment }, { lap: noSearch });
  let src = samples;
  let found = [];
  let pick;
  let lapInfo = null;
  if (position) {
    // Placed by the segment's start and end points (from Strava, or typed), on the rider's own
    // file.
    if (reverse) src = reverseSamples(samples);
    const w = windowByPosition(src, position.start, position.end, {
      minLengthM: target.lengthM ? 0.5 * target.lengthM : 0,
    });
    pick = {
      startDist: w.startDist,
      endDist: w.endDist,
      startMissM: w.startMissM,
      endMissM: w.endMissM,
    };
  } else if (whole) {
    if (reverse) src = reverseSamples(samples);
    const ds = src.filter((p) => p.dist !== null);
    if (ds.length < 2) throw new Error('This file has no distance or positions');
    pick = { startDist: ds[0].dist, endDist: ds[ds.length - 1].dist };
  } else if (useLap) {
    const w = lapWindow(samples, laps, Number(lap), { durationS: target.elapsedS });
    lapInfo = w.lap;
    pick = { startDist: w.startDist, endDist: w.endDist };
    if (reverse) {
      const D = samples.filter((p) => p.dist !== null).at(-1).dist;
      src = reverseSamples(samples);
      pick = { startDist: D - w.endDist, endDist: D - w.startDist };
    }
  } else {
    if (!samples.some((s) => s.alt !== null))
      throw new Error(
        'This file has no elevation, so a climb cannot be found in it by elevation. Place it by ' +
          'its end points, or use the whole file if it is just the climb, with USGS elevation.',
      );
    if (reverse) src = reverseSamples(samples);
    found = findSegment(src, target);
    if (!found.length)
      throw new Error(
        'No stretch of this file matches that segment. Check the length and elevations.',
      );
    pick = found[Math.min(Math.max(0, match | 0), found.length - 1)];
  }
  let span = { startDist: pick.startDist, endDist: pick.endDist };
  if (reverse) {
    // reverseSamples measures from the far end of the points that have a time and a distance.
    const D = samples.filter((p) => p.dist !== null && p.t != null).at(-1).dist;
    span = { startDist: D - pick.endDist, endDist: D - pick.startDist };
  }
  return { target, found, pick, span, src, lap: lapInfo, reversed: !!reverse, whole: !!whole };
}

/**
 * With a net climb (net=), scale the course's elevation to match it exactly (the day's barometer
 * error).
 */
function scaleToNet(course, target) {
  if (target.netM == null) return { course, elevScale: 1 };
  const net = course.z.at(-1) - course.z[0];
  if (Math.abs(net) < 1) throw new Error('This stretch has no net climb to scale to net=');
  const f = target.netM / net;
  if (Math.abs(f - 1) > 0.15)
    throw new Error(
      `The course's net climb here (${Math.round(net / FT)} ft) is far from ` +
        `net=${Math.round(target.netM / FT)} ft: probably the wrong stretch`,
    );
  return { course: scaleElevation(course, f), elevScale: f };
}

const sourceOf = (w) => (w.whole ? 'course' : 'device');

/**
 * Build the course from the file's own elevation (synchronous). See selectWindow for the options.
 * @returns {{target, found, pick, device, lap, reversed, elevScale, elevSource:'file'}}
 */
export function courseFromRide(samples, segment, { name = 'course', ...opts } = {}) {
  const w = selectWindow(samples, segment, opts);
  if (!w.src.some((s) => s.alt !== null))
    throw new Error('This file has no elevation. Use USGS elevation for it.');
  const built = buildCourse(w.src, {
    startDist: w.pick.startDist,
    endDist: w.pick.endDist,
    source: sourceOf(w),
    name,
  });
  const { course, elevScale } = scaleToNet(built, w.target);
  return {
    target: w.target,
    found: w.found,
    pick: w.pick,
    span: w.span,
    device: course,
    lap: w.lap,
    reversed: w.reversed,
    whole: w.whole,
    elevScale,
    elevSource: 'file',
  };
}

/**
 * Build the course with a choice of elevation (asynchronous, because a DEM lookup is a network
 * call).
 * @param {{elev?:'file'|'dem'|'both',
 *          dem?:{provider?:string, fetch?:Function, cache?:object, stepM?:number},
 *          name?:string}} opts
 *   'file': the file's altitude (same as courseFromRide). 'dem': the DEM's. 'both': plan on the
 *   file's, and compare it with the DEM's. A file with no altitude always uses the DEM.
 * @returns {Promise<{target, found, pick, device, lap, reversed, elevScale,
 *                    elevSource:'file'|'dem', dem?:object, comparison?:object,
 *                    alternate?:object}>}
 */
export async function courseFromFile(
  samples,
  segment,
  { elev = 'file', dem = {}, name = 'course', onStage, ...opts } = {},
) {
  const w = selectWindow(samples, segment, opts);
  const hasAlt = w.src.some((s) => s.alt !== null);
  if (elev === 'file' && hasAlt) return courseFromRide(samples, segment, { name, ...opts });
  onStage?.('elevation');
  const d = await withDemElevation(w.src, {
    startDist: w.pick.startDist,
    endDist: w.pick.endDist,
    ...dem,
  });
  const demCourse = buildCourse(d.samples, {
    startDist: w.pick.startDist,
    endDist: w.pick.endDist,
    source: 'dem',
    name,
  });
  const fileCourse = hasAlt
    ? buildCourse(w.src, {
        startDist: w.pick.startDist,
        endDist: w.pick.endDist,
        source: sourceOf(w),
        name,
      })
    : null;
  const comparison = fileCourse ? compareElevation(fileCourse, demCourse) : null;
  const useDem = elev === 'dem' || !fileCourse;
  const { course, elevScale } = scaleToNet(useDem ? demCourse : fileCourse, w.target);
  return {
    target: w.target,
    found: w.found,
    pick: w.pick,
    span: w.span,
    device: course,
    alternate: useDem ? fileCourse : demCourse,
    lap: w.lap,
    reversed: w.reversed,
    whole: w.whole,
    elevScale,
    elevSource: useDem ? 'dem' : 'file',
    dem: d.dem,
    comparison,
  };
}

const matchOut = (f) => ({
  startMi: f.startDist / MI,
  endMi: f.endDist / MI,
  lengthMi: f.len / MI,
  netFt: f.net / FT,
  elapsedS: f.elapsed,
  avgW: f.avgW,
  score: f.score,
});

/**
 * Run a plan request. Returns the matches even when planning fails, so the page can still show
 * which stretch of the file it found.
 * @param {import('../io/tcx.js').Sample[]} samples
 * @param {PlanRequest} req
 */
export function planFromRide(samples, req) {
  const name = req.name || req.sections?.name || 'course';
  const out = { found: [], match: 0, plan: null, error: null, stage: 'find' };
  try {
    const r = courseFromRide(samples, req.segment, {
      match: req.match,
      name,
      lap: req.lap,
      laps: req.laps,
      reverse: req.reverse,
      whole: req.whole,
      position: req.position,
    });
    planOnCourse(r, req, name, out);
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

/**
 * The same as planFromRide, with a choice of elevation (req.elev: 'file' | 'dem' | 'both'; req.dem:
 * provider options). Asynchronous because a DEM lookup is a network call.
 */
export async function planFromRideAsync(samples, req) {
  const name = req.name || req.sections?.name || 'course';
  const out = { found: [], match: 0, plan: null, error: null, stage: 'find' };
  try {
    // 'elevation' once the course is placed and the DEM is asked.
    const onStage = (st) => (out.stage = st);
    const r = await courseFromFile(samples, req.segment, {
      match: req.match,
      name,
      lap: req.lap,
      laps: req.laps,
      reverse: req.reverse,
      whole: req.whole,
      position: req.position,
      elev: req.elev,
      dem: req.dem,
      onStage,
    });
    planOnCourse(r, req, name, out);
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

/**
 * Sections and plan on a course from courseFromRide or courseFromFile. Fills `out`; throws on
 * failure.
 */
function planOnCourse(r, req, name, out) {
  const env = req.env ?? {};
  const secFile = sectionsInMiles(req.sections ?? {});
  const { target, found, pick, device, elevScale } = r;
  out.found = found.map(matchOut);
  out.match = found.indexOf(pick);
  out.span = { startMi: r.span.startDist / MI, endMi: r.span.endDist / MI };
  out.placed = {
    by: r.lap ? 'lap' : req.position ? 'points' : r.whole ? 'whole' : 'elevation',
    lap: r.lap ? { n: r.lap.n, startMi: r.lap.startDist / MI, durationS: r.lap.durationS } : null,
    cutS: r.lap && target.elapsedS != null ? target.elapsedS : null,
    startMissM: pick.startMissM ?? null,
    endMissM: pick.endMissM ?? null,
    reversed: !!r.reversed,
  };
  out.stage = 'sections';
  // Section miles typed from a Strava-based card are on Strava's distance; stretch the course to
  // match.
  const refLen = secFile.lengthMi ? secFile.lengthMi * MI : (target.lengthM ?? device.length);
  const course = scaleCourse(device, refLen);
  course.name = name;
  const mode = env.mode ?? 'dynamic';
  const tempC = env.tempC ?? 15;
  let sections;
  let auto = null;
  if (req.auto) {
    const ceil = dayCeilings(req.rider, tempC);
    const a = autoSection(
      course,
      physicsOf(req.rider),
      { CP: ceil.normal, Wp: val(req.rider.WpJ) },
      { mode: 'steady', tempC, capKmh: 40, kick: true },
    );
    sections = a.sections.map((s, k) => ({ ...s, name: autoName(s, k, a.sections) }));
    auto = { boundariesMi: a.boundariesMi, matched: null };
    if (secFile.sections?.length) {
      const ref = [
        ...secFile.sections.map((s) => s.fromMi),
        secFile.lengthMi ?? secFile.sections.at(-1).toMi,
      ];
      auto.typedMi = ref;
      auto.matched = boundaryMatch(a.boundariesMi, ref);
    }
  } else {
    if (!secFile.sections?.length) throw new Error('Add sections, or switch to automatic sections');
    sections = typedSections(course, secFile.sections);
  }
  out.stage = 'plan';
  const capKmh =
    env.capKmh != null && env.capKmh !== ''
      ? Number(env.capKmh)
      : mode === 'steady'
        ? 40
        : undefined;
  const plan = makePlan(course, sections, req.rider, {
    mode,
    tempC,
    capKmh,
    massStart: !!env.massStart,
    units: env.units,
  });
  const deviceScale = device.length / (plan.course.lengthMi * MI);
  out.plan = plan;
  out.auto = auto;
  out.device = {
    lengthMi: device.length / MI,
    gainFt: device.gain / FT,
    startMi: pick.startDist / MI,
    endMi: pick.endDist / MI,
    scale: deviceScale,
    elevScale,
    lap: req.lap ?? null,
    reversed: !!req.reverse,
  };
  out.elevation = { source: r.elevSource, dem: r.dem ?? null, comparison: r.comparison ?? null };
  out.start = startFor(r);
  out.profile = profileOf(course);
  out.stage = 'done';
}

/** Where the course starts: position and elevation, for "press lap here". */
export function startOf(course) {
  return {
    lat: course.lat?.[0] ?? null,
    lon: course.lon?.[0] ?? null,
    elevFt: course.z[0] / FT,
  };
}

/**
 * The start of a course from courseFromRide or courseFromFile, with the DEM's elevation when there
 * is one (a barometer can read 60 ft off). elevSource is 'USGS' then, else null.
 */
export function startFor(r) {
  const st = { ...startOf(r.device), elevSource: null };
  const demCourse = r.elevSource === 'dem' ? r.device : r.alternate && r.dem ? r.alternate : null;
  if (demCourse) Object.assign(st, { elevFt: demCourse.z[0] / FT, elevSource: 'USGS' });
  return st;
}

/** Course points for the profile chart: mile, feet, and grade over about 100 m, every 20 m. */
export function profileOf(course, everyM = 20) {
  const step = course.s[1] - course.s[0];
  const every = Math.max(1, Math.round(everyM / step));
  const half = Math.max(1, Math.round(50 / step));
  const n = course.s.length;
  const mi = [];
  const ft = [];
  const grade = [];
  for (let i = 0; i < n; i += every) push(i);
  if ((n - 1) % every) push(n - 1);
  function push(i) {
    const a = Math.max(0, i - half);
    const b = Math.min(n - 1, i + half);
    mi.push(course.s[i] / MI);
    ft.push(course.z[i] / FT);
    grade.push((course.z[b] - course.z[a]) / (course.s[b] - course.s[a] || 1));
  }
  return { mi, ft, grade };
}

/**
 * Overview of a whole file for the page: distance, duration, what it recorded, a thinned profile.
 */
export function rideSummary(parsed, points = 600) {
  const s = parsed.samples;
  const withDist = s.filter((x) => x.dist !== null);
  const withAlt = withDist.filter((x) => x.alt !== null);
  const distM = withDist.length ? withDist[withDist.length - 1].dist - withDist[0].dist : 0;
  const every = Math.max(1, Math.floor(withAlt.length / points));
  const overview = { mi: [], ft: [] };
  for (let i = 0; i < withAlt.length; i += every) {
    overview.mi.push(withAlt[i].dist / MI);
    overview.ft.push(withAlt[i].alt / FT);
  }
  const has = (k) => s.some((x) => x[k] != null && x[k] !== 0);
  const laps = lapList(s, parsed.laps);
  return {
    format: parsed.format,
    fileType: parsed.fileType ?? null,
    start: parsed.start,
    samples: s.length,
    distanceMi: distM / MI,
    // A GPX route has no times (the reader numbers its points instead): no duration to show.
    durationS:
      s.length && !(parsed.format === 'gpx' && parsed.start == null)
        ? s[s.length - 1].t - s[0].t
        : 0,
    hasPower: has('power'),
    hasAlt: withAlt.length > 0,
    hasHr: has('hr'),
    laps: laps.length,
    lapList: laps.map((l) => ({
      n: l.n,
      startS: l.startS,
      durationS: l.durationS,
      startMi: l.startDist / MI,
      distMi: l.distM / MI,
      netFt: l.netM == null ? null : l.netM / FT,
      avgW: l.avgW,
    })),
    hasPos: s.some((x) => x.lat != null && x.lon != null),
    overview,
  };
}
