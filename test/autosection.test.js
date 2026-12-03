// Automatic sectioning draft against the Mountain Charlie card (appendix A.4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mtCharlie } from './helpers.js';
import { autoSection, boundaryMatch } from '../engine/plan/autosection.js';

const M = mtCharlie();
const hp = M.hand.handParams;
const card = [0, 0.65, 1.15, 1.4, 1.65, 1.95, 2.2, 2.45, 2.7, 2.8, 3.0, 3.85, 4.03];
const r = autoSection(
  M.course,
  { mass: hp.mass, CdA: hp.CdA, Crr: hp.Crr, eta: hp.eta },
  { CP: hp.cp.normal, Wp: hp.WpJ },
  { mode: 'steady', tempC: hp.tempC, capKmh: hp.capKmh, kick: true },
);

test('section count within ±2 of the card (12)', () => {
  assert.ok(Math.abs(r.sections.length - 12) <= 2, `${r.sections.length}`);
});

test('at least 80% of the card boundaries have an automatic boundary within 0.1 mile', () => {
  const m = boundaryMatch(r.boundariesMi, card);
  assert.ok(
    m.share >= 0.8,
    `${m.hits}/${m.of}: ${r.boundariesMi.map((x) => x.toFixed(2)).join(' ')}`,
  );
});

test('the kick gets its own section starting at mile 3.85', () => {
  const fin = r.sections.at(-1);
  assert.equal(fin.cls, 'finish');
  assert.ok(Math.abs(r.boundariesMi.at(-2) - 3.85) < 0.051);
});

test('one target per section costs under 1% against the 50 m plan', () => {
  assert.ok(r.sectionTime / r.fineTime - 1 < 0.01, `${r.sectionTime} vs ${r.fineTime}`);
});
