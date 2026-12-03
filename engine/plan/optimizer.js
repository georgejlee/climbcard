// Pacing optimizer: minimize time subject to the reserve staying above a floor, section caps, and a
// finish that empties the reserve (or keeps a sprint's worth). Design §6.3, appendix A.5.
//
// Dynamic program over sections and reserve levels. Within a section the power is constant, so the
// reserve moves monotonically and checking it at section ends is enough.
//
// Names used here (docs/appendix-a-model.md, A.5):
//   P        a section's power, W; CP the day's ceiling, W; Wp W′, the reserve's size, J
//   K, k     number of sections, and a section's index; boundary k is the start of section k
//   w        reserve left, J; wi its index on the reserve grid, dw the grid step (J), nW the size
//   J        the cost-to-go table: J[wi] = least (weighted) time from here to the line
//   g        index into a section's power grid; t a section's time at that power, s
//   floors   floors[j] = least reserve allowed at boundary j; wEnd at the line; w0 at the start
//   mu       μ, the long-effort weight on (P / npRef)⁴; npRef is NP_ref
//   T        the plan's total time, s (npCap(T) is the long-effort NP ceiling for it)
//   bodyEnd  sections before it are the body (all but a finish), whose NP the ceiling holds

import { updateReserve } from '../model/reserve.js';
import { CLIMBING } from '../course/sections.js';

/** Allowance above CP for a sustained section, by its duration (A.5 starting values). */
export function allowance(durS) {
  if (durS <= 60) return 40;
  if (durS <= 240) return 30;
  if (durS <= 480) return 25;
  if (durS <= 1200) return 15;
  return 10;
}

/**
 * Long-effort ceiling on NP by the k rule (design §4.4). Plans take `npCap` (rider.longCeiling).
 */
export function npCeiling(CP, durS, k) {
  if (!k || durS <= 2400) return Infinity;
  return CP * (1 - k * Math.log(durS / 2400));
}

/**
 * NP of the sections before the finish, from section powers and times. The long-effort ceiling
 * applies to this, not to the kick: the kick is paid from the reserve and has its own cap.
 */
export function bodyNP(run, bodyEnd) {
  let a = 0;
  let t = 0;
  for (let k = 0; k < Math.min(bodyEnd, run.secs.length); k++) {
    const s = run.secs[k];
    a += s.P ** 4 * s.time;
    t += s.time;
  }
  return t > 0 ? (a / t) ** 0.25 : 0;
}

const capAt = (o, T) => {
  const c = o.npCap ? o.npCap(T) : null;
  return c == null ? Infinity : c;
};

/**
 * Power grid per section: from a floor to a cap, in `step` W.
 * Caps: the section's typed cap, else CP + allowance(duration at CP); the finish uses the kick cap.
 */
export function powerGrids(sections, ev, day, opts = {}) {
  const step = opts.step ?? 1;
  return sections.map((s, k) => {
    const dur = ev.sectionTime(k, day.CP);
    let hi;
    // Finish: whatever a full reserve allows, held to the kick cap (0.95 × best power for that
    // duration, and on efforts over an hour the long-effort ceiling plus the kick margin).
    if (s.cls === 'finish')
      hi = Math.min(day.kickCap ?? Infinity, day.CP + day.Wp / Math.max(20, dur));
    else
      hi = Math.min(
        s.cap ?? Infinity,
        s.capOverCP != null ? day.CP + s.capOverCP : Infinity,
        day.CP + allowance(dur),
      );
    const lo = CLIMBING.has(s.cls) || s.cls === 'finish' ? Math.round(day.CP * 0.6) : 0;
    const grid = [];
    for (let P = lo; P <= hi + 1e-9; P += step) grid.push(Math.round(P * 10) / 10);
    return grid;
  });
}

