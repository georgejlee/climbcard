# Getting started: plan your own climb

This walks through planning a climb you're going to race. It uses the web page, with the matching
command-line options alongside. Allow about 15 minutes the first time; after that, a new climb takes
two or three.

To see a finished plan first, open the page and pick a climb from **Try an example**. It fills in
every card.

## 1. Get a file that covers the climb

Any FIT, TCX or GPX file that goes over the climb will do:

| You have | How to get the file |
|---|---|
| A ride on a Garmin | Garmin Connect, open the activity, ⚙ → *Export Original* (a FIT in a zip). Or copy the FIT off the device over USB, from `Garmin/Activity`. |
| A ride on Strava | Open the activity, ⋯ → *Export Original*. Or request your whole archive (Settings → My Account → Download or delete your account); its files are `.fit.gz`, which the planner reads as they are. |
| A ride on Wahoo or Hammerhead | Export the FIT from the companion app, or from the service it syncs to. |
| A climb you've never ridden | Draw a route over it in a mapping app (Strava, Ride with GPS, Komoot, Garmin Connect) and export GPX. A route with no elevation gets it from USGS, in the US only. |

A ride you did yourself is best. Its distance and elevation come from your own head unit, so the
plan's lap distances match what your device will show on the day.

**Web page:** drop the file on the first card. **Command line:** `--file my-ride.fit`.

## 2. Say where the climb is

Pick whichever is easiest:

- **Elevation** (the default). Type what the segment's Strava page shows: its length, and its start
  and end elevations (or the net climb, "Elev Difference"). The planner finds the stretch of your
  file that matches. If it picks the wrong stretch, choose another match from the list.
  `--segment "length=4.027mi,start=850ft,end=1934ft"`
- **Lap.** If you pressed lap at the bottom, pick that lap. Add a known time to end a lap that ran
  past the top. `--lap 2 --segment "time=36:27"`
- **End points.** Paste the start and end as `lat, lon`; right-click the road in most map apps to
  copy them. `--start 37.098,-121.999 --end 37.112,-121.985`
- **Whole file.** The file is the climb, such as a route you drew. `--whole`
- **Reversed.** The file goes *down* the road. The planner turns it around and uses only the road's
  shape. `--reverse`

**Elevation source.** By default the plan uses the file's own altitude. A barometer can drift a few
percent on a given day, so it helps to compare:
- *File, checked by USGS* plans on your file and compares it with USGS 3DEP elevation, which is
  lidar on most US climbs.
- *USGS* plans on USGS elevation alone.
- Typing the net climb scales the file's elevation to match it exactly.

## 3. Split it into sections

Sections are what you'll pace by:
- each steady pitch;
- each steep wall;
- each dip or flat where you recover;
- the finish.

Look at the segment's profile on Strava, or any elevation chart, and note the mile or kilometre
where each one starts. Four to twelve sections is typical. Very short ones (under about 15 seconds)
are hard to ride to a number.

On the web page, type them into the table. A section's end is always the next one's start, so you
only type each boundary once. Tick **Kick** on the last section if you'll sprint the finish. Or
choose **Automatic** for a draft, then adjust it.

For the command line, or to save and reuse them, a sections file looks like this (miles, or `fromKm` /
`toKm` / `lengthKm`):

```json
{
  "name": "Mountain Charlie",
  "lengthMi": 4.027,
  "sections": [
    { "name": "Lower climb", "fromMi": 0, "toMi": 0.65 },
    { "name": "Easier stretch", "fromMi": 0.65, "toMi": 1.15 },
    { "name": "Two walls", "fromMi": 1.15, "toMi": 1.95, "capOverCP": 25 },
    { "name": "Final climb", "fromMi": 1.95, "toMi": 3.85 },
    { "name": "Finish", "fromMi": 3.85, "toMi": 4.027, "kick": true }
  ]
}
```

- `lengthMi` is the length the section miles were measured on, usually Strava's. If your file
  measures the climb a little longer or shorter, the course is stretched to match, and the plan shows
  your device's own distance alongside.
- `capOverCP` (optional) caps a section's target at the day's ceiling plus this many watts. Use it on
  a wall where you'd rather not go deep.
- `kick: true` on the last section makes it an all-out finish.

The [examples](../examples) folder has three complete sections files.

## 4. Conditions

- **Temperature.** Above 15 °C the ceiling is cut a little for heat.
- **Descent cap.** The fastest you'd ride the descents and dips. The default is your profile's
  twisty-descent speed.
- **Mass start.** Adds an early check, in case the first minutes went too hard.

## 5. Your rider profile

The planner starts with an example rider. The profile has three numbers that matter most:

| Number | What to put in |
|---|---|
| **Total mass** | You, the bike, kit, bottles: what the scale says with you holding the bike, ready to ride. |
| **Good-day ceiling** (CP) | The power you could hold for about 30–40 minutes on a good day. Your FTP is a fine start. The normal day is 5 W under it, and the low day 10 W under, until you add ceiling fits (step 7). |
| **Threshold heart rate** (LTHR) | Your lactate-threshold heart rate, from a test or your training app. Without it, the checks use lap NP and feel only. |

[rider-profile.md](rider-profile.md) explains every number, including CdA, W′ and the long-effort
settings. **Download JSON** saves your profile for the command line (`--rider my-profile.json`) or
another browser.

## 6. Read the plan

- **The strategy paragraph** at the top is the plan in words. If you remember one thing, make it this.
- **The pacing table** gives each section's target range (ride the middle on a normal day), the lap
  time at its end, and the reserve left, in kJ. The reserve is your anaerobic capacity (W′): it
  drains when you ride above the day's ceiling and refills below it. The plan never lets it run out
  before the line, and keeps a cushion for a low day.
- **The profile chart** shows the same sections on the road, with the reserve curve underneath.
- **The checks** say where to look at your head unit, and what lap NP should read if you're on plan:
  - *heart rate at or over the low-day trigger:* switch to the low-day targets from there;
  - *at or under the good-day trigger, with good legs:* switch to the good-day targets;
  - *in between:* stay on plan.

  Each check also has a line for when the heart-rate strap fails.
- **The day** says where the low, normal and good ceilings came from. On a long climb it also gives
  the NP ceiling and the cap on the finish.
- **More detail** opens the three day types, the candidate plans compared, the model's notes, and
  *Plan against ridden*: the model at the power you actually rode in this file.

On your head unit, a data screen with **10-second power, lap time, lap NP, lap distance and heart
rate** covers everything the plan refers to. Press lap at the start of the climb.

## 7. After the ride: make the range yours

The day-to-day range is the most useful number to get right. Every hard climb you ride flat out is
evidence for it:

```bash
node cli/climbcard.js ceiling --file todays-race.fit --lap 2 --rider my-profile.json --temp 14 --name "Old La Honda"
```

It prints a line like
`{"date":"2026-11-21","ride":"Old La Honda","cp":235.8,"wpJ":19000,...,"emptied":true}`. Add it to
`cp.fits` in your profile.

Once you have three fits from the last 120 days, the normal day becomes their median. The low and
good days become the median ∓ half their spread, at least 5 W either way. A fit marked
`"emptied": false` means you finished with reserve left. That makes it a floor on the day, not the
ceiling. Keep it, or mark it `"use": false`.

For climbs over 40 minutes, also add your best long efforts to `powerCurve` (`ceiling` prints the
point to add), and run `curve` over your recent files to cap the finish kick. See
[rider-profile.md](rider-profile.md).
