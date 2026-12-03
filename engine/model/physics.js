// Power-to-speed model. Design §6.1, appendix A.1.
//
//   eta*P = v*F(v) + m_e*v*dv/dt,   F(v) = m*g*(sin(th) + Crr*cos(th)) + 0.5*rho*CdA*(v+w)*|v+w|
//
// Two modes:
//   'steady'  - speed in each piece is the steady speed for its power and grade (the hand-run
//               model).
//   'dynamic' - speed carries momentum from piece to piece (the app's model).
// Both apply a speed cap per course point (cornering, comfort, or a flat cap).
//
// Names used here are the equation's own (docs/appendix-a-model.md, A.1):
//   P       power at the pedals, W (lower-case p is the rider's physics: mass, CdA, Crr, eta)
//   v       ground speed, m/s; w (or wind) the headwind, m/s; va = v + w, the air speed
//   th      road angle θ, with sinT and cosT; G is g, 9.81 m/s²
//   eta     drivetrain efficiency η; rho air density ρ, kg/m³
//   me      m_e, the mass plus the wheels' inertia; kappa (p.climbingScale) the climbing scale κ
//   n       number of course points; piece i runs from point i to i + 1
//   ds, h   a piece's length and a substep's, m; v1, v2, vm speed at a substep's start, end, mean
//   dt, t   time per piece, and cumulative time at each point, s

export const G = 9.81;

/** Air density from altitude (m) and temperature (°C), the formula the hand-run plans used. */
export function airDensity(hM, tC) {
  return 1.225 * Math.exp(-hM / 8400) * (288.15 / (273.15 + tC));
}

/**
 * @typedef {Object} RiderPhysics
 * @property {number} mass     total kg (rider + bike + kit)
 * @property {number} CdA      m^2
 * @property {number} Crr
 * @property {number} eta      drivetrain efficiency
 * @property {number} [wheelInertiaKg]  extra effective mass for accelerating, default 1.2
 */

// climbingScale (kappa, appendix A.3) multiplies the gravity and rolling terms. 1 means mass, power
// meter and elevation agree. It is fitted from rides and reported under that name, never renamed.
function resist(v, sinT, cosT, p, rho, wind) {
  const va = v + wind;
  return (
    (p.climbingScale ?? 1) * p.mass * G * (sinT + p.Crr * cosT) +
    0.5 * rho * p.CdA * va * Math.abs(va)
  );
}

