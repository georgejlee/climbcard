// The planner: course + sections + rider -> pacing table, reserve curve, three day types,
// checks and the plan choice (smooth, cushioned, optimum). Pure function: JSON in, JSON out.

import { makeEvaluator } from './evaluator.js';
import { planDay, planSmooth, solveDP, powerGrids, bodyNP } from './optimizer.js';
import { chooseChecks, floorsFromChecks, lowRiderReserveAtChecks } from './checks.js';
import {
  physicsOf,
  dayCeilings,
  val,
  longCeiling,
  kickCap,
  hrTriggers,
  EVEN_PACING_S,
} from '../rider.js';
import { MI } from '../course/sections.js';
import { interp } from '../course/build.js';
import { strategySummary } from './summary.js';

export const ENGINE_VERSION = '0.0.3';
/**
 * Simplicity rule: prefer a simpler plan within max(SIMPLICITY_MIN_S, SIMPLICITY_FRAC × optimum
 * time).
 */
export const SIMPLICITY_MIN_S = 15;
export const SIMPLICITY_FRAC = 0.01;

/** Display range for a target: 240 -> "235–245", 242 -> "240–245" (5 W steps). */
export function targetRange(P) {
  const lo = Math.max(0, 5 * Math.floor((P - 2) / 5));
  const hi = 5 * Math.ceil((P + 2) / 5);
  return [lo, hi];
}

/**
 * @param {object} course    from buildCourse (optionally scaleCourse)
 * @param {object[]} sections from typedSections
 * @param {object} rider     profile (see examples/rider.json and docs/rider-profile.md)
 * @param {{mode?:'steady'|'dynamic', tempC?:number, capKmh?:number, binMi?:number,
 *          massStart?:boolean, kickOverCP?:number, simplicity?:boolean, physics?:object}} env
 *
 * The day range comes from the rider's ceiling fits; efforts over 40 minutes
 * hold the body's NP to the long-effort ceiling from the power curve; climbs over an hour are paced
 * evenly; the kick is capped by short-duration bests; each check carries heart-rate triggers.
 */