/**
 * Core DP.
 * @param {{sectionTime:(k:number,P:number)=>number}} ev
 * @param {number[][]} grids     allowed powers per section
 * @param {{CP:number, Wp:number}} day
 * @param {{floors?:number[], wEnd?:number, w0?:number, mu?:number, npRef?:number, dw?:number,
 *          from?:number, bodyEnd?:number}} o
 *        floors[j] = minimum reserve at boundary j (j = 1..K); from = first section to plan;
 *        the NP weight mu applies to sections before bodyEnd (default all: the finish is
 *        excluded by planDay).
 * @returns {{powers:number[], time:number}|null}
 */
export function solveDP(ev, grids, day, o = {}) {
  const K = grids.length;
  const from = o.from ?? 0;
  const dw = o.dw ?? 100;
  const nW = Math.floor(day.Wp / dw) + 1;
  const floors = o.floors ?? [];
  const wEnd = o.wEnd ?? 0;
  const mu = o.mu ?? 0;
  const npRef = o.npRef ?? day.CP;
  const bodyEnd = o.bodyEnd ?? K;
  let J = new Float64Array(nW).fill(Infinity);
  for (let wi = 0; wi < nW; wi++) if (wi * dw >= wEnd - 1e-6) J[wi] = 0;
  const choice = [];
  for (let k = K - 1; k >= from; k--) {
    const next = J;
    const cur = new Float64Array(nW).fill(Infinity);
    const ch = new Int32Array(nW).fill(-1);
    const floorEnd = k + 1 === K ? wEnd : (floors[k + 1] ?? 0);
    const grid = grids[k];
    const times = grid.map((P) => ev.sectionTime(k, P));
    for (let wi = 0; wi < nW; wi++) {
      const w = wi * dw;
      let best = Infinity;
      let arg = -1;
      for (let g = 0; g < grid.length; g++) {
        const P = grid[g];
        const t = times[g];
        let w2 = updateReserve(w, P, t, day.CP, day.Wp);
        if (w2 < floorEnd - 1e-6) continue;
        if (w2 > day.Wp) w2 = day.Wp;
        const j = Math.floor(w2 / dw + 1e-9); // round down: conservative
        const rest = next[Math.min(nW - 1, j)];
        if (rest === Infinity) continue;
        const cost = t * (1 + (k < bodyEnd ? mu : 0) * (P / npRef) ** 4) + rest;
        if (cost < best) {
          best = cost;
          arg = g;
        }
      }
      cur[wi] = best;
      ch[wi] = arg;
    }
    choice[k] = ch;
    J = cur;
  }
  let w = o.w0 ?? day.Wp;
  if (!(w >= 0)) return null; // already overdrawn: no plan from here
  const startIdx = Math.min(nW - 1, Math.floor(w / dw + 1e-9));
  if (J[startIdx] === Infinity) return null;
  const powers = [];
  let time = 0;
  for (let k = from; k < K; k++) {
    const wi = Math.min(nW - 1, Math.floor(w / dw + 1e-9));
    const g = choice[k][wi];
    if (g < 0) return null;
    const P = grids[k][g];
    const t = ev.sectionTime(k, P);
    powers.push(P);
    time += t;
    w = Math.min(day.Wp, updateReserve(w, P, t, day.CP, day.Wp));
  }
  return { powers, time };
}

/**
 * Coordinate descent in the full model: nudge each section ±step while time improves and limits
 * hold.
 */