/** Steady speed (m/s) at power P on a grade, by bisection. Returns at least 0.3 m/s. */
export function steadySpeed(P, grade, p, rho, wind = 0) {
  const th = Math.atan(grade);
  const sinT = Math.sin(th);
  const cosT = Math.cos(th);
  const pw = p.eta * P;
  let lo = 0.3;
  let hi = 40;
  if (lo * resist(lo, sinT, cosT, p, rho, wind) >= pw) return lo;
  for (let k = 0; k < 60; k++) {
    const mid = 0.5 * (lo + hi);
    if (mid * resist(mid, sinT, cosT, p, rho, wind) < pw) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Power needed to hold speed v (m/s) on a grade. */
export function powerForSpeed(v, grade, p, rho, wind = 0) {
  const th = Math.atan(grade);
  return (v * resist(v, Math.sin(th), Math.cos(th), p, rho, wind)) / p.eta;
}

/**
 * Ride the course with a given power on each piece (piece i = course point i to i+1).
 * @param {{s:number[], z:number[], grade:number[]}} course
 * @param {number[]} power        W per piece
 * @param {RiderPhysics} p
 * @param {{mode?:'steady'|'dynamic', tempC?:number, cap?:number|number[], wind?:number|number[],
 *          v0?:number, substepM?:number}} opts
 *        cap: m/s, one number or one per course point. wind: headwind m/s at rider height, per
 *        piece.
 * @returns {{dt:number[], v:number[], t:number[], total:number,
 *            energy:{gravity:number, rolling:number, air:number, braking:number, pedal:number}}}
 *        v: speed at each course point; t: cumulative time at each course point; dt: per piece.
 */
export function simulate(course, power, p, opts = {}) {
  const mode = opts.mode ?? 'dynamic';
  const tempC = opts.tempC ?? 15;
  const n = course.s.length;
  const capAt = (i) => (Array.isArray(opts.cap) ? opts.cap[i] : (opts.cap ?? Infinity));
  const windAt = (i) => (Array.isArray(opts.wind) ? opts.wind[i] : (opts.wind ?? 0));
  const me = p.mass + (p.wheelInertiaKg ?? 1.2);
  const dt = new Array(n - 1);
  const v = new Array(n);
  const t = new Array(n);
  const energy = { gravity: 0, rolling: 0, air: 0, braking: 0, pedal: 0 };
  t[0] = 0;
  const rho0 = airDensity(course.z[0], tempC);
  v[0] = Math.min(opts.v0 ?? steadySpeed(power[0], course.grade[0], p, rho0, windAt(0)), capAt(0));

  for (let i = 0; i < n - 1; i++) {
    const ds = course.s[i + 1] - course.s[i];
    const g = course.grade[i];
    const th = Math.atan(g);
    const sinT = Math.sin(th);
    const cosT = Math.cos(th);
    const rho = airDensity(0.5 * (course.z[i] + course.z[i + 1]), tempC);
    const P = power[i];
    const w = windAt(i);
    const cap = Math.min(capAt(i), capAt(i + 1));
    let vEnd;
    let tPiece;
    if (mode === 'steady') {
      vEnd = Math.min(steadySpeed(P, g, p, rho, w), cap);
      tPiece = ds / vEnd;
      energy.air += 0.5 * rho * p.CdA * (vEnd + w) * Math.abs(vEnd + w) * ds;
    } else {
      // Energy balance in substeps, with a midpoint speed for the resistive force (A.1).
      const nSub = Math.max(1, Math.round(ds / (opts.substepM ?? 5)));
      const h = ds / nSub;
      let v1 = v[i];
      tPiece = 0;
      for (let k = 0; k < nSub; k++) {
        // Energy over the substep with mean speed vm = (v1+v2)/2 and dt = h/vm:
        //   0.5*me*(v2^2 - v1^2) = eta*P*h/vm - F(vm)*h
        // The left side minus the right side rises with v2, so bisection finds the one root.
        const gfun = (v2) => {
          const vm = 0.5 * (v1 + v2);
          return (
            0.5 * me * (v2 * v2 - v1 * v1) -
            (p.eta * P * h) / vm +
            resist(vm, sinT, cosT, p, rho, w) * h
          );
        };
        let lo = 0.3;
        let hi = Math.max(v1, 1) + 15;
        if (gfun(lo) > 0) hi = lo;
        for (let it = 0; it < 40 && hi - lo > 1e-4; it++) {
          const mid = 0.5 * (lo + hi);
          if (gfun(mid) > 0) hi = mid;
          else lo = mid;
        }
        let v2 = 0.5 * (lo + hi);
        let vm = 0.5 * (v1 + v2);
        if (v2 > cap) {
          energy.braking += 0.5 * me * (v2 * v2 - cap * cap);
          v2 = cap;
          vm = 0.5 * (v1 + v2);
        }
        const dtk = (2 * h) / (v1 + v2);
        energy.air += 0.5 * rho * p.CdA * (vm + w) * Math.abs(vm + w) * h;
        tPiece += dtk;
        v1 = v2;
      }
      vEnd = v1;
    }
    energy.gravity += (p.climbingScale ?? 1) * p.mass * G * sinT * ds;
    energy.rolling += (p.climbingScale ?? 1) * p.mass * G * p.Crr * cosT * ds;
    energy.pedal += p.eta * P * tPiece;
    dt[i] = tPiece;
    v[i + 1] = vEnd;
    t[i + 1] = t[i] + tPiece;
  }
  return { dt, v, t, total: t[n - 1], energy };
}
