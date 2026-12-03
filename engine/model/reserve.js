// Anaerobic reserve (W′bal), Skiba differential model in closed form per constant-power step.
// Design §6.2, appendix A.5.
//
//   above CP:  W <- W - (P - CP)*dt
//   below CP:  W <- W' - (W' - W)*exp(-k*(CP - P)*dt / W')
//
// Names used here (docs/appendix-a-model.md, A.5):
//   P    power, W
//   CP   the day's ceiling (critical power), W
//   Wp   W′, the reserve's size, J
//   w    reserve left, J (W in the formulas above); w0 at the start, minW the lowest
//   dt   step length, s
//   k    recovery rate factor in the exponent (1 = the Skiba model)

/** Reserve after riding power P for dt seconds, starting from w (J). */
export function updateReserve(w, P, dt, CP, Wp, k = 1) {
  if (P > CP) return w - (P - CP) * dt;
  return Wp - (Wp - w) * Math.exp((-k * (CP - P) * dt) / Wp);
}

/**
 * Reserve after each step of a power series.
 * @param {number[]} power  W per step
 * @param {number[]|number} dt  seconds per step (or one value for 1 Hz data)
 * @returns {number[]} reserve after each step (J); same length as power
 */
export function reserveSeries(power, dt, CP, Wp, w0 = Wp, k = 1) {
  const out = new Array(power.length);
  let w = w0;
  for (let i = 0; i < power.length; i++) {
    w = updateReserve(w, power[i], Array.isArray(dt) ? dt[i] : dt, CP, Wp, k);
    out[i] = w;
  }
  return out;
}

/**
 * The CP at which the reserve just touches zero at its lowest point: a floor on the rider's CP
 * that day (appendix A.3). Bisection on CP.
 */
export function cpFloor(power1Hz, Wp, k = 1) {
  const minW = (cp) => Math.min(...reserveSeries(power1Hz, 1, cp, Wp, Wp, k));
  let lo = 50;
  let hi = 600;
  if (minW(hi) < 0) return null;
  for (let it = 0; it < 50; it++) {
    const mid = 0.5 * (lo + hi);
    if (minW(mid) < 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}
