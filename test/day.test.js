// The day and the duration: the day range from ceiling fits, the power curve, the ceiling fit,
// heart-rate triggers, the long-effort ceiling and the kick cap.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from './helpers.js';
import { dayCeilings, recentFits, longCeiling, kickCap, hrTriggers } from '../engine/rider.js';
import { meanMax, curveAt, ceilingFit } from '../engine/model/curve.js';
import { buildCourse } from '../engine/course/build.js';
import { typedSections, MI } from '../engine/course/sections.js';
import { makePlan } from '../engine/plan/plan.js';

const george = readJson('rider/george.json');
const fit = (date, cp, extra = {}) => ({ date, ride: date, cp, ...extra });

test('day range: median of the recent fits ± half their spread', () => {
  const c = dayCeilings(george, 13);
  assert.deepEqual([c.low, c.normal, c.good], [225, 232, 239]);
  assert.equal(c.from, 'fits');
  assert.equal(c.halfWidth, 7);
  assert.equal(c.fits.length, 5, 'Mines (use: false) is left out');
});

test('day range: at least ±5 W, old fits dropped, pinned values win, heat cut on top', () => {
  const tight = {
    cp: { fits: [fit('2026-11-01', 230), fit('2026-11-08', 231), fit('2026-11-15', 232)] },
  };
  assert.deepEqual(
    ['low', 'normal', 'good'].map((k) => dayCeilings(tight, 10)[k]),
    [226, 231, 236],
  );
  const stale = {
    cp: {
      good: 235,
      fits: [
        fit('2026-01-01', 200),
        fit('2026-11-01', 230),
        fit('2026-11-08', 231),
        fit('2026-11-15', 232),
      ],
    },
  };
  assert.equal(recentFits(stale).length, 3);
  const pinned = { cp: { ...tight.cp, good: { value: 240, pinned: true } } };
  assert.equal(dayCeilings(pinned, 10).good, 240);
  const warm = dayCeilings(george, 21);
  assert.ok(Math.abs(warm.normal - 232 * 0.97) < 0.1 && warm.centre === 232);
});

test('day range: fewer than three fits falls back to good, good − 5, good − 10', () => {
  const c = dayCeilings({ cp: { good: 235, fits: [fit('2026-11-01', 230)] } }, 10);
  assert.deepEqual([c.low, c.normal, c.good, c.from], [225, 230, 235, 'good']);
});

test('power curve: mean-max by window, read between points in log-duration, falling past the last', () => {
  const p = [...new Array(60).fill(100), ...new Array(30).fill(400), ...new Array(60).fill(100)];
  const mm = meanMax(p, [30, 60, 200]);
  assert.equal(mm[0].W, 400);
  assert.equal(mm[1].W, 250);
  assert.equal(mm[2].W, null);
  const pts = [
    { s: 60, W: 300 },
    { s: 240, W: 260 },
  ];
  assert.equal(curveAt(pts, 30), null);
  assert.ok(Math.abs(curveAt(pts, 120) - 280) < 1e-9);
  assert.ok(curveAt(pts, 960) < 260 && Math.abs(curveAt(pts, 960) - 220) < 1e-9);
  assert.equal(
    curveAt(
      [
        { s: 60, W: 300 },
        { s: 240, W: 320 },
      ],
      960,
    ),
    320,
    'never rises past the last point',
  );
});

test('ceiling fit: an effort that empties the reserve at the line gives back its CP', () => {
  // 600 s at CP + 30 W empties 18 kJ; then the last 20 s at CP + 50 W take the last kJ.
  const p = [...new Array(600).fill(260), ...new Array(20).fill(280)];
  const f = ceilingFit(p, new Array(p.length).fill(170), 19000);
  assert.ok(Math.abs(f.cp - 230) < 0.2, `${f.cp}`);
  assert.equal(f.emptied, true);
  assert.ok(f.alt[0].cp > f.cp && f.alt[1].cp < f.cp, 'smaller W′ → higher CP');
});

test('heart-rate triggers: lower with more effort to go and in the first minutes', () => {
  // Card triggers: Hamilton mile 3.4 (21 min in, 76 to go) ≥162; Diablo breather (20 in, 17 to
  // go) ≥172 / ≤168.
  assert.deepEqual(hrTriggers(george, 21 * 60, 76 * 60), { low: 163, good: 158 });
  assert.deepEqual(hrTriggers(george, 20 * 60, 17 * 60), { low: 170, good: 165 });
  assert.ok(hrTriggers(george, 3 * 60, 19 * 60).low < hrTriggers(george, 8 * 60, 19 * 60).low);
  assert.equal(hrTriggers({}, 600, 600), null, 'no LTHR, no trigger');
});

