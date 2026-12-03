// Golden tests from Mt Hamilton (18.2 mi, about 1½ hours), from the author's recorded ride: a climb
// over an hour.
//
// A hand-made race card paced it by a whole-ride NP cap of 209 / 216 / 223. The ride: 1:37:08,
// AP 207 / NP 210, fading from about 68 minutes; both heart-rate checks said low (166 at mile 3.4
// against ≥162; 167–169 from mile 10). The card's level was about 5 W too high for 97 minutes, and
// an even plan would have matched with less risk. The solo model is ~2 min slower than the ride
// because the rider drafted, so there's no time test here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureRide, hrAtDist, readJson } from './helpers.js';
import { planFromRide } from '../engine/plan/request.js';
import { ceilingFit } from '../engine/model/curve.js';
import { normalizedPower } from '../engine/model/np.js';
import { resample1Hz } from '../engine/course/actual.js';
import { lapList } from '../engine/course/window.js';
import { CLIMBING } from '../engine/course/sections.js';
import { MI } from '../engine/format.js';

const ride = fixtureRide('hamilton/nov26-climb.json');
const george = readJson('rider/george.json');
const sections = readJson('hamilton/sections.json');
const req = {
  segment: {},
  lap: 2,
  laps: ride.laps,
  name: 'Mt Hamilton',
  sections,
  rider: george,
  env: { mode: 'dynamic', tempC: 12, capKmh: 45 },
};
const out = planFromRide(ride.samples, req);
const P = out.plan;

test('Hamilton: over an hour, so not a ceiling fit; its whole-effort NP (211) is the 98-minute point', () => {
  const lap = lapList(ride.samples, ride.laps)[1];
  const sec = resample1Hz(ride.samples, lap.startS, lap.startS + lap.durationS);
  const p = sec.map((x) => x.power ?? 0);
  const fit = ceilingFit(
    p,
    sec.map((x) => x.hr),
    19000,
  );
  assert.equal(fit.emptied, false);
  assert.ok(fit.durS > 3600);
  assert.ok(Math.abs(normalizedPower(p) - 211) <= 1);
  assert.ok(george.powerCurve.points.some((pt) => pt.np === 211 && Math.abs(pt.s - fit.durS) < 5));
});

test('Hamilton: paced evenly, one target on every climb', () => {
  assert.equal(out.error, null);
  assert.equal(P.chosen, 'even');
  const climbs = P.sections.filter((s) => CLIMBING.has(s.cls)).map((s) => s.target.normal);
  assert.ok(climbs.length >= 4);
  assert.ok(Math.max(...climbs) - Math.min(...climbs) <= 1, climbs.join(' '));
});

test('Hamilton: the normal line is held near his 97-minute best (NP 210), about 4 W under the card’s 216', () => {
  const n = P.days.normal;
  assert.ok(n.npCeiling != null);
  assert.ok(
    n.bodyNp <= n.npCeiling + 0.6,
    `body NP ${n.bodyNp.toFixed(1)} vs cap ${n.npCeiling.toFixed(1)}`,
  );
  assert.ok(Math.abs(n.bodyNp - 211) <= 2.5, `body NP ${n.bodyNp.toFixed(1)}`);
  assert.ok(216 - n.bodyNp >= 3, 'below the card’s normal line');
  assert.ok(P.days.low.bodyNp < n.bodyNp && n.bodyNp < P.days.good.bodyNp);
});

test('Hamilton: the finish is capped near the long-effort line + 60 W, not a 500 W+ kick from a full reserve', () => {
  assert.ok(P.finish.P <= 280, `${P.finish.P}`);
  assert.ok(P.finish.leftKJ > 5, 'the reserve isn’t what limits a climb this long');
});

test('Hamilton: an early check near mile 3.4, and both checks call the low day his heart rate showed', () => {
  const early = P.checks.find((c) => c.kind === 'early');
  assert.ok(
    early && Math.abs(early.atMi - 3.4) < 0.01,
    `checks at ${P.checks.map((c) => c.atMi.toFixed(2)).join(', ')}`,
  );
  assert.ok(Math.abs(early.hr.low - 162) <= 1, `early low trigger ${early.hr.low} (card 162)`);
  for (const c of P.checks) {
    const at = out.span.startMi * MI + c.atMi * MI * out.device.scale;
    const hr = hrAtDist(ride.samples, at);
    assert.ok(hr >= c.hr.low, `mile ${c.atMi.toFixed(2)}: HR ${hr} vs low ≥${c.hr.low}`);
  }
});