export function refine(ev, powers, grids, day, o = {}) {
  const ok = (r) =>
    r.secs.every(
      (s, k) =>
        s.reserveEnd >= (k + 1 === r.secs.length ? (o.wEnd ?? 0) : (o.floors?.[k + 1] ?? 0)) - 1,
    ) &&
    (o.npMax == null || bodyNP(r, o.bodyEnd ?? r.secs.length) <= o.npMax + 0.5);
  let cur = powers.slice();
  let best = ev.run(cur, day.CP, day.Wp);
  if (!ok(best)) return { powers: cur, run: best, feasible: false };
  const step = o.step ?? 1;
  for (let pass = 0; pass < 6; pass++) {
    let improved = false;
    for (let k = 0; k < cur.length; k++) {
      for (const d of [step, -step]) {
        const P = cur[k] + d;
        const g = grids[k];
        if (P < g[0] || P > g[g.length - 1]) continue;
        const trial = cur.slice();
        trial[k] = P;
        const r = ev.run(trial, day.CP, day.Wp);
        if (ok(r) && r.total < best.total - 1e-6) {
          cur = trial;
          best = r;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return { powers: cur, run: best, feasible: true };
}

/**
 * Plan for one day: DP, then the long-effort NP ceiling by a Lagrange weight on P^4·t, then
 * refine. Returns null when no plan keeps the reserve above the floors.
 * @param {{grids?:number[][], floors?:number[], wEnd?:number, npCap?:(T:number)=>number|null,
 *          bodyEnd?:number, refine?:boolean}} o
 *        npCap(T): the long-effort NP ceiling for a predicted duration T, applied to the body's NP.
 */
export function planDay(ev, sections, day, o = {}) {
  const grids = o.grids ?? powerGrids(sections, ev, day, o);
  const bodyEnd = o.bodyEnd ?? sections.length;
  let sol = solveDP(ev, grids, day, o);
  if (!sol) return null;
  let r = ev.run(sol.powers, day.CP, day.Wp);
  let npMax = null;
  // The ceiling depends on the duration, which grows as the cap bites: repeat until they agree.
  for (let pass = 0; pass < 4; pass++) {
    const ceil = capAt(o, r.total);
    if (bodyNP(r, bodyEnd) <= ceil + 0.5) break;
    const under = (s) => s && bodyNP(ev.run(s.powers, day.CP, day.Wp), bodyEnd) <= ceil;
    npMax = ceil;
    let lo = 0;
    let hi = 1;
    while (hi < 1e4) {
      if (under(solveDP(ev, grids, day, { ...o, bodyEnd, mu: hi, npRef: ceil }))) break;
      hi *= 4;
    }
    for (let it = 0; it < 25; it++) {
      const mid = 0.5 * (lo + hi);
      if (under(solveDP(ev, grids, day, { ...o, bodyEnd, mu: mid, npRef: ceil }))) hi = mid;
      else lo = mid;
    }
    sol = solveDP(ev, grids, day, { ...o, bodyEnd, mu: hi, npRef: ceil });
    if (!sol) return null;
    r = ev.run(sol.powers, day.CP, day.Wp);
  }
  const ref =
    o.refine === false
      ? { powers: sol.powers, run: r, feasible: true }
      : refine(ev, sol.powers, grids, day, { ...o, bodyEnd, npMax });
  return { powers: ref.powers, run: ref.run, npCeiling: npMax, feasible: ref.feasible, grids };
}

/**
 * The hand method (appendix A.5): for a target NP, each section takes
 *   P_k = argmin_P  t_k(P) * (1 + mu * ((P/NP)^4 - 1))
 * with mu set by bisection so the body's NP hits the target. That puts more power where the rider
 * is slow and less where they are fast. Then search the highest NP whose reserve stays above the
 * floors, and give the finish whatever empties the reserve at the line.
 * `even: true` (climbs over an hour, design §4.4): every climbing section shares one target, the
 * time-weighted mean of what the hand method gives them; flats, dips and descents keep its shape.
 */
export function planSmooth(ev, sections, day, o = {}) {
  const K = sections.length;
  const from = o.from ?? 0;
  const hasKick = sections[K - 1].cls === 'finish';
  const body = hasKick ? K - 1 : K;
  const grids = o.grids ?? powerGrids(sections, ev, day, o);
  const floors = o.floors ?? [];
  const wEnd = o.wEnd ?? 0;
  const times = grids.map((g, k) => (k < from ? [] : g.map((P) => ev.sectionTime(k, P))));
  const allocate = (npT, mu) => {
    const out = [];
    for (let k = from; k < body; k++) {
      const g = grids[k];
      let best = 0;
      let bc = Infinity;
      for (let i = 0; i < g.length; i++) {
        const c = times[k][i] * (1 + mu * ((g[i] / npT) ** 4 - 1));
        if (c < bc) {
          bc = c;
          best = i;
        }
      }
      out.push(g[best]);
    }
    if (o.even) {
      const idx = out.map((_, i) => from + i).filter((k) => CLIMBING.has(sections[k].cls));
      if (idx.length > 1) {
        let a = 0;
        let t = 0;
        for (const k of idx) {
          const tk = ev.sectionTime(k, out[k - from]);
          a += out[k - from] * tk;
          t += tk;
        }
        const level = Math.round(a / t);
        for (const k of idx) {
          const g = grids[k];
          out[k - from] = Math.min(g[g.length - 1], Math.max(g[0], level));
        }
      }
    }
    return out;
  };
  const npOf = (ps) => {
    if (ps.length === 0) return 0;
    let a = 0;
    let t = 0;
    ps.forEach((P, i) => {
      const tk = ev.sectionTime(from + i, P);
      a += P ** 4 * tk;
      t += tk;
    });
    return (a / t) ** 0.25;
  };
  const bodyFor = (npT) => {
    let lo = 0;
    let hi = 1;
    while (npOf(allocate(npT, hi)) > npT && hi < 1e6) hi *= 2;
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi);
      if (npOf(allocate(npT, mid)) > npT) lo = mid;
      else hi = mid;
    }
    return allocate(npT, hi);
  };
  // Reserve check at section level, then the finish power that empties it.
  const finishWith = (ps) => {
    let w = o.w0 ?? day.Wp;
    for (let i = 0; i < ps.length; i++) {
      const k = from + i;
      w = Math.min(day.Wp, updateReserve(w, ps[i], ev.sectionTime(k, ps[i]), day.CP, day.Wp));
      if (w < (floors[k + 1] ?? 0) - 1e-6) return null;
    }
    if (!hasKick) return w >= wEnd - 1e-6 ? ps : null;
    const g = grids[K - 1];
    let pick = null;
    for (const P of g) {
      const w2 = updateReserve(w, P, ev.sectionTime(K - 1, P), day.CP, day.Wp);
      if (w2 >= wEnd - 1e-6) pick = P;
    }
    return pick === null ? null : [...ps, pick];
  };
  let lo = day.CP * 0.6;
  let hi = day.CP + 60;
  let best = null;
  for (let it = 0; it < 30; it++) {
    const mid = 0.5 * (lo + hi);
    const ps = finishWith(bodyFor(mid));
    if (ps) {
      best = ps;
      lo = mid;
    } else hi = mid;
  }
  if (!best) return null;
  if (from > 0) return { powers: best, run: null, npCeiling: null, feasible: true, grids };
  let run = ev.run(best, day.CP, day.Wp);
  let npMax = null;
  // The ceiling depends on the duration, which grows as the cap bites: repeat until they agree.
  for (let pass = 0; pass < 4; pass++) {
    const ceil = capAt(o, run.total);
    if (bodyNP(run, body) <= ceil + 0.5) break;
    npMax = ceil;
    let lo2 = day.CP * 0.6;
    let hi2 = ceil;
    for (let it = 0; it < 25; it++) {
      const mid = 0.5 * (lo2 + hi2);
      const ps = finishWith(bodyFor(mid));
      if (ps && bodyNP(ev.run(ps, day.CP, day.Wp), body) <= ceil) {
        best = ps;
        lo2 = mid;
      } else hi2 = mid;
    }
    run = ev.run(best, day.CP, day.Wp);
  }
  return { powers: best, run, npCeiling: npMax, feasible: true, grids };
}