test('long-effort ceiling: from best NP for the duration, else the k rule, nothing under 40 minutes', () => {
  assert.equal(longCeiling(george, 232, 232, 30 * 60), null);
  assert.ok(Math.abs(longCeiling(george, 232, 232, 5865).np - 211) < 0.01);
  assert.ok(
    Math.abs(longCeiling(george, 225, 232, 5865).np - 211 * (225 / 232)) < 0.01,
    'scaled with the day',
  );
  const noCurve = { ...george, powerCurve: { points: [{ s: 60, W: 345 }] } };
  const k = longCeiling(noCurve, 232, 232, 4800);
  assert.equal(k.from, 'k');
  assert.ok(Math.abs(k.np - 232 * (1 - 0.075 * Math.log(2))) < 0.01);
});

test('kick cap: 95% of the best for that duration; over an hour, the long-effort line + 60 W', () => {
  assert.ok(Math.abs(kickCap(george, { kickDurS: 60 }) - 0.95 * 345) < 1e-9);
  assert.equal(kickCap(george, { kickDurS: 60, longNP: 211, effortS: 5800 }), 271);
  assert.equal(kickCap({}, { kickDurS: 60 }), null);
});

// A steady 5% climb of about 50 minutes, with a short finish: the long-effort ceiling binds, and
// the kick must not be counted in it (counting it once left 17 kJ unspent and a 220 W finish on a
// 45-minute climb).
function longClimb(km) {
  const samples = [];
  for (let d = 0; d <= km * 1000; d += 10)
    samples.push({ t: null, dist: d, alt: 100 + 0.05 * d, lat: null, lon: null });
  const course = buildCourse(samples, {
    startDist: 0,
    endDist: km * 1000,
    source: 'device',
    name: 'test climb',
  });
  const L = course.length / MI;
  const sections = typedSections(course, [
    { name: 'Climb', fromMi: 0, toMi: L - 0.2 },
    { name: 'Finish', fromMi: L - 0.2, toMi: L, kick: true },
  ]);
  return { course, sections };
}

test('long-effort ceiling caps the body, not the kick; the kick spends the reserve up to its cap', () => {
  const { course, sections } = longClimb(14);
  const rider = {
    ...george,
    powerCurve: {
      points: [
        ...george.powerCurve.points.filter((p) => p.W != null),
        { s: 2400, np: 228 },
        { s: 6000, np: 215 },
      ],
    },
  };
  const p = makePlan(course, sections, rider, { mode: 'steady', tempC: 13 });
  const n = p.days.normal;
  assert.ok(n.npCeiling != null && n.npCeiling < 232, `cap ${n.npCeiling}`);
  assert.ok(n.bodyNp <= n.npCeiling + 0.6, `body NP ${n.bodyNp} vs cap ${n.npCeiling}`);
  assert.ok(p.finish.P >= n.npCeiling + 40, `finish ${p.finish.P} W`);
  assert.ok(p.finish.P <= p.finish.cap + 1e-6);
});

test('a climb over an hour gets an early check even without a mass start', () => {
  const { course } = longClimb(20);
  const L = course.length / MI;
  const secs = [];
  for (let m = 0; m < L - 0.2 - 1e-9; m += 1)
    secs.push({ name: `Mile ${m + 1}`, fromMi: m, toMi: Math.min(m + 1, L - 0.2) });
  secs.push({ name: 'Finish', fromMi: L - 0.2, toMi: L, kick: true });
  const p = makePlan(course, typedSections(course, secs), george, { mode: 'steady', tempC: 13 });
  assert.ok(p.days.normal.time > 3600);
  assert.equal(p.chosen, 'even');
  const early = p.checks.find((c) => c.kind === 'early');
  assert.ok(
    early &&
      early.lapTime >= 0.15 * p.days.normal.time - 1 &&
      early.lapTime <= 0.3 * p.days.normal.time + 1,
  );
  assert.ok(p.checks.every((c) => c.hr && c.hr.low > c.hr.good));
});
