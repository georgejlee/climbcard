// Automatic sectioning (design §5.4, appendix A.4): a draft for when no sections are typed.
// 1. Fine plan: the hand method on ~50 m bins.
// 2. Optimal partition of that power profile into sections (time-weighted changepoint DP).
// 3. Pick the fewest sections in which the fine plan's power and the grade stay nearly constant
//    (rmsP, rmsG); if none qualifies, the finest partition allowed. The design's "within 0.3% of
//    the fine plan" rule can't be met: time barely depends on the sectioning, so this rule is
//    used.

import { classify, MI } from '../course/sections.js';
import { makeEvaluator } from './evaluator.js';
import { planSmooth } from './optimizer.js';

/**
 * @param course  from buildCourse
 * @param phys    rider physics
 * @param day     {CP, Wp}
 * @param {{mode?:string, tempC?:number, capKmh?:number, binM?:number, maxSections?:number,
 *          kick?:boolean, alpha?:number}} o
 * @returns {{boundariesMi:number[], sections:object[], fineTime:number, sectionTime:number}}
 */
export function autoSection(course, phys, day, o = {}) {
  const step = course.s[1] - course.s[0];
  const per = Math.max(1, Math.round((o.binM ?? 50) / step));
  const last = course.s.length - 1;
  const bins = [];
  for (let a = 0; a < last; a += per)
    bins.push({ a, b: Math.min(last, a + per), name: `bin ${bins.length}` });
  if (bins.length > 1 && bins[bins.length - 1].b - bins[bins.length - 1].a < per / 2) {
    bins[bins.length - 2].b = last;
    bins.pop();
  }
  const env = { mode: o.mode ?? 'steady', tempC: o.tempC ?? 15, capMs: (o.capKmh ?? 40) / 3.6 };
  const binSecs = classify(course, bins);
  // Fine plan without a kick section: the kick is added as its own section at the end.
  const fineEv = makeEvaluator(course, binSecs, phys, env);
  const fine = planSmooth(fineEv, binSecs, day, {});
  // A finish kick gets its own last section: the final ~kickS seconds, rounded to 0.05 mi.
  let Nall = binSecs.length;
  let kickStartIdx = null;
  if (o.kick) {
    let t = 0;
    let k = Nall;
    while (k > 1 && t < (o.kickS ?? 55)) t += fine.run.secs[--k].time;
    const mi = Math.round(course.s[binSecs[k].a] / MI / 0.05) * 0.05;
    kickStartIdx = Math.round((mi * MI) / step);
    Nall = binSecs.findIndex((s) => s.b > kickStartIdx);
    if (Nall < 1) Nall = binSecs.length;
  }
  const N = Nall;
  const p = fine.powers;
  const tau = fine.run.secs.map((s) => s.time);
  const g = binSecs.map((s) => s.meanGrade * 100);

  // Prefix sums for O(1) section cost.
  const S = (f) => {
    const out = [0];
    for (let i = 0; i < N; i++) out.push(out[i] + f(i));
    return out;
  };
  const T = S((i) => tau[i]);
  const TP = S((i) => tau[i] * p[i]);
  const TP2 = S((i) => tau[i] * p[i] * p[i]);
  const TG = S((i) => tau[i] * g[i]);
  const TG2 = S((i) => tau[i] * g[i] * g[i]);
  const alpha = o.alpha ?? 0.3;
  const sp = 10;
  const sg = 2;
  const cost = (a, b) => {
    // bins a..b-1
    const t = T[b] - T[a];
    const varP = TP2[b] - TP2[a] - (TP[b] - TP[a]) ** 2 / t;
    const varG = TG2[b] - TG2[a] - (TG[b] - TG[a]) ** 2 / t;
    return varP / (sp * sp) + (alpha * varG) / (sg * sg);
  };
  const minBins = Math.max(Math.ceil((0.1 * MI) / (per * step)), 1);
  const minTime = 30;
  const partition = (lambda) => {
    const F = new Float64Array(N + 1).fill(Infinity);
    const prev = new Int32Array(N + 1).fill(-1);
    F[0] = 0;
    for (let b = 1; b <= N; b++) {
      for (let a = 0; a <= b - minBins; a++) {
        if (F[a] === Infinity) continue;
        if (T[b] - T[a] < minTime && !(b === N && a > 0)) continue;
        const c = F[a] + cost(a, b) + lambda;
        if (c < F[b]) {
          F[b] = c;
          prev[b] = a;
        }
      }
    }
    const cuts = [];
    for (let b = N; b > 0; b = prev[b]) {
      if (prev[b] < 0) return null;
      cuts.push(b);
    }
    return cuts.reverse(); // section ends, in bins
  };
  const maxSec = o.maxSections ?? 14;
  const bodyEnd = kickStartIdx ?? last;
  const toSections = (ends) => {
    const out = [];
    let a = 0;
    for (const e of ends) {
      // Round each boundary to 0.05 mi (riders read lap distance).
      let bIdx = e === N ? bodyEnd : binSecs[e - 1].b;
      if (e !== N) {
        const mi = Math.round(course.s[bIdx] / MI / 0.05) * 0.05;
        bIdx = Math.max(a + 1, Math.min(bodyEnd - 1, Math.round((mi * MI) / step)));
      }
      out.push({ name: `Section ${out.length + 1}`, a, b: bIdx });
      a = bIdx;
    }
    if (kickStartIdx !== null) out.push({ name: 'Finish', a: bodyEnd, b: last, kick: true });
    return out.filter((s) => s.b > s.a);
  };
  const evalPartition = (secs) => {
    const cl = classify(course, secs);
    const ev = makeEvaluator(course, cl, phys, env);
    const sm = planSmooth(ev, cl, day, {});
    return { cl, time: sm ? sm.run.total : Infinity };
  };
  // Sweep lambda for candidate partitions of 3..maxSec sections. One target per section is always
  // a little slower than the 50 m plan (about 0.5% on Mt Charlie even with 27 sections), so the
  // choice below uses how constant power and grade are inside each section, not time.
  const seen = new Map();
  for (let e = -2; e <= 4; e += 0.1) {
    const lam = 10 ** e;
    const ends = partition(lam);
    if (!ends) continue;
    const secs = toSections(ends);
    if (secs.length > maxSec || secs.length < 3) continue;
    const key = secs.map((s) => s.b).join(',');
    if (seen.has(key)) continue;
    const r = evalPartition(secs);
    // Spread of the fine plan's power and the grade inside sections, time-weighted (W, points).
    let a = 0;
    let vp = 0;
    let vg = 0;
    for (const e of ends) {
      const t = T[e] - T[a];
      vp += TP2[e] - TP2[a] - (TP[e] - TP[a]) ** 2 / t;
      vg += TG2[e] - TG2[a] - (TG[e] - TG[a]) ** 2 / t;
      a = e;
    }
    seen.set(key, {
      secs: r.cl,
      time: r.time,
      lambda: lam,
      n: secs.length,
      rmsP: Math.sqrt(vp / T[N]),
      rmsG: Math.sqrt(vg / T[N]),
    });
  }
  const cands = [...seen.values()];
  if (!cands.length) throw new Error('Automatic sectioning found no partition');
  // Sections exist so the rider can hold one target: take the fewest sections in which the fine
  // plan's power stays within about one display band (rmsP) and the grade stays one kind of road
  // (rmsG). If none qualifies, take the finest partition allowed.
  const maxRmsP = o.maxRmsP ?? 8;
  const maxRmsG = o.maxRmsG ?? 1.5;
  const ok = cands.filter((c) => c.rmsP <= maxRmsP && c.rmsG <= maxRmsG);
  const pool = ok.length ? ok : cands;
  pool.sort((x, y) => (ok.length ? x.n - y.n : y.n - x.n) || x.time - y.time);
  const best = pool[0];
  best.candidates = cands
    .map((c) => ({ n: c.n, time: c.time, rmsP: c.rmsP, rmsG: c.rmsG }))
    .sort((x, y) => x.n - y.n);
  return {
    boundariesMi: [0, ...best.secs.map((s) => course.s[s.b] / MI)],
    sections: best.secs,
    fineTime: fine.run.total,
    sectionTime: best.time,
    lambda: best.lambda,
    rmsP: best.rmsP,
    rmsG: best.rmsG,
    candidates: best.candidates,
  };
}

/** Share of reference boundaries (interior only) that have an automatic boundary within tolMi. */
export function boundaryMatch(autoMi, refMi, tolMi = 0.1) {
  const inner = refMi.slice(1, -1);
  const hits = inner.filter((r) => autoMi.some((x) => Math.abs(x - r) <= tolMi + 1e-9));
  return { share: hits.length / inner.length, hits: hits.length, of: inner.length };
}
