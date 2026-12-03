// Rider profile helpers. Each parameter may be a plain number or {value, source, confidence, date,
// pinned} (design section 4). The engine only reads values; the provenance travels with the plan.

import { curveAt } from './model/curve.js';

export const val = (x) => (x !== null && typeof x === 'object' && 'value' in x ? x.value : x);

/** Total mass and physics parameters for the model. */
export function physicsOf(rider, over = {}) {
  const mass = over.mass ?? val(rider.totalMassKg) ?? val(rider.massKg) + val(rider.bikeKitKg);
  return {
    mass,
    CdA: over.CdA ?? val(rider.CdA),
    Crr: over.Crr ?? val(rider.Crr),
    eta: over.eta ?? val(rider.eta),
  };
}

/** Heat derate h(T) (design §4.3, appendix A.3): 0 up to T0, then k1 per °C. */
export function heatDerate(rider, tempC) {
  const h = rider.heat ?? {};
  const T0 = val(h.T0) ?? 15;
  const k1 = val(h.k1) ?? 0.005;
  const factor = val(h.acclimated) ? 0.5 : 1;
  return tempC <= T0 ? 0 : factor * k1 * (tempC - T0);
}

const DAY = 86400000;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
};

/**
 * The ceiling fits the range is built from: `cp.fits` entries not marked use:false, dated within
 * `cp.range.recentDays` (default 120) of the newest one.
 */
export function recentFits(rider) {
  const cp = rider.cp ?? {};
  const days = cp.range?.recentDays ?? 120;
  const fits = (cp.fits ?? []).filter((f) => f.use !== false && Number.isFinite(f.cp));
  if (!fits.length) return [];
  const newest = Math.max(...fits.map((f) => Date.parse(f.date) || 0));
  return fits.filter((f) => newest - (Date.parse(f.date) || 0) <= days * DAY);
}

/**
 * Low / normal / good ceilings for the day (design §4.2).
 * - From the rider's own ceiling fits when there are at least three recent ones: normal = their
 *   median, low and good = normal ∓ half their spread (at least `cp.range.minHalfWidth`, 5 W).
 *   The fits are not normalised for heat: the heat model is one ride (Calaveras), so the spread
 *   keeps every cause of a low day in it.
 * - Otherwise the Nov 15 rule: good = best recent fit, normal = good − 5 W, low = good − 10 W.
 * A value marked pinned in cp.low / cp.normal / cp.good wins either way. Then the heat cut.
 * `centre` is the normal ceiling before the heat cut: the long-effort ceiling scales from it.
 */
export function dayCeilings(rider, tempC) {
  const cp = rider.cp ?? {};
  const fits = recentFits(rider);
  let base;
  let from;
  let halfWidth = null;
  if (fits.length >= 3) {
    const xs = fits.map((f) => f.cp);
    const centre = Math.round(median(xs));
    halfWidth = Math.max(
      cp.range?.minHalfWidth ?? 5,
      Math.round((Math.max(...xs) - Math.min(...xs)) / 2),
    );
    base = { low: centre - halfWidth, normal: centre, good: centre + halfWidth };
    from = 'fits';
  } else {
    const good = val(cp.good);
    base = { low: val(cp.low) ?? good - 10, normal: val(cp.normal) ?? good - 5, good };
    from = 'good';
  }
  for (const k of ['low', 'normal', 'good']) if (cp[k]?.pinned) base[k] = val(cp[k]);
  const h = heatDerate(rider, tempC);
  const out = {};
  for (const k of Object.keys(base)) out[k] = Math.round(base[k] * (1 - h) * 10) / 10;
  return {
    ...out,
    heatCut: h,
    centre: base.normal,
    from,
    halfWidth,
    fits: fits.map((f) => ({ date: f.date, ride: f.ride, cp: f.cp })),
  };
}

/** Durations over this use the long-effort ceiling (40 min, design 6.3). */
export const LONG_EFFORT_S = 2400;
/** Climbs predicted to take longer than this are paced evenly (design §4.4). */
export const EVEN_PACING_S = 3600;

/**
 * Long-effort ceiling on NP for a predicted duration (design §4.4).
 * From the rider's best normalized power at that duration (powerCurve points with `np`), scaled by
 * the day's ceiling over the centre of the range, less the fade allowance. With no best at 40
 * minutes or longer, the k rule: CP × (1 − k·ln(T / 40 min)).
 * @returns {{np:number, from:'curve'|'k'}|null}  null under 40 minutes or with nothing to go on
 */
export function longCeiling(rider, CP, centre, durS) {
  if (!(durS > LONG_EFFORT_S)) return null;
  const pts = rider.powerCurve?.points ?? [];
  const hasLong = pts.some((p) => p.np != null && p.s >= LONG_EFFORT_S);
  if (hasLong) {
    const best = curveAt(pts, durS, 'np');
    if (best != null) {
      const fade = val(rider.longEffort?.fadePct) ?? 0;
      return { np: best * (CP / (centre || CP)) * (1 - fade), from: 'curve' };
    }
  }
  const k = val(rider.longEffortK);
  if (!k) return null;
  return { np: CP * (1 - k * Math.log(durS / LONG_EFFORT_S)), from: 'k' };
}

/**
 * Cap on the finish (appendix A.5): 0.95 × the rider's best average power for the kick's duration.
 * On an effort over an hour the reserve model overstates what's left at the end, so the kick is
 * also held to the long-effort ceiling plus the usual kick margin over it.
 * @returns {number|null}
 */
export function kickCap(rider, { kickDurS, longNP = null, effortS = 0, kickOver = 60 }) {
  let cap = Infinity;
  const best = curveAt(rider.powerCurve?.points ?? [], kickDurS, 'W');
  if (best != null) cap = 0.95 * best;
  if (longNP != null && effortS > EVEN_PACING_S) cap = Math.min(cap, longNP + kickOver);
  return Number.isFinite(cap) ? cap : null;
}

/**
 * Heart-rate triggers for a check (design §6.4). The low-day trigger falls the longer
 * the effort still has to run and is lower in the first minutes while heart rate is still rising:
 *   low  = LTHR + a − b·ln(minutes left / 20) − max(0, riseMin − minutes in)
 *   good = low − gap   (at or under it, on the targets, legs good)
 * The defaults were fitted to one rider's race cards; the profile's hrChecks overrides them.
 * @returns {{low:number, good:number}|null}
 */
export function hrTriggers(rider, elapsedS, remainingS) {
  const L = val(rider.lthr);
  if (!L || !(remainingS > 0)) return null;
  const h = rider.hrChecks ?? {};
  const a = val(h.a) ?? 2.5;
  const b = val(h.b) ?? 5;
  const gap = val(h.gap) ?? 5;
  const riseMin = val(h.riseMin) ?? 6;
  const low = L + a - b * Math.log(remainingS / 1200) - Math.max(0, riseMin - elapsedS / 60);
  return { low: Math.round(low), good: Math.round(low - gap) };
}
