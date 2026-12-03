// Lap-press windows, reversed courses and net-climb scaling (engine/course/window.js, request.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lapList, lapWindow, reverseSamples } from '../engine/course/window.js';
import { courseFromRide } from '../engine/plan/request.js';

// A 1 Hz ride at 5 m/s: 3 km flat, then a 6% climb for 3 km, then a descent of it at 10 m/s.
function ride() {
  const s = [];
  let t = 0;
  for (let d = 0; d <= 6000; d += 5, t++)
    s.push({
      t,
      dist: d,
      alt: d < 3000 ? 100 : 100 + 0.06 * (d - 3000),
      power: d < 3000 ? 150 : 240,
      hr: 140,
      cad: 85,
      speed: 5,
      lat: null,
      lon: null,
      temp: 12,
    });
  for (let d = 6010; d <= 9000; d += 10, t++)
    s.push({
      t,
      dist: d,
      alt: 280 - 0.06 * (d - 6000),
      power: 0,
      hr: 120,
      cad: 0,
      speed: 10,
      lat: null,
      lon: null,
      temp: 12,
    });
  return s;
}
const samples = ride();
// Lap 1 starts before the first point; lap 2 at the climb; lap 3 at the top.
const laps = [-5, 600, 1200];

test('laps are numbered like Garmin Connect, and a lap starting before the first point is kept', () => {
  const l = lapList(samples, laps);
  assert.deepEqual(
    l.map((x) => x.n),
    [1, 2, 3],
  );
  assert.equal(l[0].startS, 0);
  assert.equal(Math.round(l[1].startDist), 3000);
  assert.equal(Math.round(l[1].netM), 180);
  assert.equal(Math.round(l[1].avgW), 240);
});

test('a lap window runs to the next press, or for time= when given', () => {
  assert.deepEqual(
    [3000, 6000],
    Object.values(lapWindow(samples, laps, 2))
      .slice(0, 2)
      .map(Math.round),
  );
  assert.equal(Math.round(lapWindow(samples, laps, 2, { durationS: 300 }).endDist), 4500);
  assert.throws(() => lapWindow(samples, laps, 7), /laps 1–3/);
});

test('reversing mirrors distance and drops direction-bound data', () => {
  const r = reverseSamples(samples);
  assert.equal(r[0].dist, 0);
  assert.equal(r[0].alt, samples.at(-1).alt);
  assert.equal(r.at(-1).dist, 9000);
  assert.ok(r.every((p) => p.power === null && p.hr === null && p.temp === 12));
});

test('a climb can be built from the descent, by segment search or by lap', () => {
  const bySearch = courseFromRide(samples, 'length=3000m,net=180m', { reverse: true });
  assert.ok(Math.abs(bySearch.device.length - 3000) < 60, `${bySearch.device.length}`);
  assert.ok(bySearch.device.z.at(-1) - bySearch.device.z[0] > 170);
  const byLap = courseFromRide(samples, null, { lap: 3, laps, reverse: true });
  assert.ok(byLap.device.z.at(-1) > byLap.device.z[0] + 170, 'reversed lap 3 climbs');
  assert.equal(byLap.reversed, true);
});

test('net= scales the elevation to the reference net climb; a far-off net is refused', () => {
  // Smoothing rounds the summit a little, so the built course climbs slightly under 180 m.
  const r = courseFromRide(samples, 'net=189m', { lap: 2, laps });
  assert.ok(r.elevScale > 1.04 && r.elevScale < 1.08, `${r.elevScale}`);
  assert.ok(Math.abs(r.device.z.at(-1) - r.device.z[0] - 189) < 0.5);
  assert.throws(() => courseFromRide(samples, 'net=300m', { lap: 2, laps }), /wrong stretch/);
  assert.equal(courseFromRide(samples, 'length=1.86mi,start=100m,end=280m').elevScale, 1);
});
