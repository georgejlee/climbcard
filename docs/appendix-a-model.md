# Appendix A: equations and algorithms

The engine's models, in enough detail to check them against the code. Each section names the file
that implements it.

**Symbols:**
- P: power at the pedals (W); v: ground speed (m/s);
- m: total system mass (kg); g = 9.81 m/s²;
- θ: road angle; ρ: air density;
- CdA: drag area (m²); Crr: rolling resistance; η: drivetrain efficiency;
- CP: the day's ceiling (critical power, W); W′: reserve size (J); W: reserve left (J).

## A.1 Forward model

`engine/model/physics.js`, `engine/plan/evaluator.js`

### Equation of motion

```
η·P = v·F(v) + m_e·v·dv/dt
F(v) = κ·m·g·(sin θ + Crr·cos θ) + ½·ρ·CdA·v·|v|
```

- **m_e** = m + 1.2 kg, for the wheels' rotation.
- **κ** is the climbing scale (A.3), 1 by default. The code also takes a headwind term (v + w in the
  air term), but nothing sets it yet.

### Air density

```
ρ = 1.225 · exp(−h / 8400) · 288.15 / (273.15 + T)        h in m, T in °C
```

### Stepping along the course

- **Dynamic mode** (the default) rides the 10 m course in 5 m substeps. For each substep of length h,
  starting at speed v1, the end speed v2 solves

  ```
  ½·m_e·(v2² − v1²) = η·P·h / v̄ − F(v̄)·h,      v̄ = (v1 + v2) / 2,   Δt = h / v̄
  ```

  by bisection. The left side minus the right side rises with v2, so there is one root. The first
  point starts at the steady speed for its power and grade.
- **Steady mode** solves η·P = v·F(v) for each 0.05 mi bin by bisection, with no momentum.
- **Both modes** clip speed to the descent cap at each point; braking takes the surplus.

### Section times for the optimizer

The optimizer needs a section's time at many trial powers. Each section is entered at a reference
speed: the speed from a full dynamic run at 220 W. Its time at power P is found from there and
cached. After optimizing, the plan is run end to end in the full model, and section powers are
adjusted in 1 W steps while time improves and every constraint still holds.

## A.2 Elevation

`engine/course/build.js`, `engine/course/elevation.js`

### Resampling and smoothing

- Every source is resampled to 10 m along distance.
- Elevation is smoothed with a Gaussian of σ = 25 m (a device barometer), 40 m (a course file) or
  60 m (DEM elevation). The edges are padded.
- Grade is the smoothed elevation's slope.

### Flags on one source

- Grade over 25% for more than 30 m.
- A 100 m stretch whose grade differs from both neighbours by more than 12 points.

### Comparing two sources A and B

With d(x) = A(x) − B(x) along the course:

- **level shift:** the difference steps by more than 10 m within 200 m and stays there, so one
  source has a step;
- **spikes:** the grades disagree by more than 5 points over less than 150 m, with no lasting
  offset;
- **scale:** total climbing differs by more than 3%. This can't be resolved; both totals are
  reported.

### Net-climb scaling

When a reference net climb Δz_ref is given, elevations are rescaled about the start:

```
z′(x) = z(0) + (z(x) − z(0)) · Δz_ref / Δz
```

It's refused when |Δz_ref / Δz − 1| > 15%.

### Course length

