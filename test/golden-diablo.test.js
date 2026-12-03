// Golden tests from Diablo North Gate (6.5 mi, mass start), from the author's recorded race.
//
// A hand-made race card for this climb had ceilings 222 / 227 / 232 at 10 °C, normal 37:23, good
// 36:43, and checks at mile 2 (HR ≥168 → low) and the breather (HR ≥172 → low, ≤168 → good). The
// ride: 36:27, AP 237 / NP 238, HR 160 at mile 2 and about 162 at the breather, ceiling fit 235.6
// (above the card's good line). The course is the rider's own recording (fixtures/diablo, lap 2 =
// the press at the go).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureRide, hrAtDist, readJson } from './helpers.js';
import { planFromRide } from '../engine/plan/request.js';
import { dayCeilings } from '../engine/rider.js';
import { ceilingFit } from '../engine/model/curve.js';
import { resample1Hz } from '../engine/course/actual.js';
import { lapList } from '../engine/course/window.js';
import { MI } from '../engine/format.js';

const ride = fixtureRide('diablo/nov21-climb.json');
const george = readJson('rider/george.json');
const sections = readJson('diablo/sections.json');
const req = {
  segment: 'time=36:27',
  lap: 2,
  laps: ride.laps,
  name: 'Diablo North Gate',
  sections,
  rider: george,
  env: { mode: 'dynamic', tempC: 10, capKmh: 30, massStart: true },
};
const out = planFromRide(ride.samples, req);
const P = out.plan;

test('Diablo: the effort fits a ceiling of about 235.6 W at W′ 19 kJ, emptied at the line', () => {
  const lap = lapList(ride.samples, ride.laps)[1];
  const sec = resample1Hz(ride.samples, lap.startS, lap.startS + lap.durationS);
  const fit = ceilingFit(
    sec.map((x) => x.power ?? 0),
    sec.map((x) => x.hr),
    19000,
  );
  assert.ok(Math.abs(fit.cp - 235.6) <= 1, `${fit.cp.toFixed(1)}`);
  assert.equal(fit.emptied, true);
});

test('Diablo: the range from the ceiling fits covers the day; the old best − 5 / − 10 rule missed it', () => {
  const day = 235.8;
  const c = dayCeilings(george, 10);
  assert.equal(c.from, 'fits');
  assert.ok(c.low <= day && day <= c.good, `${c.low}/${c.normal}/${c.good}`);
  const old = dayCeilings({ ...george, cp: { good: george.cp.good } }, 10);
  assert.ok(day > old.good, `old rule ${old.low}/${old.normal}/${old.good}`);
});

test('Diablo: plans on the normal line within 1% of the ridden 36:27, good line faster than he rode', () => {
  assert.equal(out.error, null);
  const n = P.days.normal.time;
  assert.ok(Math.abs(n / (36 * 60 + 27) - 1) <= 0.01, `normal ${n.toFixed(0)} s`);
  assert.ok(P.days.good.time < 36 * 60 + 27);
  assert.equal(P.env.long.normalNP, null, 'a 36-minute climb is under the long-effort threshold');
});

test('Diablo: every check calls a good day from his heart rate, as the day turned out', () => {
  assert.ok(P.checks.length >= 2);
  for (const c of P.checks) {
    const at = out.span.startMi * MI + c.atMi * MI * out.device.scale;
    const hr = hrAtDist(ride.samples, at);
    assert.ok(
      c.hr && hr <= c.hr.good,
      `mile ${c.atMi.toFixed(2)}: HR ${hr} vs good ≤${c.hr?.good}, low ≥${c.hr?.low}`,
    );
  }
});

test('Diablo: the main check’s triggers are within 3 bpm of the card’s breather check', () => {
  const main = P.checks.find((c) => c.kind === 'main');
  assert.ok(
    Math.abs(main.hr.low - 172) <= 3 && Math.abs(main.hr.good - 168) <= 3,
    `${main.hr.low} / ${main.hr.good}`,
  );
});
