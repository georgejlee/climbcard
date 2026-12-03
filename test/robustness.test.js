// Regressions: inputs that used to crash or print NaN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mtCharlie, readJson } from './helpers.js';
import { typedSections } from '../engine/course/sections.js';
import { makePlan } from '../engine/plan/plan.js';
import { makeEvaluator } from '../engine/plan/evaluator.js';
import { solveDP, powerGrids } from '../engine/plan/optimizer.js';
import { physicsOf } from '../engine/rider.js';

const M = mtCharlie();
const typed = readJson('mt-charlie/sections.json').sections;
const george = readJson('rider/george.json');
const withRider = (patch) => ({ ...george, ...patch });

test('sections that do not meet end to end are refused with a clear message', () => {
  const gap = typed.map((t) => (t.name === 'Ramp' ? { ...t, fromMi: t.fromMi + 0.02 } : t));
  assert.throws(() => typedSections(M.course, gap), /don't meet/);
  assert.throws(
    () => typedSections(M.course, [{ ...typed[0], fromMi: 0.1 }, ...typed.slice(1)]),
    /starts at mile/,
  );
});

test('solveDP from an overdrawn reserve returns null, not undefined powers', () => {
  const ev = makeEvaluator(M.course, M.sections, physicsOf(george), {
    mode: 'steady',
    tempC: 13,
    capMs: 40 / 3.6,
  });
  const day = { CP: 225, Wp: 19000 };
  assert.equal(solveDP(ev, powerGrids(M.sections, ev, day), day, { from: 5, w0: -800 }), null);
});

test('a low W′ never silently picks a plan that fails the low-day check', () => {
  const p = makePlan(M.course, M.sections, withRider({ WpJ: { value: 13500 } }), {
    mode: 'dynamic',
    tempC: 13,
    massStart: true,
  });
  const chosen = p.families.find((f) => f.name === p.chosen);
  assert.ok(chosen.passesFloor || p.warning, `${p.chosen} fails the floor with no warning`);
  for (const c of p.checks)
    for (const k of ['ifLow', 'ifGood'])
      if (c[k]) assert.ok(c[k].every((x) => Number.isFinite(x.P)));
});

test('a long finish section keeps at most half the reserve for the kick instead of crashing', () => {
  // Drop the final climb so the finish runs from mile 3.0: 60 W over CP for ~6 min is more than W′.
  const long = typed
    .filter((t) => t.name !== 'Final climb')
    .map((t) => (t.kick ? { ...t, fromMi: 3.0 } : t));
  const secs = typedSections(M.course, long);
  const p = makePlan(M.course, secs, george, {
    mode: 'steady',
    tempC: 13,
    capKmh: 40,
    massStart: true,
  });
  assert.ok(Number.isFinite(p.days.normal.time));
});