export function makePlan(course, sections, rider, env = {}) {
  const mode = env.mode ?? 'dynamic';
  const tempC = env.tempC ?? 15;
  const capKmh = env.capKmh ?? val(rider.descentCapKmh?.twisty) ?? 40;
  const phys = physicsOf(rider, env.physics ?? {});
  const Wp = val(rider.WpJ);
  const ceilings = dayCeilings(rider, tempC);
  const ev = makeEvaluator(course, sections, phys, {
    mode,
    tempC,
    capMs: capKmh / 3.6,
    binM: mode === 'steady' ? (env.binMi ?? 0.05) * MI : undefined,
  });
  const K = sections.length;
  const kickOver = env.kickOverCP ?? val(rider.kickOverCP) ?? 60;
  const hasKick = sections[K - 1].cls === 'finish';
  // Reserve kept for the finish: kickOver W above CP for its duration, but never more than half the
  // reserve (a long finish section would otherwise need more than a full tank).
  const kickFloor = (CP) =>
    hasKick ? Math.min(kickOver * ev.sectionTime(K - 1, CP + kickOver), 0.5 * Wp) : 0;
  const bodyEnd = hasKick ? K - 1 : K;
  // The effort's length at the normal ceiling, before any planning: it decides whether the
  // long-effort ceiling, even pacing and the long-effort kick cap apply.
  const estS = sections.reduce((a, _, k) => a + ev.sectionTime(k, ceilings.normal), 0);
  const long = estS > EVEN_PACING_S;
  const longAt = (CP, T) => longCeiling(rider, CP, ceilings.centre, T);
  const capOpts = (CP) => ({ npCap: (T) => longAt(CP, T)?.np ?? null, bodyEnd, even: long });
  const dayOf = (CP) => {
    const kc = hasKick
      ? kickCap(rider, {
          kickDurS: ev.sectionTime(K - 1, CP + kickOver),
          longNP: longAt(CP, estS)?.np ?? null,
          effortS: estS,
          kickOver,
        })
      : null;
    return { CP, Wp, kickCap: kc ?? undefined };
  };

  // 1. Normal day: optimum, then checks and the low-day floor, then the cushioned and smooth plans.
  const N = dayOf(ceilings.normal);
  const baseFloors = () => {
    const f = new Array(K + 1).fill(0);
    if (hasKick) f[K - 1] = kickFloor(N.CP);
    return f;
  };
  if (mode === 'dynamic') {
    // Enter each section at the speed a sensible plan gives, then plan for real (appendix A.5).
    const first = planSmooth(ev, sections, N, { floors: baseFloors(), ...capOpts(N.CP) });
    if (first) ev.rebase(first.powers);
  }
  const kickN = kickFloor(N.CP);
  const dpOpts = { ...capOpts(N.CP), even: false };
  const optimum = planDay(ev, sections, N, { floors: baseFloors(), ...dpOpts });
  if (!optimum)
    throw new Error(
      `No plan keeps the reserve above zero at a ${N.CP} W ceiling with W′ ${Wp} J. ` +
        "Check the rider's numbers and the sections.",
    );
  const checks = chooseChecks(sections, optimum.run, N, { massStart: env.massStart });
  const floorsFor = (run) => floorsFromChecks(run, checks, ceilings.normal, ceilings.low, kickN);
  // Floors depend on the plan's own time above the low CP, so size them twice.
  let floors = floorsFor(optimum.run);
  let cushioned = planDay(ev, sections, N, { floors, ...dpOpts });
  if (cushioned) {
    const f2 = floorsFor(cushioned.run);
    const c2 = planDay(ev, sections, N, { floors: f2, ...dpOpts });
    if (c2) [cushioned, floors] = [c2, f2];
  }
  // The hand method's shape: more power where slow, less where fast, reserve drawn down to the
  // kick.
  const smooth = planSmooth(ev, sections, N, { floors, ...capOpts(N.CP), even: false });
  // Climbs over an hour: one target for every climbing section (design §4.4).
  const even = long ? planSmooth(ev, sections, N, { floors, ...capOpts(N.CP) }) : null;

  // 2. Verify the floor: a low-CP rider on the normal targets must reach each check with a
  // feasible plan.
  const verify = (p) => {
    if (!p) return false;
    const atChecks = lowRiderReserveAtChecks(p.run, checks, ceilings.low, Wp);
    const L = dayOf(ceilings.low);
    const grids = powerGrids(sections, ev, L);
    return atChecks.every(
      (c) =>
        c.min >= 0 &&
        solveDP(ev, grids, L, {
          from: c.boundary,
          w0: c.reserve,
          floors: lowFloors(K, kickFloor(L.CP)),
        }) !== null,
    );
  };
  const lowFloors = (n, kick) => {
    const f = new Array(n + 1).fill(0);
    if (hasKick) f[n - 1] = kick;
    return f;
  };

  // 3. Simplicity rule: simplest plan within max(15 s, 1%) of the optimum that passes the floor
  // check.
  // The limit is wide enough that the smooth (hand-method) plan wins when the
  // faster plans only gain by draining the reserve before dips and leaning on the refill model.
  // Otherwise (or with simplicity off) the fastest plan that passes; if none passes, say so.
  const tol = Math.max(SIMPLICITY_MIN_S, SIMPLICITY_FRAC * optimum.run.total);
  const families = [
    ...(long ? [{ name: 'even', plan: even }] : []),
    { name: 'smooth', plan: smooth },
    { name: 'cushioned', plan: cushioned },
    { name: 'optimum', plan: optimum },
  ].map((f) => ({ ...f, passesFloor: verify(f.plan), time: f.plan?.run.total ?? Infinity }));
  const passing = families.filter((f) => f.plan && f.passesFloor);
  let chosen =
    env.simplicity === false ? null : passing.find((f) => f.time <= optimum.run.total + tol);
  chosen ??= [...passing].sort((a, b) => a.time - b.time)[0];
  let warning = null;
  if (!chosen) {
    chosen = families.find((f) => f.name === 'cushioned' && f.plan) ?? families[2];
    warning =
      `No plan passes the low-day check: a ${ceilings.low} W day on these targets can run out of ` +
      'reserve before a check. Treat the targets as a good-day plan.';
  }

  // 4. Low and good days. Smooth keeps its shape; the DP families plan with the kick floor only
  // (the low-day cushion protects the normal-day plan, so the low-day plan itself needs none).
  const plansFor = (CP) => {
    const D = dayOf(CP);
    const kf = kickFloor(CP);
    const f = new Array(K + 1).fill(0);
    if (hasKick) f[K - 1] = kf;
    const o = { floors: f, ...capOpts(CP) };
    if (chosen.name === 'even')
      return planSmooth(ev, sections, D, o) ?? planDay(ev, sections, D, { ...o, even: false });
    if (chosen.name === 'smooth')
      return (
        planSmooth(ev, sections, D, { ...o, even: false }) ??
        planDay(ev, sections, D, { ...o, even: false })
      );
    return planDay(ev, sections, D, { ...o, even: false });
  };
  const low = plansFor(ceilings.low);
  const good = plansFor(ceilings.good);
  const normal = chosen.plan;

  // 5. What to do at each check on a low or good day: re-plan from there with that day's ceiling.
  // When the long-effort ceiling holds the plan, the reserve isn't what limits it, so the answer is
  // simply that day's line from here on. Each check also carries its heart-rate triggers.
  const capped = normal.npCeiling != null;
  const checkOut = checks.map((c) => {
    const at = normal.run.secs[c.boundary - 1];
    const out = {
      ...c,
      atMi: course.s[sections[c.boundary].a] / MI,
      section: sections[c.boundary].name,
      lapNP: at.lapNP,
      lapTime: at.lap,
    };
    out.remainingS = normal.run.total - at.lap;
    out.hr = hrTriggers(rider, at.lap, out.remainingS);
    for (const [key, CP] of [
      ['ifLow', ceilings.low],
      ['ifGood', ceilings.good],
    ]) {
      if (capped) {
        const line = key === 'ifLow' ? low : good;
        out[key] = line
          ? line.powers
              .slice(c.boundary)
              .map((P, i) => ({ section: sections[c.boundary + i].name, P }))
          : null;
        continue;
      }
      const D = dayOf(CP);
      const w0 = lowRiderReserveAtChecks(normal.run, [c], CP, Wp)[0].reserve;
      const f = lowFloors(K, kickFloor(CP));
      const grids = powerGrids(sections, ev, D);
      const o2 = { from: c.boundary, w0: Math.min(Wp, w0), floors: f };
      const sol =
        chosen.name === 'smooth'
          ? (planSmooth(ev, sections, D, { ...o2, grids }) ?? solveDP(ev, grids, D, o2))
          : solveDP(ev, grids, D, o2);
      out[key] = sol
        ? sol.powers.map((P, i) => ({ section: sections[c.boundary + i].name, P }))
        : null;
    }
    return out;
  });

  // 6. Reserve curve every 0.05 mi for the profile chart.
  const run = normal.run;
  const curve = [];
  for (let x = 0; x <= course.length + 1e-6; x += 0.05 * MI) {
    curve.push({
      mi: Math.round((x / MI) * 100) / 100,
      kJ: interp(run.pointS, run.reserveAtPoint, x) / 1000,
      elevFt: interp(course.s, course.z, x) / 0.3048,
    });
  }

  const sectionsOut = sections.map((s, k) => ({
    name: s.name,
    cls: s.cls,
    fromMi: course.s[s.a] / MI,
    toMi: course.s[s.b] / MI,
    meanGrade: s.meanGrade,
    steepGrade: s.steepGrade,
    steepAtMi: s.steepAtM / MI,
    target: {
      low: low?.powers[k] ?? null,
      normal: normal.powers[k],
      good: good?.powers[k] ?? null,
    },
    range: targetRange(normal.powers[k]),
    cap: normal.grids[k][normal.grids[k].length - 1],
    lap: run.secs[k].lap,
    time: run.secs[k].time,
    reserveEndKJ: run.secs[k].reserveEnd / 1000,
    lapNP: run.secs[k].lapNP,
    speedKmh: run.secs[k].speedKmh,
  }));

  const summary = (p, CP) =>
    p
      ? {
          CP,
          time: p.run.total,
          ap: p.run.ap,
          np: p.run.np,
          bodyNp: bodyNP(p.run, bodyEnd),
          kJ: p.run.kJ,
          minReserveKJ: p.run.minReserve / 1000,
          endReserveKJ: p.run.secs[K - 1].reserveEnd / 1000,
          npCeiling: p.npCeiling,
          kickCap: dayOf(CP).kickCap ?? null,
        }
      : null;
  const lc = longAt(ceilings.normal, run.total);

  const plan = {
    engine: ENGINE_VERSION,
    course: {
      name: course.name,
      lengthMi: course.length / MI,
      gainFt: course.gain / 0.3048,
      source: course.source,
      distScale: course.distScale ?? 1,
      flags: course.flags,
    },
    env: {
      mode,
      tempC,
      capKmh,
      phys,
      Wp,
      heatCut: ceilings.heatCut,
      kickOverCP: hasKick ? kickOver : null,
      ceilings: {
        from: ceilings.from,
        centre: ceilings.centre,
        halfWidth: ceilings.halfWidth,
        fits: ceilings.fits,
      },
      long: {
        estS,
        even: long,
        from: lc?.from ?? null,
        normalNP: lc?.np ?? null,
        fadePct: val(rider.longEffort?.fadePct) ?? 0,
      },
      lthr: val(rider.lthr) ?? null,
      units: env.units ?? rider.units ?? 'imperial',
    },
    days: {
      low: summary(low, ceilings.low),
      normal: summary(normal, ceilings.normal),
      good: summary(good, ceilings.good),
    },
    chosen: chosen.name,
    warning,
    families: families.map((f) => ({
      name: f.name,
      time: f.time,
      passesFloor: f.passesFloor,
      powers: f.plan?.powers ?? null,
      reserveKJ: f.plan?.run.secs.map((s) => s.reserveEnd / 1000) ?? null,
    })),
    floorsKJ: floors.map((f) => f / 1000),
    sections: sectionsOut,
    checks: checkOut,
    finish: hasKick
      ? {
          fromMi: sectionsOut[K - 1].fromMi,
          P: normal.powers[K - 1],
          durS: run.secs[K - 1].time,
          reserveKJ: (K >= 2 ? run.secs[K - 2].reserveEnd : Wp) / 1000,
          cap: dayOf(ceilings.normal).kickCap ?? null,
          leftKJ: run.secs[K - 1].reserveEnd / 1000,
        }
      : null,
    reserveCurve: curve,
    energyShare: {
      gravity: run.energy.gravity / run.energy.pedal,
      rolling: run.energy.rolling / run.energy.pedal,
      air: run.energy.air / run.energy.pedal,
    },
  };
  // The plan in a few sentences, as the race cards open (summary.js).
  plan.strategy = strategySummary(plan);
  return plan;
}
