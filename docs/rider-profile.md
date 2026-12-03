# Your rider profile

The profile is a JSON file with the numbers the plan needs. Start from
[examples/rider.json](../examples/rider.json): copy it, change the values, and pass it with
`--rider my-profile.json`. On the web page, edit the Rider card and use **Download JSON** to save it.

Each value can be a plain number, or an object that says where it came from:

```json
"totalMassKg": { "value": 73.9, "source": "scale with bike and bottles, Nov 16", "confidence": "measured", "date": "2026-11-16" }
```

The planner reads only `value`; the rest is for you. The web page shows it under **Show where each
number came from**.

## The three that matter most

| Field | Meaning | How to get it |
|---|---|---|
| `totalMassKg` | You plus bike, kit, shoes, helmet and bottles, in kg. | Stand on a scale holding the bike, ready to ride. On a climb, every 1 kg is about 1.3% of your time, so this is worth getting right. Instead, you can give `massKg` (you) and `bikeKitKg` (everything else). |
| `cp.good` | Your ceiling on a good day: the power you could hold, all out, for about 30–40 minutes (critical power). | Your FTP is a fine start. Once you have three ceiling fits (below), the range comes from them instead. |
| `lthr` | Your lactate-threshold heart rate, in bpm. | From a field test, or your training app's estimate. Leave it out and the checks fall back to lap NP and feel. |

## The day's range

| Field | Meaning |
|---|---|
| `cp.fits` | Ceiling fits from your own hard efforts, one per line, as `ride-planner ceiling` prints them: `{ "date", "ride", "cp", "wpJ", "durS", "tempC", "emptied" }`. Mark one `"use": false` to keep it on record without counting it. |
| `cp.range.recentDays` | How far back fits count, from the newest one (default 120 days). |
| `cp.range.minHalfWidth` | The narrowest the range gets: normal ± this, in watts (default 5). |
| `cp.normal`, `cp.low` | Optional. With fewer than three fits, normal is good − 5 and low is good − 10. A value marked `"pinned": true` always wins over the fits. On the web page, typing a ceiling pins it, and emptying the field goes back to the fits. |

**Why a range?** The day's ceiling is the biggest unknown in a climb plan. In the author's season it
moved about ±8 W from one week to the next, and most results were decided by it, more than by pacing
shape. Three ceiling fits give a range from your own rides. The heart-rate checks then tell you,
early in the climb, which end of it you're on.

**Heat.** Above `heat.T0` (default 15 °C), the ceiling is cut by `heat.k1` per °C (default 0.5% per
°C). `heat.acclimated: true` halves the cut. These defaults rest on one rider's rides, so treat them
as a starting point.

## Reserve and finish

| Field | Meaning | Typical |
|---|---|---|
| `WpJ` | W′: the anaerobic reserve above your ceiling, in joules. The plan tracks it section by section. | 15,000–22,000. `ride-planner ceiling` reports what each effort implies at W′ ± 4 kJ, and a power-duration fit in intervals.icu, GoldenCheetah or WKO5 also estimates it. |
| `kickOverCP` | How far over the ceiling the finish kick goes, in watts. | 60 |

## Long climbs

| Field | Meaning |
|---|---|
| `powerCurve.points` | Your best power by duration. `{ "s": 300, "W": 268 }` points come from `ride-planner curve` and cap the finish kick at 95% of your best for its length. `{ "s": 3578, "np": 233 }` points are whole long efforts from `ride-planner ceiling`. On climbs over 40 minutes, the plan's NP is held to what these say you can hold for that long. |
| `longEffort.fadePct` | An extra allowance off the long-effort ceiling, as a fraction. Use 0 when your long bests already include your fade, and 0.02–0.03 when they were well paced and didn't fade. |
| `longEffortK` | Used only without long efforts on the curve: past 40 minutes the ceiling falls by k·ln(time / 40 min). The default 0.075 gives about 5% off at 80 minutes. |

## Heart-rate checks

`hrChecks` sets the rule for the triggers at each check:

```
low-day trigger  = LTHR + a − b·ln(minutes left / 20) − max(0, riseMin − minutes in)
good-day trigger = low-day trigger − gap
```

The defaults are `a` 2.5, `b` 5, `gap` 5 and `riseMin` 6. The more climb still to go, the lower the
low-day trigger: heart rate at threshold 15 minutes from the top is fine, but an hour from the top it
isn't. In the first few minutes heart rate is still rising, so the trigger is lower there too. The
defaults were fitted to one rider's race cards. If they call your days wrong, change `a` first.

## Body and bike

| Field | Meaning | Typical |
|---|---|---|
| `CdA` | Drag area, in m². It matters on flats, dips and descents; on a 7% climb, hardly at all. | 0.30–0.36 on the hoods, 0.25–0.30 in the drops |
| `Crr` | Rolling resistance. | 0.004–0.006 on good pavement |
| `eta` | Drivetrain efficiency. | 0.97–0.98 |
| `descentCapKmh.twisty` | The speed you'd hold on a twisty descent or dip. It's the default descent cap; `--cap` overrides it for one plan. | 28–35 |
| `descentCapKmh.open` | The speed you'd hold on an open descent. It's kept for reference; pass it as `--cap` for a climb with open descents. | 40–50 |

## Display

| Field | Meaning |
|---|---|
| `name` | Shown on the page and in file names. |
| `units` | `"imperial"` (miles, feet, pounds) or `"metric"` (kilometres, metres, kilograms). The web page sets it from your browser's language on the first visit. Mass is always stored in kg; only the display changes. |

## Checking your numbers against a ride

If you have a file with power from a climb you rode, compare the model with what you did:

```bash
node cli/rp.js check --file my-ride.fit --lap 2 --rider my-profile.json --temp 18
```

It prints the model's time at your own power against the time you rode, and the "climbing scale" that
would make them match. Around 1.00 means mass, power meter and elevation agree. One climb is noisy
(wind, a wet road, drafting), so look at several before changing your mass or CdA.
