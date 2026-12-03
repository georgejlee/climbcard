// Golden tests against a hand-made race card for Mountain Charlie
// (fixtures/mt-charlie/plan-hand.json).
//
// The course is rebuilt from the author's own recording, not from the card's Strava profile.
// Strava's profile has about 30 ft more climbing in the dips than the Edge's smoothed
// barometric profile, so plan times are compared on the same course where the design asks for 1%.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mtCharlie, handRider, readJson } from './helpers.js';
import { physicsOf } from '../engine/rider.js';
import { makePlan } from '../engine/plan/plan.js';
import { makeEvaluator } from '../engine/plan/evaluator.js';
import { actualOnCourse } from '../engine/course/actual.js';
import { rebin, binAverage } from '../engine/course/build.js';
import { simulate } from '../engine/model/physics.js';
import { fitClimbingScale } from '../engine/model/calibrate.js';
import { normalizedPower, mean } from '../engine/model/np.js';
import { MI } from '../engine/course/sections.js';
import { parseTime } from '../engine/format.js';

const M = mtCharlie();
const hp = M.hand.handParams;
const card = M.hand.plan;
const plan = makePlan(M.course, M.sections, handRider(hp), {
  mode: 'steady',
  tempC: hp.tempC,
  capKmh: hp.capKmh,
  massStart: true,
});
const mid = (r) => (r[0] + r[1]) / 2;

test('segment finder locates the climb by its start and end elevations', () => {
  const f = M.found[0];
  assert.ok(Math.abs(M.device.z[0] / 0.3048 - 850) < 10);
  assert.ok(Math.abs(M.device.z.at(-1) / 0.3048 - 1934) < 10);
  assert.ok(Math.abs(f.len / MI - 4.1) < 0.03, `device length ${f.len / MI}`);
});

test('rebuilt course matches the card profile shape: no elevation flags, climbing within 5% of Strava', () => {
  assert.equal(M.course.flags.length, 0);
  const gainFt = M.course.gain / 0.3048;
  assert.ok(Math.abs(gainFt / M.hand.segment.gainFt - 1) < 0.05, `gain ${gainFt}`);
});

test('the plan uses the hand method shape (smooth) and passes the low-day floor', () => {
  assert.equal(plan.chosen, 'smooth');
  assert.ok(plan.families.find((f) => f.name === 'smooth').passesFloor);
});

test('checks land where the card put them: mile 0.65 and the flat at mile 1.95', () => {
  assert.deepEqual(
    plan.checks.map((c) => Math.round(c.atMi * 100) / 100),
    card.checksAtMi,
  );
});

test('lap NP at the mile-2 check is about 235 W (±3)', () => {
  const main = plan.checks.find((c) => c.kind === 'main');
  assert.ok(Math.abs(main.lapNP - card.lapNPAtMile2) <= 3, `${main.lapNP}`);
});

test('reserve left after every section is within 1.5 kJ of the card', () => {
  plan.sections.forEach((s, k) => {
    const want = card.targets[k].reserveKJ;
    assert.ok(
      Math.abs(s.reserveEndKJ - want) <= 1.5,
      `${s.name}: ${s.reserveEndKJ.toFixed(1)} vs ${want}`,
    );
  });
});

test('climbing targets are within 5 W of the card', () => {
  plan.sections.forEach((s, k) => {
    if (!['climb', 'wall', 'kicker', 'steep'].includes(s.cls)) return;
    const want = mid(card.targets[k].range);
    assert.ok(Math.abs(s.target.normal - want) <= 5, `${s.name}: ${s.target.normal} vs ${want}`);
  });
});

test('the finish keeps a kick: 280 W or more, starting with about 3 kJ', () => {
  assert.ok(plan.finish.P >= 280, `${plan.finish.P}`);
  assert.ok(Math.abs(plan.finish.reserveKJ - card.reserveKJ['3.85']) <= 1.5);
});

test('plan time is within 1% of the card targets ridden on the same course', () => {
  const ev = makeEvaluator(
    M.course,
    M.sections,
    { mass: hp.mass, CdA: hp.CdA, Crr: hp.Crr, eta: hp.eta },
    { mode: 'steady', tempC: hp.tempC, capMs: hp.capKmh / 3.6, binM: 0.05 * MI },
  );
  const cardRun = ev.run(
    card.targets.map((t) => mid(t.range)),
    hp.cp.normal,
    hp.WpJ,
  );
  const d = plan.days.normal.time / cardRun.total - 1;
  assert.ok(
    Math.abs(d) <= 0.01,
    `plan ${plan.days.normal.time.toFixed(0)} s vs card targets ${cardRun.total.toFixed(0)} s`,
  );
});

test('plan times against the card itself: within 2% (Strava profile has more dip climbing)', () => {
  for (const k of ['low', 'normal', 'good']) {
    const d = plan.days[k].time / card.timesS[k] - 1;
    assert.ok(Math.abs(d) <= 0.02, `${k}: ${plan.days[k].time.toFixed(0)} vs ${card.timesS[k]}`);
  }
});

test('day ordering and spacing: about 20–30 s per 5 W of ceiling', () => {
  const { low, normal, good } = plan.days;
  assert.ok(low.time > normal.time && normal.time > good.time);
  for (const d of [low.time - normal.time, normal.time - good.time])
    assert.ok(d > 15 && d < 35, `${d}`);
});

