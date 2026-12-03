# Ride Planner: design

How the planner works, from a ride file to the plan, and why each part is built the way it is.
Equations and algorithms in full are in [appendix A](appendix-a-model.md).

Contents:
1. [What it does](#1-what-it-does)
2. [Principles](#2-principles)
3. [Architecture](#3-architecture)
4. [The rider](#4-the-rider)
5. [The course](#5-the-course)
6. [The model and the plan](#6-the-model-and-the-plan)
7. [The strategy in words](#7-the-strategy-in-words)
8. [Outputs](#8-outputs)
9. [Validation](#9-validation)
10. [Limits and future work](#10-limits-and-future-work)
11. [References](#11-references)

## 1. What it does

The planner makes a pacing plan for one climb or hill-climb race. A climb of 5 minutes to about 2
hours suits it best.

**Inputs:**
- a ride or route file that covers the climb;
- where the climb is in that file;
- the sections to pace by;
- the conditions;
- a rider profile.

**Output:** a plan.
- A strategy paragraph.
- A target power range and a lap time for each section, with the anaerobic reserve left after it.
- Low, normal and good-day versions of the plan.
- Two or three checks partway up. Each says what lap NP should read, and gives the heart-rate
  triggers for switching to the low-day or good-day targets.
- A planned finish.

Everything runs on the rider's machine, in Node or in a browser tab.

## 2. Principles

- **The day is the biggest unknown, so plan a range.** On a 20-minute climb, the rider's ceiling
  varies a few percent from day to day. That moves the right targets by more than any refinement of
  pacing shape does. The plan comes in three versions, and the checks say which one the rider is on.
- **A normal-day plan must survive a low day.** A rider who turns out to be on a low day should
  still reach the top without blowing up, after switching at the next check. This decides how much
  reserve the plan keeps back (§6.3).
- **Prefer the plan a rider can actually ride.** Several plans are built. The simplest one within
  1% (or 15 s) of the fastest is chosen, as long as it passes the low-day test.
- **No LLM, no randomness.** The plan, and the words that describe it, come from a physics model, a
  reserve model and written rules. The same inputs always give the same plan, and every number can
  be traced to its source.
- **Files first, nothing uploaded.** The rider supplies files they already have. Nothing is sent
  anywhere except, when asked, the climb's positions to the USGS elevation service, or requests to
  Strava with the rider's own API key.
- **Say where numbers came from.** Every profile value can carry its source and confidence. The plan
  says where the day's range, the long-effort ceiling and the elevation came from.

## 3. Architecture

### 3.1 Overview

```
ride or route file ─► samples ─► course window ─► course (10 m, smoothed) ─► sections ─┐
  (FIT, TCX, GPX)                (search, lap,       │                                 │
                                  end points,     elevation: file, USGS, or both       │
                                  whole, reverse)                                       ▼
rider profile ─► day ceilings (low, normal, good), long-effort ceiling, kick cap ─► planner
                                                                                       │
                     plan: strategy, targets, lap times, reserve, checks, finish  ◄────┘
```

One engine, plain ES modules with no dependencies, serves two front ends:

- **The command line** (`cli/rp.js`, installed as `ride-planner`) reads files from disk and prints
  the plan.
- **The web page** (`web/`) runs the same engine in a Web Worker. It's a static page with no build
  step, served locally by `scripts/serve.mjs` or as a static site (`scripts/build-site.mjs`).

`engine/plan/request.js` holds the plan steps as one function: place the course, build sections,
plan. The CLI and the worker both call it, so the two front ends agree.

### 3.2 Modules

| Folder | What's there |
|---|---|
| `engine/io/` | Readers for FIT (a minimal decoder, `.fit.gz` included), TCX and GPX. They produce one sample list: time, distance, altitude, position, power, heart rate, speed. |
| `engine/course/` | Building the course (`build.js`), finding a segment by length and elevation (`find.js`), laps and reversing (`window.js`), DEM elevation and the two-source check (`elevation.js`), sections and their classes (`sections.js`), and a ride's power on a course (`actual.js`). |
| `engine/elev/` | USGS 3DEP and OpenTopoData lookups: batched, retried, cached by the caller. |
| `engine/strava/` | The optional Strava segment client. |
| `engine/model/` | Physics (`physics.js`), the reserve (`reserve.js`), NP, calibration, and the power curve and ceiling fit (`curve.js`). |
| `engine/plan/` | The evaluator, which rides a set of targets over the course; the optimizer; checks; the orchestrator (`plan.js`); automatic sectioning; and the strategy summary (`summary.js`). |
| `engine/rider.js` | Reading profile values, and the day's ceilings, heat cut, long-effort ceiling, kick cap and heart-rate triggers. |
| `engine/units.js` | Display units: miles and feet, or kilometres and metres. |

The planner is a pure function: JSON in, JSON out. That makes it easy to test, and to run in a
worker.

### 3.3 The web page

- **Inputs.** Five input cards: file, segment, sections, conditions, rider. Each folds to a one-line
  summary once it's filled.
- **Re-planning.** Every change re-plans in the worker, with one request in flight and the newest
  pending one replacing older ones. Mt Charlie plans in about 0.3 s; Mt Hamilton in a few seconds.
- **Storage.** Inputs and the profile are kept in the browser's localStorage, and the last file in
  IndexedDB, so a reload keeps them.
- **Network.** The content security policy allows only the page's own origin and the USGS elevation
  service.
- **The local server** listens on 127.0.0.1, serves the folder read-only, never serves hidden files,
  and answers only requests addressed to 127.0.0.1 or localhost.

### 3.4 Network calls

There are only two, and both are optional:

- **USGS elevation.** When the rider picks USGS elevation, the climb's positions go to the USGS 3DEP
  service: one point every 20 m, in batches of 200. The 10 m OpenTopoData service is the fallback.
  The command line caches answers on disk; the page keeps them in memory.
- **Strava** (command line only). It uses the rider's own API app and tokens (§3.5).

### 3.5 The Strava segment connector

- **Your own key.** Each rider registers their own Strava API app, so no shared key passes through
  the project. Its credentials and tokens are kept in `~/.config/ride-planner/strava.json` with mode
  600.
- **Placing a segment.** The connector fetches a segment's start and end points, line and altitude.
  With a ride file, the segment is placed on the rider's own file by its end points, and the file's
  geometry and elevation are used. Without one, the course is Strava's line and altitude.
- **Strava's API Policy:**
  - fetched data is deleted after 7 days;
  - Strava data may not be used with AI applications, which is one more reason the planner has no
    LLM;
  - data from a user is shown only to that user.

## 4. The rider

### 4.1 The profile

A profile is a JSON file. Each value is either a number, or `{value, source, confidence, date,
pinned}`; the engine reads only `value`. Confidence labels are plain words: *measured*, *fitted*,
*one ride*, *typical*, *entered*, *example*. [docs/rider-profile.md](rider-profile.md) describes every
field.

| Group | Fields |
|---|---|
| Body and bike | total system mass (or rider + bike and kit), CdA, Crr, drivetrain efficiency, descent speed caps |
| Ceiling | good-day CP; ceiling fits from hard efforts; range settings; optional pinned low or normal |
| Reserve | W′, how far over the ceiling the finish kick goes |
| Long efforts | power-curve points (best W by duration, and whole-effort NP), fade allowance, the fallback k |
| Heart rate | LTHR, and the trigger constants |
| Heat | threshold temperature, cut per °C, acclimatised |

### 4.2 The day's range

The ceiling (critical power, CP) is the power the rider can sustain on the day. The planner works
with three: low, normal and good.

- **From ceiling fits.** These are efforts the rider rode all out, fitted with `ride-planner ceiling`
  (§6.5). With three or more fits dated within 120 days of the newest:
  - normal is their median;
  - low and good are the median ∓ half their spread, at least ±5 W.

  The spread is the rider's own day-to-day variation, so the range is as wide as their days
  actually are.
- **With fewer than three fits,** good is the profile's `cp.good`, normal is 5 W under it, and low
  10 W under.
- **Pinned values win.** A value marked pinned replaces the computed one for that day type.

Fits are not corrected for temperature before the median, because one ride can't fit a heat model.
The heat cut (§4.3) is applied to the day afterwards.

### 4.3 Heat

Above `T0` (default 15 °C), all three ceilings are cut by `k1` per °C (default 0.5%). Being
acclimatised halves the cut. The cut appears in the plan and the strategy text.

### 4.4 Long efforts

The reserve model treats CP as power the rider could hold indefinitely. That works for climbs of
20–60 minutes and overstates longer ones. So efforts predicted to take more than 40 minutes get a
second limit: the NP of everything before the finish may not exceed what the rider has held for that
long.

- **The limit comes from the power curve's whole-effort NP points:** the NP of complete hard efforts
  of 30 minutes or more, as `ride-planner ceiling` reports them.
  - NP over a window inside a longer ride doesn't work here, because a hard hour inside a longer
    ride mixed with easy riding reads high.
  - Between points, the curve is read in log-duration. Past the last point it keeps falling at the
    last slope, and never rises.
- **It moves with the day.** The value is scaled by the day's ceiling over the range's centre, less
  an optional fade allowance.
- **Without long points,** the limit is CP × (1 − k·ln(T / 40 min)), with k = 0.075 by default.
- **It's applied with the duration.** The predicted time depends on the cap, so the cap is
  re-applied at the capped plan's duration, up to four times, until the two agree.
- **Climbs over an hour are paced evenly.** Every climbing section gets one target, the time-weighted
  mean of the smooth plan, because steady riding is what holds over that length.

### 4.5 The finish kick

The finish section is capped at 95% of the rider's best average power for its duration, read from
the power curve. On efforts over an hour it is also held to the long-effort line plus `kickOverCP`
(default 60 W): after 90 minutes the reserve model overstates what is left for a sprint.

## 5. The course

### 5.1 Placing the climb in a file

| Way | How it works |
|---|---|
| Elevation search | The rider types the segment's length and its start and end elevations (or net climb), as its Strava page shows them. Every window of about that length is scored by how well its elevations match, and the best few are offered. Length is matched loosely, because device distance differs from map distance by a few percent on twisty roads; elevation does most of the work. |
| Lap | The course runs from a lap press to the next. A known time can end it early. |
| End points | Start and end positions, typed from a map. The window runs from the first pass within 40 m of the start to the closest point to the end. |
| Whole file | The file is the climb, such as a route drawn in a mapping app. |
| Reversed | Any of the above, on a ride that went down the road. The track is turned around, and only the road's shape is used. |

A typed length sets the distance the sections are measured on, usually Strava's. The course is
stretched or shrunk to it. When the rider's device measured the climb more than 0.5% differently,
the plan shows the device's distances alongside, since lap distance on the head unit is what the
rider will read.

### 5.2 Building the course

The samples in the window are resampled every 10 m along distance and smoothed with a Gaussian
filter. Its width suits the source: 25 m for a device barometer, 40 m for a route file, 60 m for
DEM elevation. Grade comes from the smoothed elevation.

Two kinds of data-quality flag are raised:
- a grade over 25% that lasts more than 30 m;
- a 100 m stretch whose grade differs from both neighbours by more than 12 points.

Roads don't do either.

### 5.3 Elevation sources

A barometer drifts by a few percent between days on the same climb. A coarse DEM spikes in canyons.
Neither can be trusted alone, so the planner can use either, or check one against the other.

- **The file's own** altitude is the default. A ride's barometer is usually the best shape there is.
- **USGS 3DEP** is used for files with no altitude, or when chosen. It has 1 m lidar on most US
  climbs and 3–10 m data elsewhere.
- **Both:** plan on the file, and report the comparison:
  - each source's total climbing;
  - level shifts, where the difference between the two steps and stays;
  - spikes, where the grades disagree briefly;
  - a scale gap over 3%.
- **Net-climb scaling.** When the rider types the reference net climb, the course's elevation is
  scaled to match it exactly. This removes the barometer's error on the day. A stretch more than 15%
  off is refused, as it's probably the wrong stretch.

### 5.4 Sections

The rider paces by sections: a steady pitch, a steep wall, a dip, a flat, the finish. They're typed
as `{name, fromMi, toMi}` (or `fromKm`/`toKm`), end to end from 0. The options are a cap over the
day's ceiling (`capOverCP`) and a finish kick on the last section.

Each section gets a class from its mean grade, its steepest 100 m, its length and its neighbours.
The rules are applied in this order:

| Class | Rule |
|---|---|
| finish | the last section, marked as a kick |
| dip | under 0.3 mi and under 1%, with climbing over 3% on both sides |
| descent | mean ≤ −2% |
| wall | steepest 100 m ≥ 12%, and under 0.4 mi |
| kicker | under 0.3 mi, ≥ 5%, and steeper than both neighbours by a point |
| bench | 1% or more, but at least 2.5 points gentler than the climbing on both sides |
| steep | mean ≥ 8% |
| climb | mean ≥ 3% |
| false flat | mean ≥ 1% |
| flat | otherwise |

Climb, steep, wall and kicker count as climbing. Classes decide where checks can go, which sections
share a target when pacing evenly, and how the strategy text describes the course.

**Automatic sections** are a draft for when the rider hasn't typed any:
1. The smooth plan is run on about 50 m bins.
2. That power profile is cut into constant-power pieces by a time-weighted changepoint dynamic
   program ([appendix A.4](appendix-a-model.md#a4-sectioning)).
3. The draft keeps the fewest pieces (14 at most) within which both power and grade stay nearly
   constant, and names them by class ("Climb 1", "False flat 2", "Finish").

Typed sections from the segment's profile are better, and the draft says it is one.

## 6. The model and the plan

### 6.1 Physics

Given a power for each section, the model returns speed and time:

```
η·P = v · [ m·g·(sin θ + Crr·cos θ) + ½·ρ·CdA·v·|v| ]  +  m_e · v · dv/dt
```

- P is power at the pedals, and η the drivetrain efficiency.
- m is the total system mass. m_e adds about 1.2 kg for the wheels' rotation.
- θ is the road angle. ρ is air density, from altitude and temperature.

There are two modes:
- **Dynamic** (the default) steps along the 10 m course and carries speed from point to point. So a
  dip after a steep pitch takes time to gain speed, and a grade change doesn't jump to a new steady
  speed.
- **Steady** solves for the steady speed in 0.05 mi bins, as a hand-run spreadsheet would. It's kept
  as a cross-check.

Both apply a speed cap, the rider's descent speed. Where the cap binds, extra power buys nothing, and
the plan coasts or soft-pedals there.

### 6.2 The reserve (W′ balance)

The Skiba model in closed form for each constant-power step:

```
above CP:  W ← W − (P − CP)·Δt
below CP:  W ← W′ − (W′ − W)·exp(−(CP − P)·Δt / W′)
```

Above the ceiling, the reserve drains one joule per watt-second. Below it, the reserve refills
toward full: faster when it is emptier, and faster the further under the ceiling the rider rides. The
plan tracks it section by section, and draws it on the chart.

### 6.3 Making the plan

**The candidate plans.** For a given day (CP, W′), the planner builds four:

| Plan | How it's made |
|---|---|
| **Optimum** | The fastest plan the model allows. A dynamic program runs over sections and reserve levels (100 J steps), with a power grid in each section. The reserve must stay above a floor at each section boundary, and end at the planned finish. Power is constant within a section, so checking the reserve at section ends is enough. |
| **Cushioned** | The optimum with the low-day floor (below). |
| **Smooth** | The hand method: more power where the rider is slower. It works at a fixed NP, through a penalty on each section's power relative to it. The NP is then raised as far as the reserve and the floor allow. |
| **Even** | Built only for climbs predicted to take over an hour: every climbing section gets one target (§4.4). |

**The choice.** The simplest plan, in the order even, smooth, cushioned, wins if it passes the
low-day test and is within max(15 s, 1%) of the optimum. Otherwise the fastest plan that passes is
used, and if none passes the plan carries a warning. The simplicity rule exists because a plan that
saves 10 seconds by draining the reserve before a dip is harder to ride and less forgiving.

**Caps.** A section's power grid runs:
- *from* 60% of CP on climbing sections (zero elsewhere);
- *to* the lowest of: its typed cap; the day's CP plus `capOverCP`; and the CP plus an allowance
  that shrinks with duration.

The allowance is +40 W up to 1 minute, +30 W to 4 minutes, +25 W to 8, +15 W to 20, and +10 W
beyond.

**The low-day floor.** A rider who is actually on a low day rides the normal targets until the next
check, then switches. At each section boundary up to the last check, the plan must keep at least:

```
(CP_normal − CP_low) × (seconds above CP_low since the last check) + 0.5 kJ
```

plus the reserve the finish needs. This is why early checks matter: after a check, the cushion can
shrink. The test of a plan is to simulate that low-day rider and require the reserve to stay above
zero.

**The finish.** The last section, marked as a kick:
- The plan keeps back `kickOverCP` (60 W) over CP for the kick's duration, at most half the reserve.
- The kick then spends what's left, up to its cap (§4.5).
- On a short climb, the reserve reaches zero at the line. On a long one, the long-effort limit binds
  first, and some reserve stays unspent. The plan says so.

**Three days.** The chosen plan's shape is re-planned at the low and good ceilings, each with its
own time.

### 6.4 Checks

Checks go at section boundaries. Each candidate boundary is scored:

- **How much of the effort's spend above CP is still ahead.** A check before the big spend is worth
  more.
- **Whether the section that starts there is easy to look down on:** a flat, bench, dip, or steady
  climb under 8%.
- **How far in it is.** Heart rate needs a few minutes to say anything.
- **A penalty right after a dip or descent,** where heart rate has dropped.

The checks chosen:
- **An early check, if the climb is 12 minutes or longer and one of these applies:**
  - it's a mass start;
  - the first section is above CP;
  - the climb is over an hour.

  It goes 3–7 minutes in, or at 15–30% of the way on a climb over an hour.
- **A main check** at 40–55% of the way by time, widened to 30–65% if no boundary falls inside.
- A boundary within 4 minutes of a check already chosen scores lower.

At each check the plan gives:
- **The lap NP and lap time** that mean the rider is on plan.
- **Heart-rate triggers**, from the rider's LTHR and how much of the effort is still to go:

  ```
  low-day trigger  = LTHR + a − b·ln(minutes left / 20) − max(0, riseMin − minutes in)
  good-day trigger = low-day trigger − gap
  ```

  The defaults are a = 2.5, b = 5, gap = 5 and riseMin = 6. Heart rate at threshold 15 minutes from
  the top is fine; an hour from the top it means trouble. In the first minutes heart rate is still
  rising, so the trigger is lower there too.
- **The low-day and good-day targets from there on.** They're re-planned from the reserve the rider
  would actually have at that point.
- **A line for when the strap fails:** if holding the lap NP took everything, it's a low day.

### 6.5 The ceiling from a hard effort

`ride-planner ceiling` fits one effort. Given W′, it finds the CP at which the reserve, starting
full, just touches zero at its lowest point
([appendix A.3](appendix-a-model.md#a3-calibration)). It reports:
- **The fit at W′ − 4 kJ and W′ + 4 kJ as well.** CP and W′ trade off, and one effort can't separate
  them.
- **Where the lowest point fell.**
- **Whether the effort looks emptied:** either the low point is at the line, or power faded by more
  than 8% while heart rate stayed within 3 bpm of its peak. An effort that wasn't emptied is a floor
  on the day, not its ceiling.

Efforts of 30 minutes or more also give a whole-effort NP point for the power curve (§4.4).
`ride-planner curve` finds best average power by duration across files, for the kick cap.

## 7. The strategy in words

Each plan opens with a few sentences, written by rules in `engine/plan/summary.js`. The rules read
the plan and nothing else, in this order:

1. **What sets the pace,** when the long-effort limit binds: "At about 1½ hours, the pace is set by
   what you can hold for that long (NP 212 on a normal day), not by the short-term reserve."
2. **How to ride it.** One sentence covers:
   - the lead-in before the first climb;
   - the climbing target, as one range when the climbs are within 10–15 W of each other, or else the
     longest climb's range with up to two harder and two easier climbs named;
   - the flatter stretches;
   - the descents (coast, soft-pedal, or a range);
   - the finish: "go all out from mile 3.85", or "lift to 270+ W for the last 0.31 mi" when the
     long-effort line holds it.
3. **The heat cut,** on a warm day.
4. **The reserve,** in one of these forms:
   - *keep it:* "Keep at least 7 kJ of your 19 kJ reserve until mile 3.00, then spend it all by the
     line." The mile is where the final, unbroken spend begins; the kJ is the lowest the reserve gets
     before it;
   - *run down:* "The targets run your reserve down to about 2 kJ by mile 6.30";
   - *spend steadily,* or nothing at all when the reserve never matters.
5. **What the checks decide:** where they are, and the low-line and good-line climbing power they
   switch between.

Every place is in the plan's units, miles or kilometres. Section kinds come from the course's own
grades (§5.4). So if the typed sections land off the road, the words describe the course as the
plan sees it.

## 8. Outputs

- **`ride-planner plan`** prints the strategy, then:
  - the pacing table: section, grade, target range, lap time, reserve left;
  - where to press lap;
  - the three days and where the range came from;
  - the checks with their triggers and re-planned targets;
  - the alternative plans;
  - the finish.

  `--json` writes the whole plan object.
- **The web page** shows the same plan as a card:
  - the strategy;
  - a profile chart with target power by section and the reserve curve;
  - the pacing table and check cards;
  - "The day", which says where the range came from;
  - the course and its elevation check.

  Everything else is folded under "More detail", including the model at the power the rider actually
  rode in the file.
- **The plan object** (`makePlan` in `engine/plan/plan.js`) contains the course, conditions, the
  three days, the chosen plan and the alternatives, sections with targets and reserve, checks,
  finish, reserve curve, energy shares, and `strategy`.

## 9. Validation

**Golden tests** pin the plan for real climbs, recorded on a Garmin Edge and trimmed to the climb
with no positions (`fixtures/`, `test/golden-*.test.js`):

- **Mountain Charlie (4.0 mi, ~22 min).** Run with a hand-built race card's parameters, in steady
  mode, the engine matches the card:
  - the reserve after each of 12 sections is within 0.8 kJ;
  - climbing targets are within 5 W;
  - the checks fall in the same two places, with the same lap NP;
  - the front-loaded optimum is the same 9 s faster.
- **Diablo North Gate (6.5 mi, ~36 min, mass start).**
  - The ceiling fit of the ridden effort is 235.6 W, emptied at the line.
  - The day range covers it.
  - The normal plan is within 1% of the ridden time.
  - The ridden heart rate at both checks calls the good day it was.
- **Mt Hamilton (18.2 mi, ~1½ hours).**
  - Over an hour, so it's paced evenly: every climb within 1 W of the others.
  - Body NP is held to the 98-minute whole-effort point (211).
  - The finish is capped below 280 W with reserve left.
  - An early check falls at mile 3.4, and the ridden heart rate at each check is above its low-day
    trigger.

**Calibration.** The physics was checked on one rider's six climbs of 22 minutes to 70 minutes. The
model was run at the rider's own power, with each climb's elevation scaled to a reference net climb
to remove barometer drift.
- At the fitted system mass, the model's time was within 4% on every climb and within 0.5% on
  average.
- The mass was fitted on those same climbs, so this isn't an independent test.
- Steep stretches (5% and over), where air drag hardly matters, gave a mass about 2.5% lower than
  the whole-climb fit.

**Elevation.** On three climbs placed by end points, USGS 3DEP lidar and the rider's barometer agreed
on total climbing to within 0.7–2.7%. End-point placement found the rider's own lap-press windows
to the metre.

The test suite also covers:
- file readers and course building;
- segment finding;
- the reserve and physics models;
- automatic sectioning;
- the day range, ceiling fit and heart-rate triggers;
- the strategy text;
- the web page's request builder;
- the built static site.

Run it with `npm test`.

## 10. Limits and future work

- **One rider so far.** The physics checks out on one rider's climbs. The heart-rate trigger
  constants, the heat cut and the long-effort defaults were fitted to that rider too. Each rider's
  own ceiling fits and power curve replace most of them.
- **Climbs only.** A ride with several climbs, or a road race, needs a whole-day plan: sustainable
  intensity by duration, heat by clock hour, stops and fuel.
- **No wind, weather or drafting.** A group on the flat makes the rider faster than the plan. The
  next steps are a wind component per section from a forecast, and a "with a group" line.
- **No export to the head unit.** The next step is a structured workout per section, with the checks
  as prompts, so the targets and the switch points appear on a Garmin or Wahoo.
- **Learning from rides.** After a ride, score each check against what the day turned out to be,
  and adjust the trigger constants. Also add new ceiling fits automatically, and correct the fits for
  temperature once enough warm and cool rides exist.
- **Speed caps** are one number per rider for twisty descents. Caps from road curvature would be
  better on mixed descents.
- **A fuller card.** The strategy paragraph could grow into a complete card: tactics per section,
  past rides on the course, conditions, a checklist.
- **USGS elevation is US only.** Elsewhere the file's own altitude is used.

## 11. References

- Skiba PF, Chidnok W, Vanhatalo A, Jones AM. Modeling the expenditure and reconstitution of work
  capacity above critical power. *Medicine & Science in Sports & Exercise* 44(8):1526–1532, 2012.
- Skiba PF, Fulford J, Clarke DC, Vanhatalo A, Jones AM. Intramuscular determinants of the ability
  to recover work capacity above critical power. *European Journal of Applied Physiology*
  115:703–713, 2015.
- Martin JC, Milliken DL, Cobb JE, McFadden KL, Coggan AR. Validation of a mathematical model for
  road cycling power. *Journal of Applied Biomechanics* 14(3):276–291, 1998.
- Monod H, Scherrer J. The work capacity of a synergic muscular group. *Ergonomics* 8(3):329–338,
  1965.
- Allen H, Coggan A. *Training and Racing with a Power Meter* (normalized power).
- U.S. Geological Survey, 3D Elevation Program (3DEP) ImageServer; OpenTopoData (NED 10 m).
- Strava API Agreement and API Policy (cache limit of 7 days, use with AI applications),
  strava.com/legal/api and strava.com/legal/api_policy.
- Garmin FIT protocol, developer.garmin.com/fit.
