# Command line

```bash
node cli/climbcard.js <command> [options]
```

That's the form from a clone. Installed with `npm install -g climbcard`, or run with
`npx github:georgejlee/climbcard`, the command is `climbcard`. It needs Node.js 20 or newer and
nothing else. `--help` lists everything, and `--version` prints the version.

| Command | What it does |
|---|---|
| `plan` | The plan, in this order: the strategy in a few sentences, the pacing table (target, lap time, reserve left by section), the low/normal/good days and where the range came from, the checks with heart-rate triggers and re-planned targets, the alternative plans, and the finish. |
| `check` | The model's time at the power you actually rode, against your time, and the climbing scale that would match. Useful for checking your mass and CdA. |
| `laps` | The file's laps (numbered as Garmin Connect numbers them), with start mile, time, distance, net climb and power, to pick one for `--lap`. |
| `find` | The stretches of a ride that best match a segment's length and elevations. |
| `course` | The course alone: length, climbing, where to press lap, and with `--elev both`, the elevation check against USGS. |
| `ceiling` | The day's ceiling (CP) from a hard effort, printed as a line for your profile's `cp.fits`. Efforts of 30 minutes or more also give a long-effort point for `powerCurve`. |
| `curve` | Your best average power by duration across ride files, for the profile's `powerCurve`. |
| `web` | Starts the web page at <http://127.0.0.1:8417/web/>. It answers only to this computer; `--port` changes the port. |
| `strava setup / auth / segment` | The optional Strava segment connector ([below](#strava-segments)). |

## Saying where the climb is

Inputs are FIT (including `.fit.gz` from a Strava archive), TCX or GPX. Pick one way to find the
climb in the file:

| Option | When to use it |
|---|---|
| `--segment "length=4.027mi,start=850ft,end=1934ft"` | Search the file for a stretch with this length and these start and end elevations, typed from the segment's Strava page. |
| `--segment "length=6.8mi,net=2010ft"` | The same, by net climb (Strava's "Elev Difference", not total gain). |
| `--lap N` | You pressed lap at the bottom. The course runs from that press to the next. |
| `--start lat,lon --end lat,lon` | Place the climb by its end points, copied from a map. |
| `--whole` | The file is just the climb, such as a route drawn in a mapping app. |
| `--reverse` | Build the climb from a ride that went *down* it. Add it to any of the above. |
| `--strava <segment link or id>` | Fetch the segment from Strava ([below](#strava-segments)). |

Keys you can add to `--segment` in any mode:
- `time=36:27`: a known effort, which ends a lap that ran past the top;
- `net=`: scales the course's elevation to match the net climb exactly, which removes a barometer
  that drifted on the day;
- `length=`: the length the section miles are measured on.

Device distance often differs from Strava's by a percent or two. When it does, the plan shows an
"Edge mi" column with what your head unit's lap distance will read.

Elevation comes from the file by default:
- `--elev dem` uses USGS 3DEP instead: 1 m lidar where it exists, 3–10 m elsewhere, US only.
- `--elev both` plans on the file and prints a check against USGS: total climbing, level shifts, and
  pitches where the two disagree.
- A file with no altitude always uses USGS.
- `--dem-provider opentopodata` switches to a 10 m fallback service.

Lookups send only the course's positions. Answers are cached in `data/cache/` in a clone, or in
`~/.cache/climbcard` when installed; set `CLIMBCARD_CACHE_DIR` to change it.

## Plan options

| Option | Meaning |
|---|---|
| `--sections file.json` | Your sections ([format](getting-started.md#3-split-it-into-sections)). |
| `--auto` | Draft the sections automatically instead. With `--sections` too, it reports how well the two agree. |
| `--rider profile.json` | Your [rider profile](rider-profile.md). Without it, the example rider in `examples/rider.json` is used, and the command says so. |
| `--temp 13` | Air temperature, °C. Above 15 °C the ceiling is cut for heat. |
| `--cap 30` | Descent speed cap, km/h. It defaults to the profile's twisty-descent cap. |
| `--mass-start` | A group start: an early check is added in case the first minutes go too hard. |
| `--mode dynamic\|steady` | `dynamic` (the default) carries speed between sections; `steady` is the simpler hand model. |
| `--units imperial\|metric` | Miles and feet, or kilometres and metres. It defaults to the profile's `units`. |
| `--name "Mt Hamilton"` | The climb's name in the output. |
| `--json plan.json` | Save the whole plan as JSON, including the strategy text as `strategy`. |

## Examples with the sample rides

```bash
node cli/climbcard.js plan --file examples/mt-charlie.tcx --segment "length=4.027mi,start=850ft,end=1934ft" --sections examples/mt-charlie-sections.json --temp 13 --mass-start
```

```bash
node cli/climbcard.js laps --file examples/diablo-north-gate.tcx
```

```bash
node cli/climbcard.js plan --file examples/diablo-north-gate.tcx --lap 2 --segment "time=36:27" --sections examples/diablo-north-gate-sections.json --temp 10 --cap 30 --mass-start
```

```bash
node cli/climbcard.js plan --file examples/mt-hamilton.tcx --lap 2 --sections examples/mt-hamilton-sections.json --temp 12 --cap 45 --units metric
```

```bash
node cli/climbcard.js check --file examples/mt-charlie.tcx --segment "length=4.027mi,start=850ft,end=1934ft" --temp 24
```

```bash
node cli/climbcard.js ceiling --file examples/diablo-north-gate.tcx --lap 2 --name "Diablo North Gate" --temp 11
```

## Building your profile from your rides

`ceiling` reads the day's ceiling from a hard effort, any climb you rode flat out:
- It finds the critical power at which your reserve just empties, for your W′ and for W′ ± 4 kJ.
- It says whether the effort looks emptied: the reserve empty at the line, or power fading while
  heart rate stays at its peak.
- It prints a JSON line. Paste it into `cp.fits` in your profile.
- With three or more fits from the last 120 days, the day range is their median ± half their spread.

```bash
node cli/climbcard.js ceiling --file my-race.fit --lap 2 --rider my-profile.json --temp 14 --name "Old La Honda"
```

`curve` finds your best average power for durations from 5 seconds to 100 minutes across many files.
The profile uses it to cap the finish kick. For efforts over 40 minutes, use the long-effort points
that `ceiling` prints (the NP of a whole effort). NP over a window inside a longer ride overstates
what you can hold.

```bash
node cli/climbcard.js curve --file rides/*.fit --json bests.json
```

## Strava segments

The connector fetches a segment's line and altitude through Strava's API with your own API app. That
means a free app you register, so no shared key passes through this project.

1. Register an app at <https://www.strava.com/settings/api>, and set its "Authorization Callback
   Domain" to `127.0.0.1`.
2. Run the setup and sign-in once:

```bash
node cli/climbcard.js strava setup --client-id <id> --client-secret <secret>
```

```bash
node cli/climbcard.js strava auth
```

3. Use a segment:

```bash
node cli/climbcard.js strava segment https://www.strava.com/segments/646647
```

```bash
node cli/climbcard.js plan --file my-ride.fit --strava 646647 --sections my-sections.json --rider my-profile.json
```

- **With `--file`,** the segment is placed on your own file by its start and end points. Your own
  geometry and elevation are used, and Strava's are checked against them.
- **Without a file,** the course is Strava's own line and altitude. It expires after 7 days.
- **Credentials and tokens** live in `~/.config/climbcard/strava.json`, readable only by you.
- **Fetched segments** are deleted after 7 days.
- **Strava's API terms don't allow its data to be sent to AI tools.** Don't paste these commands'
  output into an AI chat.
- **Status:** the connector is tested against a fake API. It hasn't yet been run against Strava's
  live one.
