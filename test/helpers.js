import { readFileSync } from 'node:fs';
import { findSegment } from '../engine/course/find.js';
import { buildCourse, scaleCourse } from '../engine/course/build.js';
import { typedSections, MI } from '../engine/course/sections.js';

const FT = 0.3048;
const here = new URL('../fixtures/', import.meta.url);
export const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, here), 'utf8'));

/** Aug 12 Mt Charlie climb samples (trimmed fixture from the author's recording). */
export function aug12Samples() {
  const f = readJson('mt-charlie/aug12-climb.json');
  return f.samples.map(([t, dist, alt, power, hr, speed]) => ({
    t,
    dist,
    alt,
    power,
    hr,
    speed,
    lat: null,
    lon: null,
    cad: null,
    temp: null,
  }));
}

/** Course built from that recording, both in device distance and stretched to Strava's 4.027 mi. */
export function mtCharlie() {
  const samples = aug12Samples();
  const hand = readJson('mt-charlie/plan-hand.json');
  const seg = hand.segment;
  const found = findSegment(samples, {
    lengthM: seg.lengthMi * MI,
    startAltM: seg.startFt * FT,
    endAltM: seg.endFt * FT,
  });
  const device = buildCourse(samples, {
    startDist: found[0].startDist,
    endDist: found[0].endDist,
    source: 'device',
    name: 'Mountain Charlie',
  });
  const course = scaleCourse(device, seg.lengthMi * MI);
  const sections = typedSections(course, readJson('mt-charlie/sections.json').sections);
  return { samples, found, device, course, sections, hand };
}

export const handRider = (hp) => ({
  totalMassKg: hp.mass,
  CdA: hp.CdA,
  Crr: hp.Crr,
  eta: hp.eta,
  WpJ: hp.WpJ,
  cp: hp.cp,
  kickOverCP: 60,
  longEffortK: 0.075,
});

/**
 * A trimmed climb fixture (scripts/trim-ride.mjs): samples plus lap starts, as loadRideFile gives.
 */
export function fixtureRide(rel) {
  const f = readJson(rel);
  const samples = f.samples.map(([t, dist, alt, power, hr, speed]) => ({
    t,
    dist,
    alt,
    power,
    hr,
    speed,
    lat: null,
    lon: null,
    cad: null,
    temp: null,
  }));
  return { samples, laps: f.laps };
}

/** Heart rate when the rider reached a ride distance (m). */
export function hrAtDist(samples, d) {
  const s = samples.find((x) => x.dist !== null && x.dist >= d && x.hr != null);
  return s ? s.hr : null;
}
