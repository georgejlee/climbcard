// The plan in a few sentences, the way a race card opens: what sets the pace, the climbing target,
// how to ride the easier bits and the finish, how much reserve to keep and until where, and what
// the checks decide. Rules and templates only, no LLM (design §2, §7). For example:
//
//   "Ride the climbs at 250–260 W (255–265 on Steep, 245–255 on Ramp), ease to 115–215 W on the
//   dips and flatter stretches, and go all out from mile 3.85 (285+ W, about 55 s). Keep at least
//   7 kJ of your 19 kJ reserve until mile 3.00, then spend it all by the line. ..."

import { CLIMBING } from '../course/sections.js';
import { w5 } from '../format.js';
import { displayUnits } from '../units.js';

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const count = (n) => WORDS[n] ?? String(n);
const range = (lo, hi) => (lo === hi ? `${lo}` : `${lo}–${hi}`);
const spanOf = (secs) => [
  Math.min(...secs.map((s) => s.range[0])),
  Math.max(...secs.map((s) => s.range[1])),
];
const names = (secs) =>
  secs.length === 1
    ? secs[0].name
    : `${secs
        .slice(0, -1)
        .map((s) => s.name)
        .join(', ')} and ${secs.at(-1).name}`;
const joinClauses = (xs) =>
  xs.length <= 1
    ? xs.join('')
    : xs.length === 2
      ? `${xs[0]} and ${xs[1]}`
      : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`;
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const timeWeighted = (secs, f) =>
  secs.reduce((a, s) => a + f(s) * s.time, 0) / secs.reduce((a, s) => a + s.time, 0);

/** 2770 s -> "45 minutes"; 3700 -> "an hour"; 5768 -> "1½ hours". */
export function durationWords(s) {
  const m = s / 60;
  if (m < 55) return `${Math.max(5, Math.round(m / 5) * 5)} minutes`;
  if (m < 68) return 'an hour';
  const q = Math.round(m / 15);
  const h = Math.floor(q / 4);
  const frac = ['', '¼', '½', '¾'][q % 4];
  return `${h}${frac} hour${h === 1 && !frac ? '' : 's'}`;
}

/** 55 s -> "55 s"; 59 s -> "1 min"; 100 s -> "1:40". */
const shortDur = (s) => {
  if (s < 57.5) return `${Math.max(5, Math.round(s / 5) * 5)} s`;
  if (s < 75) return '1 min';
  const r = Math.round(s / 10) * 10;
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
};

/** The noun for one easier section, by its class. */
const NOUN = {
  dip: 'dip',
  flat: 'flat',
  'false flat': 'false flat',
  bench: 'easier stretch',
  descent: 'descent',
};

/**
 * How to ride the climbs: one range when they're close, else the longest climb's range with the
 * ones that differ by 5 W or more named (two at most each way).
 */
function climbClause(climbs) {
  const long = climbs.filter((s) => s.time >= 60);
  const C = long.length ? long : climbs;
  const [lo, hi] = spanOf(C);
  if (C.length === 1) return { text: `ride the climb at ${range(lo, hi)} W`, lo };
  if (hi - lo <= 10) return { text: `ride every climb at ${range(lo, hi)} W`, lo };
  if (hi - lo <= 15) return { text: `ride the climbs at ${range(lo, hi)} W`, lo };
  const main = C.reduce((a, s) => (s.time > a.time ? s : a));
  const harder = C.filter((s) => s !== main && s.range[1] >= main.range[1] + 5).sort(
    (a, b) => b.target.normal - a.target.normal,
  );
  const easier = C.filter((s) => s !== main && s.range[0] <= main.range[0] - 5).sort(
    (a, b) => a.target.normal - b.target.normal,
  );
  const others = C.length - 1;
  const part = (xs, word) => {
    if (!xs.length) return null;
    const [a, b] = spanOf(xs);
    const who =
      xs.length <= 2
        ? names(xs)
        : xs.length === others
          ? 'the other climbs'
          : `the ${count(xs.length)} ${word}`;
    return `${range(a, b)} on ${who}`;
  };
  const extra = [part(harder, 'steeper pitches'), part(easier, 'easier climbs')].filter(Boolean);
  const named = extra.length ? ` (${extra.join(', ')})` : '';
  return {
    text: `ride the climbs at ${range(main.range[0], main.range[1])} W${named}`,
    lo: main.range[0],
  };
}

/** How to ride the downhill bits: coasting, soft-pedalling or a range. */
function downClause(down, U) {
  if (!down.length) return null;
  const where =
    down.length === 1
      ? `the ${NOUN[down[0].cls] ?? 'descent'} at ${U.at(down[0].fromMi)}`
      : `the ${count(down.length)} descents`;
  const coast = down.filter((s) => s.range[1] <= 20);
  if (coast.length === down.length) return `coast ${where}`;
  if (coast.length) return `coast or soft-pedal ${where}`;
  const [lo, hi] = spanOf(down);
  return `${range(lo, hi)} W on ${where}`;
}

/** How to ride the flatter bits after the first climb. */
function easyClause(easy, U) {
  if (!easy.length) return null;
  const [lo, hi] = spanOf(easy);
  const dips = easy.filter((s) => s.cls === 'dip').length;
  let where;
  if (easy.length === 1) where = `the ${NOUN[easy[0].cls] ?? 'flat'} at ${U.at(easy[0].fromMi)}`;
  else if (dips === easy.length) where = `the ${count(dips)} dips`;
  else if (dips) where = 'the dips and flatter stretches';
  else where = `the ${count(easy.length)} flatter stretches`;
  return `ease to ${range(lo, hi)} W on ${where}`;
}

/**
 * Strategy summary for a plan made by makePlan(): an array of sentences.
 * @param {object} p  the plan object (sections, days, finish, checks, env)
 * @returns {string[]}
 */
export function strategySummary(p) {
  const secs = p.sections ?? [];
  const n = p.days?.normal;
  if (!secs.length || !n) return [];
  const U = displayUnits(p.env.units);
  const Wp = p.env.Wp / 1000;
  const K = secs.length;
  const fin = p.finish;
  const body = fin ? secs.slice(0, -1) : secs;
  let climbs = body.filter((s) => CLIMBING.has(s.cls));
  if (!climbs.length) climbs = body;
  const firstClimb = secs.indexOf(climbs[0]);
  const out = [];

  // Reserve before the finish: where the final spend starts and the lowest point up to it.
  const rs = (k) => (k === 0 ? Wp : secs[k - 1].reserveEndKJ);
  let f = K - 1;
  while (f > 0 && secs[f - 1].reserveEndKJ < rs(f - 1) - 0.2) f--;
  let minK = 0;
  for (let k = 1; k <= f; k++) if (rs(k) < rs(minK)) minK = k;
  const lowest = rs(minK);
  const capped = n.npCeiling != null;
  const unspent = fin ? fin.leftKJ : n.endReserveKJ;

  // 1. What sets the pace, on an effort long enough for the long-effort ceiling to hold it.
  if (capped) {
    const np = Math.round(n.npCeiling);
    const reserveIdle = lowest >= 0.6 * Wp;
    const notReserve = reserveIdle ? ', not by the short-term reserve' : '';
    out.push(
      `At about ${durationWords(n.time)}, the pace is set by what you can hold for that long ` +
        `(NP ${np} on a normal day)${notReserve}.`,
    );
  }

  // 2. How to ride it, start to finish.
  const cc = climbClause(climbs);
  // Downhill means a descent, or a stretch ridden at under 40% of the climbing power (a -1.8%
  // "flat").
  const isDown = (s) => s.cls === 'descent' || s.target.normal < 0.4 * cc.lo;
  const lead = secs.slice(0, Math.max(0, firstClimb)).filter((s) => !isDown(s));
  const after = body.slice(Math.max(0, firstClimb)).filter((s) => !climbs.includes(s));
  const down = after.filter(isDown);
  const easy = after.filter(
    (s) => !down.includes(s) && s.time >= 30 && s.target.normal < cc.lo - 20,
  );
  const clauses = [];
  if (lead.length) {
    const L = lead.filter((s) => s.time >= 60);
    const [a, b] = spanOf(L.length ? L : lead);
    clauses.push(`start at ${range(a, b)} W to ${U.at(secs[firstClimb].fromMi)}`);
  }
  clauses.push(cc.text);
  const ez = easyClause(easy, U);
  if (ez) clauses.push(ez);
  const dn = downClause(down, U);
  if (dn) clauses.push(dn);
  if (fin) {
    const P = w5(fin.P) - 5;
    // "Lift to" when the finish is held to the long-effort line; a cap at 95% of a short best is
    // all out.
    const held = fin.cap != null && fin.P >= fin.cap - 1 && (capped || n.time > 3600);
    const lenMi = p.course.lengthMi - fin.fromMi;
    clauses.push(
      held
        ? `lift to ${P}+ W for the last ${U.len(lenMi)} (about ${shortDur(fin.durS)})`
        : `go all out from ${U.at(fin.fromMi)} (${P}+ W, about ${shortDur(fin.durS)})`,
    );
  }
  out.push(`${cap1(joinClauses(clauses))}.`);
  if (p.env.heatCut > 0) {
    const cut = +(p.env.heatCut * 100).toFixed(1);
    out.push(`The targets are ${cut}% lower for the heat (${p.env.tempC} °C).`);
  }

  // 3. The reserve: "Keep at least 7 kJ ... until mile 3.00".
  const W = Math.round(Wp);
  if (lowest < 3) {
    const refill = fin && fin.reserveKJ - lowest >= 2 && minK < K - 1;
    const refills = refill
      ? '; the easier riding after that refills it to about ' +
        `${Math.round(fin.reserveKJ)} kJ for the finish`
      : '';
    out.push(
      `The targets run your ${W} kJ reserve down to about ${Math.round(lowest)} kJ by ` +
        `${U.at(secs[minK - 1].toMi)}, so don't ride over them before then${refills}.`,
    );
  } else if (capped && unspent > 2) {
    if (lowest < 0.6 * Wp) {
      const low = secs[minK - 1];
      out.push(
        `Your reserve is lowest after ${low.name} at ${U.at(low.toMi)}: ` +
          `about ${Math.round(lowest)} kJ of ${W}.`,
      );
    }
  } else if (f === 0) {
    if (unspent <= 2) out.push(`Spend your ${W} kJ reserve steadily from the start to the line.`);
  } else if (f === K - 1 && fin) {
    out.push(
      `You reach the finish at ${U.at(fin.fromMi)} with about ${Math.round(fin.reserveKJ)} kJ ` +
        `of your ${W} kJ reserve to spend.`,
    );
  } else {
    const spend = unspent <= 2 ? 'it all by the line' : 'what the finish allows';
    out.push(
      `Keep at least ${Math.floor(lowest)} kJ of your ${W} kJ reserve until ` +
        `${U.at(secs[f].fromMi)}, then spend ${spend}.`,
    );
  }

  // 4. What the checks decide.
  const checks = p.checks ?? [];
  if (checks.length) {
    const hr = checks.every((c) => c.hr);
    const at = checks.map(
      (c) => `${U.at(c.atMi)} (about ${Math.max(1, Math.round(c.lapTime / 60))} min in)`,
    );
    const low = w5(timeWeighted(climbs, (s) => s.target.low));
    const good = w5(timeWeighted(climbs, (s) => s.target.good));
    const verb = checks.length === 1 ? 'tells' : 'tell';
    const what =
      `${verb} you whether to drop to the low line (about ${low} W on the climbs) ` +
      `or step up to the good line (about ${good})`;
    const kind = hr ? 'heart-rate check' : 'check';
    out.push(
      checks.length === 1
        ? `A ${kind} at ${at[0]} ${what}.`
        : `${cap1(count(checks.length))} ${kind}s, at ${joinClauses(at)}, ${what}.`,
    );
  } else if (n.time < 720) {
    out.push('No checks: it is short enough to ride as written.');
  }
  return out;
}
