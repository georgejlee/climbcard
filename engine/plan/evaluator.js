// Rides a set of section targets over a course and reports times, reserve and NP.
// The optimizer calls sectionTime() many times and run() for the full check.
//
// Names used here (docs/appendix-a-model.md, A.1 and A.5):
//   P, CP    power and the day's ceiling, W
//   Wp, w    W′ (the reserve's size) and reserve left, J; minW the lowest
//   k        a section's index; [a, b] its first and last point on the course the model rides
//   s, z     the course points' positions and elevations, m; n their number
//   rho, v   air density (kg/m³) and speed (m/s); t time, s
//   pieceP   power on each piece (point i to i + 1); p1 the same at 1 Hz
//   ap, np   average and normalized power, W

import { simulate, steadySpeed, airDensity } from '../model/physics.js';
import { updateReserve } from '../model/reserve.js';
import { to1Hz, normalizedPower, mean } from '../model/np.js';
import { interp } from '../course/build.js';

/**
 * The course the model actually rides. In 'steady' mode the hand-run models used 0.05 mi bins with
 * one grade each; bins here never cross a section boundary. In 'dynamic' mode it is the 10 m
 * course.
 */
export function evalCourse(course, sections, { mode, binM }) {
  if (mode !== 'steady' || !binM) {
    return { course, secRange: sections.map((s) => [s.a, s.b]) };
  }
  const s = [0];
  const secRange = [];
  for (const sec of sections) {
    const x0 = course.s[sec.a];
    const x1 = course.s[sec.b];
    const n = Math.max(1, Math.round((x1 - x0) / binM));
    const a = s.length - 1;
    for (let k = 1; k <= n; k++) s.push(x0 + ((x1 - x0) * k) / n);
    secRange.push([a, s.length - 1]);
  }
  const z = s.map((x) => interp(course.s, course.z, x));
  const grade = [];
  for (let i = 0; i < s.length - 1; i++) grade.push((z[i + 1] - z[i]) / (s[i + 1] - s[i]));
  return { course: { ...course, s, z, grade, lat: null, lon: null }, secRange };
}

/**
 * @param {object} course    from buildCourse
 * @param {object[]} sections from typedSections
 * @param {import('../model/physics.js').RiderPhysics} phys
 * @param {{mode:'steady'|'dynamic', tempC:number, capMs:number|number[], binM?:number}} env
 */
export function makeEvaluator(course, sections, phys, env) {
  const ec = evalCourse(course, sections, env);
  const c = ec.course;
  const cap = Array.isArray(env.capMs) ? env.capMs.slice() : env.capMs;
  const capAt = (i) => (Array.isArray(cap) ? interp(course.s, cap, c.s[i]) : cap);
  const caps = c.s.map((_, i) => capAt(i));
  let cache = sections.map(() => new Map());
  // Dynamic mode: each section is entered at a reference speed that does not depend on the trial
  // power (appendix A.5), taken from a full run of reference powers. rebase() updates it.
  let entry = null;
  function rebase(powers) {
    const n = c.s.length;
    const pieceP = new Array(n - 1);
    ec.secRange.forEach(([a, b], k) => {
      for (let i = a; i < b; i++) pieceP[i] = powers[k];
    });
    const sim = simulate(c, pieceP, phys, { mode: 'dynamic', tempC: env.tempC, cap: caps });
    entry = ec.secRange.map(([a]) => sim.v[a]);
    cache = sections.map(() => new Map());
  }
  if (env.mode !== 'steady') rebase(sections.map(() => env.refPower ?? 220));

  /** Seconds to ride section k at constant power P. */
  function sectionTime(k, P) {
    const hit = cache[k].get(P);
    if (hit !== undefined) return hit;
    const [a, b] = ec.secRange[k];
    let t = 0;
    if (env.mode === 'steady') {
      for (let i = a; i < b; i++) {
        const rho = airDensity(0.5 * (c.z[i] + c.z[i + 1]), env.tempC);
        const v = Math.min(steadySpeed(P, c.grade[i], phys, rho), caps[i], caps[i + 1]);
        t += (c.s[i + 1] - c.s[i]) / v;
      }
    } else {
      const sub = {
        s: c.s.slice(a, b + 1),
        z: c.z.slice(a, b + 1),
        grade: c.grade.slice(a, b),
      };
      t = simulate(sub, new Array(b - a).fill(P), phys, {
        mode: 'dynamic',
        tempC: env.tempC,
        cap: caps.slice(a, b + 1),
        v0: entry[k],
      }).total;
    }
    cache[k].set(P, t);
    return t;
  }

  /** Full ride of section targets. Reserve uses CP and W′ of the day given. */
  function run(powers, CP, Wp) {
    const n = c.s.length;
    const pieceP = new Array(n - 1);
    ec.secRange.forEach(([a, b], k) => {
      for (let i = a; i < b; i++) pieceP[i] = powers[k];
    });
    const sim = simulate(c, pieceP, phys, { mode: env.mode, tempC: env.tempC, cap: caps });
    const reserveAtPoint = new Array(n);
    let w = Wp;
    reserveAtPoint[0] = w;
    let minW = w;
    for (let i = 0; i < n - 1; i++) {
      w = updateReserve(w, pieceP[i], sim.dt[i], CP, Wp);
      reserveAtPoint[i + 1] = w;
      if (w < minW) minW = w;
    }
    const p1 = to1Hz(pieceP, sim.dt);
    const secs = ec.secRange.map(([a, b], k) => {
      const lapP = to1Hz(pieceP.slice(0, b), sim.dt.slice(0, b));
      return {
        P: powers[k],
        time: sim.t[b] - sim.t[a],
        lap: sim.t[b],
        reserveEnd: reserveAtPoint[b],
        lapNP: normalizedPower(lapP),
        speedKmh: ((c.s[b] - c.s[a]) / (sim.t[b] - sim.t[a])) * 3.6,
      };
    });
    return {
      total: sim.total,
      secs,
      ap: mean(p1),
      np: normalizedPower(p1),
      kJ: (mean(p1) * sim.total) / 1000,
      minReserve: minW,
      reserveAtPoint,
      pointS: c.s,
      pointT: sim.t,
      energy: sim.energy,
      p1,
    };
  }

  return { sectionTime, run, rebase, evalCourse: ec, mode: env.mode };
}