When sections are measured on a reference length L_ref (usually Strava's) and the file's window is
L long, distances are scaled by L_ref / L. Device distance is kept, so the plan can show the head
unit's own lap distance.

## A.3 Calibration

`engine/model/reserve.js`, `engine/model/curve.js`, `engine/model/calibrate.js`

### The ceiling from one hard effort

For a fixed W′, run the reserve model (A.5) on 1 Hz power from a full reserve, for a trial CP. The
lowest reserve reached rises with CP. Bisection between 50 and 600 W finds the CP where it is zero:

```
CP_fit(W′) = the CP at which min_t W(t) = 0
```

- **Reported at W′, W′ − 4 kJ and W′ + 4 kJ.** A smaller W′ gives a higher CP.
- **Emptied** when the minimum falls in the last max(30 s, 3%) of the effort, or when 30 s power
  around the minimum fell by more than 8% while heart rate stayed within 3 bpm of its peak.
- **Otherwise the fit is a floor:** the day was at least this good.

### The day range

From the profile's fits with `use` not false, dated within `recentDays` (120) of the newest:

```
if at least 3 fits:
    normal = round(median)
    half   = max(minHalfWidth (5 W), round((max − min) / 2))
    low, good = normal ∓ half
else:
    good = cp.good,  normal = good − 5,  low = good − 10
pinned values replace their day type
on the day: each × (1 − h(T)),   h(T) = 0 for T ≤ T0, else k1·(T − T0), halved if acclimatised
```

### Power curve

- `meanMax` finds the best average power for each duration with prefix sums.
- `curveAt(points, d)` interpolates linearly in log-duration between the two nearest points. Past
  the last point it continues at the slope of the last two, never rising. Below the first it has no
  value.

### Climbing scale

On a ride with power, `climbcard check` finds the κ that makes the dynamic model's time match the ridden
time. κ = 1 means mass, power meter and elevation agree; it is reported, never applied silently.

## A.4 Sectioning

`engine/plan/autosection.js`

1. **Fine plan.** The smooth plan (A.5) on about 50 m bins gives power p_i, time τ_i and grade g_i
   for each bin.
2. **Cost of making bins a…b one section,** with p̄ and ḡ time-weighted over the section:

   ```
   C(a,b) = Σ τ_i·(p_i − p̄)² / s_p²  +  α·Σ τ_i·(g_i − ḡ)² / s_g²,     s_p = 10 W, s_g = 2 points, α = 0.3
   ```

3. **Optimal partition** for a penalty λ per section, at least 0.1 mi each:

   ```
   F(0) = 0,   F(b) = min over a of F(a) + C(a, b) + λ
   ```

4. **Choose a partition.** Sweeping λ gives partitions of 3 to 14 sections. The fewest whose
   time-weighted RMS power deviation is under 8 W and RMS grade deviation under 1.5 points is
   chosen. If none qualifies, the finest is used.
5. **The finish.** The last ~55 s becomes the finish section.

## A.5 Reserve and optimizer

`engine/model/reserve.js`, `engine/plan/optimizer.js`, `engine/plan/plan.js`

### Reserve update over a step Δt at constant power

```
if P > CP:   W ← W − (P − CP)·Δt
else:        W ← W′ − (W′ − W)·exp(−(CP − P)·Δt / W′)
```

### Normalized power

```
NP = ( mean over t of (30 s rolling average of P)⁴ )^(1/4)
```

Section-level NP, for the long-effort limit:

```
NP_body = ( Σ P_k⁴·t_k / Σ t_k )^(1/4)
```

This is taken over the sections before the finish.

### Power grids

For section k with duration d at CP, powers run in 1 W steps:

```
from:  0.6·CP on climbing sections and the finish, else 0
to:    min( typed cap,  CP + capOverCP,  CP + A(d) )
       A(d) = +40 W (d ≤ 1 min), +30 (≤ 4 min), +25 (≤ 8 min), +15 (≤ 20 min), +10 (longer)
finish: min( kick cap,  CP + W′ / max(20 s, d) )
kick cap: 0.95 × curveAt(best W, d); on efforts over 1 h also ≤ long-effort NP + kickOverCP
```

### Dynamic program

The state is (section boundary j, reserve level w), with w in 100 J steps:

```
J_K(w) = 0 if w ≥ w_end, else ∞
J_k(w) = min over P in grid_k of [ t_k(P)·(1 + μ·(P / NP_ref)⁴·[k before finish]) + J_{k+1}(w′) ]
         w′ = reserve update(w, P, t_k(P)),   allowed only if w′ ≥ floor_{k+1}
```

- Power is constant within a section, so the reserve moves one way through it, and checking it at
  the section's end is enough.
- **μ is the long-effort weight:** 0 normally. When NP_body would exceed the long-effort limit, μ is
  raised by bisection until it doesn't.
- **A backward pass fills J.** A forward pass from the starting reserve reads off the plan.

### The low-day floor

```
floor_j = (CP_normal − CP_low) × (seconds with P > CP_low since the last check before j) + 0.5 kJ
          for boundaries up to the last check;  plus the kick reserve at the finish
kick reserve = min( kickOverCP × t_finish(CP + kickOverCP),  0.5·W′ )
```

A plan passes when a rider at CP_low, riding the normal targets and switching to the low-day targets
at each check, keeps W ≥ 0 throughout.

### The four plans

- **Optimum:** the dynamic program with only the kick reserve as a floor.
- **Cushioned:** the dynamic program with the low-day floor.
- **Smooth:** the hand method. For a target NP, each section's power minimizes
  t_k(P)·(1 + μ·((P / NP)⁴ − 1)), with μ found by bisection so the plan's NP equals the target. The
  NP target is the highest whose reserve stays above the floor. The finish gets what is left.
- **Even** (climbs over an hour): the smooth plan with every climbing section set to the smooth
  plan's time-weighted mean climbing power, clamped to each section's grid.

**The choice:** the first of even, smooth, cushioned and optimum that passes the floor check and is
within max(15 s, 1%) of the optimum. Otherwise the fastest that passes. If none passes, the
cushioned plan, with a warning.

### The long-effort limit, iterated

The limit depends on the predicted duration T, and the duration depends on the limit:

```
repeat up to 4 times:
    plan with cap = longCeiling(CP, T)
    if NP_body ≤ cap + 0.5 W: stop
    T ← the capped plan's time
```

```
longCeiling(CP, T) = curveAt(np points, T) · CP / centre · (1 − fadePct)      if T > 40 min and np points exist
                   = CP · (1 − k·ln(T / 40 min))                              otherwise (k = longEffortK)
```

## A.6 Checks and heart-rate triggers

`engine/plan/checks.js`, `engine/rider.js`

For each section boundary j, at elapsed time t_j:

```
D = share of the effort's work above CP that comes after j
E = 1 if section j is a flat, false flat, bench, dip, or a climb under 8% steepest grade; else 0
S = min(1, t_j / 600 s)
H = 3 if section j − 1 is a dip or descent; else 0
score = 3·D + 2·E + S − H − 2·[within 240 s of a check already chosen]
```

- **The early check** applies when T ≥ 12 min and the climb is a mass start, opens above CP, or runs
  over an hour. It's the best boundary at 180–420 s, or at 0.15–0.30·T when T > 1 h.
- **The main check** is the best boundary at 0.40–0.55·T, or at 0.30–0.65·T if none falls inside.

The heart-rate triggers at a check, with t_left and t_in in minutes:

```
low  = round( LTHR + a − b·ln(t_left / 20) − max(0, riseMin − t_in) )
good = low − gap                                   defaults: a = 2.5, b = 5, gap = 5, riseMin = 6
```

The re-planned targets from a check are the optimizer run from that boundary on, at the low and good
ceilings, starting from the reserve the normal plan would have there.