test('the front-loaded optimum is 5–15 s faster than the smooth plan (card: about 9 s)', () => {
  const gain =
    plan.families.find((f) => f.name === 'smooth').time -
    plan.families.find((f) => f.name === 'optimum').time;
  assert.ok(gain >= 5 && gain <= 15, `${gain}`);
});

// The author's profile in dynamic mode. The smooth plan is about 11 s (0.8%) slower than the
// optimum, inside the simplicity rule's max(15 s, 1%).
test('dynamic mode with the author’s profile picks the smooth plan (simplicity rule)', () => {
  const gp = makePlan(M.course, M.sections, readJson('rider/george.json'), {
    mode: 'dynamic',
    tempC: 13,
    massStart: true,
  });
  const t = Object.fromEntries(gp.families.map((f) => [f.name, f.time]));
  assert.equal(gp.chosen, 'smooth');
  assert.ok(
    t.smooth - t.optimum > 10 && t.smooth - t.optimum <= Math.max(15, 0.01 * t.optimum),
    `${(t.smooth - t.optimum).toFixed(1)} s`,
  );
});

// --- Physics at the rider's actual power on the recorded ride ---

const act = actualOnCourse(M.samples, M.device);
const phys = { mass: hp.mass, CdA: hp.CdA, Crr: hp.Crr, eta: hp.eta };

test('Aug 12 ride read from the file: AP 186, NP ~195 (Strava 186 / 195)', () => {
  const p1 = act.sec.map((x) => x.power);
  assert.ok(Math.abs(mean(p1) - 186) <= 2);
  assert.ok(Math.abs(normalizedPower(p1) - 195) <= 2);
});

test('steady-state option reproduces the hand model at actual power (27:49) within 1%', () => {
  const dt = act.time.slice(1).map((t, i) => t - act.time[i]);
  const { course, pieces } = rebin(M.device, 0.05 * MI);
  const t = simulate(course, binAverage(act.power, dt, pieces), phys, {
    mode: 'steady',
    tempC: 24,
    cap: 40 / 3.6,
  }).total;
  assert.ok(
    Math.abs(t / M.hand.aug12.handModelS - 1) <= 0.01,
    `${t.toFixed(0)} vs ${M.hand.aug12.handModelS}`,
  );
});

test('with the hand plans’ 166 lb, the dynamic model is 3–5% slow (the gap the calibration found)', () => {
  const t = simulate(M.device, act.power, phys, {
    mode: 'dynamic',
    tempC: 24,
    cap: 29 / 3.6,
  }).total;
  const d = t / act.total - 1;
  assert.ok(d > 0.03 && d < 0.05, `${(d * 100).toFixed(1)}%`);
});

// Aug 12 on its own unscaled barometric profile. The six-ride calibration with barometer error
// removed (scripts/calibrate-climbs.mjs) is what set the profile's 163 lb.
test('Aug 12 at 160 lb: dynamic model with a 29 km/h cap within 2% of the ridden time', () => {
  const t = simulate(
    M.device,
    act.power,
    { ...phys, mass: 160 * 0.45359237 },
    { mode: 'dynamic', tempC: 24, cap: 29 / 3.6 },
  ).total;
  assert.ok(Math.abs(t / act.total - 1) <= 0.02, `${t.toFixed(0)} vs ${act.total.toFixed(0)}`);
});

test('the author’s profile uses 163 lb total (six-ride calibration)', () => {
  assert.ok(Math.abs(physicsOf(readJson('rider/george.json')).mass - 73.9) < 0.05);
});

// A race on this climb rebuilt from its section-average powers on the recorded profile. Kept as a
// regression of that check only. The 1 Hz FIT files with barometer error removed favour about
// 159 lb on every ride (docs/DESIGN.md §11; scripts/calibrate-climbs.mjs).
const nov14 = (lb) => {
  const ev = makeEvaluator(
    M.course,
    M.sections,
    { ...phys, mass: lb * 0.45359237 },
    { mode: 'dynamic', tempC: 13, capMs: 28 / 3.6, refPower: 230 },
  );
  ev.rebase(M.hand.nov14.sectionW);
  return ev.run(M.hand.nov14.sectionW, 232, hp.WpJ);
};

test('the race from section powers at 166 lb: within 1% of 22:54, every lap within 20 s', () => {
  const r = nov14(166.4);
  assert.ok(Math.abs(r.total / M.hand.nov14.timeS - 1) <= 0.01, `${r.total.toFixed(0)}`);
  r.secs.forEach((s, k) =>
    assert.ok(
      Math.abs(s.lap - parseTime(M.hand.nov14.laps[k])) <= 20,
      `${M.sections[k].name}: ${s.lap.toFixed(0)}`,
    ),
  );
});

test('the race from section powers on the recorded profile at 160 lb runs 2–4% fast', () => {
  const d = nov14(160).total / M.hand.nov14.timeS - 1;
  assert.ok(d < -0.02 && d > -0.04, `${(d * 100).toFixed(1)}%`);
});

test('climbing scale fitted to Aug 12 is reported and plausible (0.90–1.00)', () => {
  const { kappa } = fitClimbingScale(M.device, act.power, act.total, phys, {
    mode: 'dynamic',
    tempC: 24,
    cap: 29 / 3.6,
  });
  assert.ok(kappa > 0.9 && kappa < 1.0, `${kappa}`);
});

test('card lap times parse (fixture sanity)', () => {
  assert.equal(parseTime(card.targets.at(-1).lap), card.timesS.normal);
});
