// The strategy summary that leads the plan, as the race cards open (engine/plan/summary.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mtCharlie, fixtureRide, readJson } from './helpers.js';
import { makePlan } from '../engine/plan/plan.js';
import { planFromRide } from '../engine/plan/request.js';
import { strategySummary, durationWords } from '../engine/plan/summary.js';
import { buildCourse } from '../engine/course/build.js';
import { typedSections, MI } from '../engine/course/sections.js';

const george = readJson('rider/george.json');
const text = (p) => p.strategy.join(' ');
const clean = (p) => {
  assert.ok(p.strategy.length >= 2, 'a few sentences');
  for (const s of p.strategy) assert.match(s, /^[A-Z].*\.$/, `sentence: ${s}`);
  assert.doesNotMatch(text(p), /undefined|NaN|Infinity|null/);
};

test('Mt Charlie: climbs, dips, the all-out finish, and the card\'s "keep 7 kJ until mile 3"', () => {
  const M = mtCharlie();
  const p = makePlan(M.course, M.sections, george, { mode: 'dynamic', tempC: 13, massStart: true });
  clean(p);
  const t = text(p);
  assert.match(t, /^Ride the climbs at 250–260 W \(255–265 on Steep, 245–255 on Ramp\)/);
  assert.match(t, /on the dips and flatter stretches/);
  assert.match(t, /go all out from mile 3\.85 \(285\+ W, about 55 s\)/);
  assert.match(
    t,
    /Keep at least 7 kJ of your 19 kJ reserve until mile 3\.00, then spend it all by the line\./,
  );
  assert.match(
    t,
    /Two heart-rate checks, at mile 0\.65 \(about 4 min in\) and mile 1\.95 \(about 11 min in\)/,
  );
});

test('Mt Charlie on a warm day says the targets are lower for the heat', () => {
  const M = mtCharlie();
  const p = makePlan(M.course, M.sections, george, { mode: 'dynamic', tempC: 24, massStart: true });
  assert.match(text(p), /The targets are 4\.5% lower for the heat \(24 °C\)\./);
});

test('Diablo: the approach, the climbs, and the reserve to keep until the upper climb', () => {
  const ride = fixtureRide('diablo/nov21-climb.json');
  const req = {
    segment: 'time=36:27',
    lap: 2,
    laps: ride.laps,
    name: 'Diablo North Gate',
    sections: readJson('diablo/sections.json'),
    rider: george,
    env: { mode: 'dynamic', tempC: 10, capKmh: 30, massStart: true },
  };
  const p = planFromRide(ride.samples, req).plan;
  clean(p);
  const t = text(p);
  assert.match(t, /^Start at 205–220 W to mile 1\.45, ride the climbs at 235–250 W/);
  assert.match(t, /ease to 205–215 W on the easier stretch at mile 3\.60/);
  assert.match(t, /Keep at least 12 kJ of your 19 kJ reserve until mile 3\.85/);
});

test('Hamilton: the long-effort ceiling sets the pace, every climb the same, the finish held back', () => {
  const ride = fixtureRide('hamilton/nov26-climb.json');
  const req = {
    segment: {},
    lap: 2,
    laps: ride.laps,
    name: 'Mt Hamilton',
    sections: readJson('hamilton/sections.json'),
    rider: george,
    env: { mode: 'dynamic', tempC: 12, capKmh: 45 },
  };
  const p = planFromRide(ride.samples, req).plan;
  clean(p);
  const t = text(p);
  assert.match(
    p.strategy[0],
    /^At about 1½ hours, the pace is set by what you can hold for that long \(NP 212 on a normal day\), not by the short-term reserve\.$/,
  );
  assert.match(t, /Ride every climb at 215–220 W/);
  assert.match(t, /125–135 W on the two descents/);
  assert.match(t, /lift to 270\+ W for the last 0\.31 mi \(about 1:40\)/);
  assert.match(
    t,
    /low line \(about 210 W on the climbs\) or step up to the good line \(about 225\)/,
  );
  assert.doesNotMatch(t, /Keep at least/, 'the reserve never runs low on this one');
});

test('one steady 15-minute climb: the climb and the reserve spent steadily', () => {
  const samples = [];
  for (let d = 0; d <= 4000; d += 10)
    samples.push({ t: null, dist: d, alt: 100 + 0.07 * d, lat: null, lon: null });
  const course = buildCourse(samples, {
    startDist: 0,
    endDist: 4000,
    source: 'device',
    name: 'short climb',
  });
  const L = course.length / MI;
  const sections = typedSections(course, [
    { name: 'Climb', fromMi: 0, toMi: L - 0.25 },
    { name: 'Finish', fromMi: L - 0.25, toMi: L, kick: true },
  ]);
  const p = makePlan(course, sections, george, { mode: 'steady', tempC: 13 });
  clean(p);
  assert.match(
    text(p),
    /^Ride the climb at \d+–\d+ W and go all out from mile 2\.24 \(\d+\+ W, about 1:20\)\./,
    'a cap at 95% of a short best is still all out',
  );
  assert.match(text(p), /Spend your 19 kJ reserve steadily from the start to the line\./);
  assert.equal(p.checks.length, 0);
  assert.doesNotMatch(text(p), /check/i);
});

test('duration words', () => {
  assert.equal(durationWords(46 * 60), '45 minutes');
  assert.equal(durationWords(63 * 60), 'an hour');
  assert.equal(durationWords(5768), '1½ hours');
  assert.equal(durationWords(75 * 60), '1¼ hours');
  assert.equal(durationWords(120 * 60), '2 hours');
  assert.deepEqual(strategySummary({ sections: [], days: {} }), []);
});
