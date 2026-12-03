// Physics, reserve and NP sanity tests (design section 10.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { steadySpeed, simulate, airDensity, powerForSpeed } from '../engine/model/physics.js';
import { updateReserve, reserveSeries, cpFloor } from '../engine/model/reserve.js';
import { normalizedPower, to1Hz } from '../engine/model/np.js';

const P = { mass: 75.5, CdA: 0.32, Crr: 0.005, eta: 0.975 };

test('steady speed matches the closed form with no air drag', () => {
  const p = { ...P, CdA: 0 };
  const v = steadySpeed(200, 0.08, p, 1.2);
  const th = Math.atan(0.08);
  const expected = (0.975 * 200) / (75.5 * 9.81 * (Math.sin(th) + 0.005 * Math.cos(th)));
  assert.ok(Math.abs(v - expected) < 1e-3, `${v} vs ${expected}`);
});

test('power for speed inverts steady speed', () => {
  const rho = airDensity(300, 13);
  const v = steadySpeed(240, 0.064, P, rho);
  assert.ok(Math.abs(powerForSpeed(v, 0.064, P, rho) - 240) < 0.05);
});

test('dynamic model settles to the steady speed on a constant grade', () => {
  const n = 301;
  const course = { s: [], z: [], grade: [] };
  for (let i = 0; i < n; i++) {
    course.s.push(i * 10);
    course.z.push(i * 10 * 0.06);
  }
  for (let i = 0; i < n - 1; i++) course.grade.push(0.06);
  const r = simulate(course, new Array(n - 1).fill(240), P, { mode: 'dynamic', tempC: 15, v0: 8 });
  const vss = steadySpeed(240, 0.06, P, airDensity(course.z[n - 1], 15));
  assert.ok(Math.abs(r.v[n - 1] - vss) < 0.02, `${r.v[n - 1]} vs ${vss}`);
});

test('dynamic section time falls as power rises on a steep kicker entered fast', () => {
  const course = { s: [], z: [], grade: [] };
  for (let i = 0; i <= 16; i++) {
    course.s.push(i * 10);
    course.z.push(i * 10 * 0.12);
  }
  for (let i = 0; i < 16; i++) course.grade.push(0.12);
  let prev = Infinity;
  for (let W = 120; W <= 320; W += 20) {
    const t = simulate(course, new Array(16).fill(W), P, { mode: 'dynamic', v0: 6 }).total;
    assert.ok(t < prev, `t(${W}) = ${t} not below ${prev}`);
    prev = t;
  }
});

test('flat-road power at 20/22/24 mph matches the hand-run table within 4 W', () => {
  // The hand table was for the Mines Rd valley flats, about 600 m up.
  const rho = airDensity(600, 20);
  const want = [166, 214, 270];
  [20, 22, 24].forEach((mph, i) => {
    const w = powerForSpeed(mph * 0.44704, 0, P, rho);
    assert.ok(Math.abs(w - want[i]) <= 4, `${mph} mph: ${w.toFixed(0)} W vs ${want[i]}`);
  });
});

test('reserve refill example from the Calaveras plan: 175 s at 190 W, CP 230, 1 kJ -> about 6.5 kJ', () => {
  const w = updateReserve(1000, 190, 175, 230, 19000);
  assert.ok(Math.abs(w - 6500) < 150, `${w}`);
});

test('reserve drains one joule per watt-second above CP', () => {
  assert.equal(updateReserve(19000, 280, 50, 230, 19000), 19000 - 2500);
});

test('CP floor of a single hard block is P − W′/t', () => {
  const power = [
    ...new Array(60).fill(100),
    ...new Array(100).fill(300),
    ...new Array(60).fill(100),
  ];
  const cp = cpFloor(power, 19000);
  assert.ok(Math.abs(cp - 110) < 0.5, `${cp}`);
  assert.ok(Math.abs(Math.min(...reserveSeries(power, 1, cp, 19000))) < 50);
});

test('NP of constant power is that power; 1 Hz resampling keeps energy', () => {
  assert.ok(Math.abs(normalizedPower(new Array(300).fill(237)) - 237) < 1e-9);
  const p = [200, 300, 250];
  const dt = [2.5, 1.5, 3];
  const s = to1Hz(p, dt);
  const e = s.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(e - (200 * 2.5 + 300 * 1.5 + 250 * 3)) < 1e-6);
});
