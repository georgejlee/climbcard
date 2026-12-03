# Examples

Three sample climbs and an example rider, so you can try the planner without your own files.

| Climb | File | Sections | How to place it |
|---|---|---|---|
| Mountain Charlie, Santa Cruz Mountains, CA: 4.0 mi, 1,150 ft, about 22 min | `mt-charlie.tcx` | `mt-charlie-sections.json` | By elevation: `--segment "length=4.027mi,start=850ft,end=1934ft"` |
| Mt Diablo North Gate to the Junction, CA: 6.5 mi, 1,850 ft, about 36 min, mass start | `diablo-north-gate.tcx` | `diablo-north-gate-sections.json` | By lap: `--lap 2 --segment "time=36:27"` |
| Mt Hamilton, San Jose, CA: 18.2 mi, 4,260 ft, about 1½ hours | `mt-hamilton.tcx` | `mt-hamilton-sections.json` | By lap: `--lap 2` |

```bash
node cli/rp.js plan --file examples/mt-charlie.tcx --segment "length=4.027mi,start=850ft,end=1934ft" --sections examples/mt-charlie-sections.json --temp 13 --mass-start
```

```bash
node cli/rp.js plan --file examples/diablo-north-gate.tcx --lap 2 --segment "time=36:27" --sections examples/diablo-north-gate-sections.json --temp 10 --cap 30 --mass-start
```

```bash
node cli/rp.js plan --file examples/mt-hamilton.tcx --lap 2 --sections examples/mt-hamilton-sections.json --temp 12 --cap 45
```

On the web page, **Try an example** loads the same three with these settings.

- **The rides** are the author's own Garmin Edge recordings from the 2026 Low-Key Hillclimbs. They
  keep time, distance, altitude, power, heart rate and speed, and the lap presses. There are no GPS
  positions, so end points and USGS elevation don't apply to them.
- **How they're made:** `scripts/make-samples.mjs` writes them from the trimmed test fixtures in
  `fixtures/`.
- **The sections** were typed from the author's hand-made race cards, in Strava's segment miles.
- **`rider.json`** is a made-up rider: 80 kg with bike, a 255 W good-day ceiling and an 18 kJ
  reserve. Copy it and put in your own numbers ([docs/rider-profile.md](../docs/rider-profile.md)).
