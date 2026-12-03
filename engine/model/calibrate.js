// Calibration from a ride the rider actually did (appendix A.3).

import { simulate } from './physics.js';

/**
 * Climbing scale kappa: the factor on gravity + rolling that makes the model ride the course in the
 * time the rider took, at the rider's own power. Bisection.
 * @returns {{kappa:number, modelAt1:number}}
 */
export function fitClimbingScale(course, power, actualTime, phys, simOpts) {
  const t = (k) => simulate(course, power, { ...phys, climbingScale: k }, simOpts).total;
  const modelAt1 = t(1);
  let lo = 0.85;
  let hi = 1.15;
  for (let it = 0; it < 40; it++) {
    const mid = 0.5 * (lo + hi);
    if (t(mid) > actualTime) hi = mid;
    else lo = mid;
  }
  return { kappa: 0.5 * (lo + hi), modelAt1 };
}
