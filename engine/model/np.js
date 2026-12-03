// Normalized power and 1 Hz resampling.

/** Expand per-step power with durations into a 1 Hz series (time-weighted, carries remainders). */
export function to1Hz(power, dt) {
  const out = [];
  let acc = 0;
  let accE = 0;
  for (let i = 0; i < power.length; i++) {
    let left = dt[i];
    while (left > 0) {
      const take = Math.min(left, 1 - acc);
      accE += power[i] * take;
      acc += take;
      left -= take;
      if (acc >= 1 - 1e-9) {
        out.push(accE);
        acc = 0;
        accE = 0;
      }
    }
  }
  if (acc > 0.5) out.push(accE / acc);
  return out;
}

/** NP = (mean of the 30 s rolling average to the 4th power)^(1/4). */
export function normalizedPower(p1Hz) {
  if (p1Hz.length === 0) return 0;
  if (p1Hz.length < 30) return p1Hz.reduce((a, b) => a + b, 0) / p1Hz.length;
  let sum = 0;
  for (let i = 0; i < 30; i++) sum += p1Hz[i];
  let acc = 0;
  let n = 0;
  for (let i = 29; i < p1Hz.length; i++) {
    if (i > 29) sum += p1Hz[i] - p1Hz[i - 30];
    acc += (sum / 30) ** 4;
    n++;
  }
  return (acc / n) ** 0.25;
}

export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
