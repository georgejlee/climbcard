# <img src="docs/images/logo.svg" alt="" width="40" height="40" align="top"> Climbcard

**Race cards for climbs: pacing plans for hill-climb races, made from your own ride files.**

**[Try it in your browser](https://georgejlee.github.io/climbcard/)** ·
[Getting started](docs/getting-started.md) · [Command line](docs/cli.md) ·
[Your rider profile](docs/rider-profile.md) · [How it compares](docs/comparison.md)

![The plan for Mt Hamilton on the web page: strategy, profile with the reserve curve, pacing table](docs/images/plan.jpg)

## Why I built it

This is a cycling ride planning app I created to help myself pace hill climb races of about 30 to 90
minutes long. I used it on all of my rides in the [Low-Key Hillclimbs](http://lowkeyhillclimbs.com)
series to plan how hard to push myself on each part of the course.

It takes into account anaerobic reserve and recovery on flats and descents, and how long you can
sustain efforts near threshold. Of course it can't take into account all the conditions that affect
your speed for the day, such as how you are feeling that day, drafting, wind, road conditions,
traffic, etc., but it does give you a range of strategies to follow depending on how you are feeling.

On the actual ride, I try to keep my 10s average power in the target range, check my lap normalized
power to see if I'm on track with the overall plan, and look at the lap distance to estimate how much
farther I have remaining to the next section.

I like it better than other tools like Best Bike Split because this takes into account anaerobic
reserve and breaks down the ride into segments with power targets I can follow. Also this is free
and open source so you can modify and update it however you like!

I created this app with help from Claude Code using all of my historical ride data to check its
accuracy. If you need help estimating various numbers that go into the calculation (FTP, W′, etc.),
you can ask an AI agent to look over your recent ride data (that's what I did). And if you want
additional insights or planning suggestions you can also ask your AI agent to review and summarize
the output of this app. After the ride I also use AI to compare the results with the plan.

Let me know if you have any suggestions, I'd love to improve it and make it more useful for others!

## What it gives you

Give it a ride or route file that covers the climb and a few numbers about you, and it makes the
card:

- **A strategy in a few sentences:**
  - what sets the pace;
  - the climbing target;
  - how to ride the flats, the descents and the finish;
  - how much reserve to keep, and until where;
  - what the checks decide.
- **Power targets and lap times for each section.** They come from a physics model of the climb:
  gravity, rolling resistance, air, and the speed you carry through dips.
- **Your anaerobic reserve (W′) after every section.** The plan keeps enough back for a low day, and
  spends the rest in the finish.
- **A low, normal and good-day plan.** The range comes from your own recent hard efforts, with a cut
  for heat.
- **Checks you can read mid-climb.** Each one gives the lap NP you should see, heart-rate triggers
  from your threshold heart rate and how much climb is left, and the targets to switch to.
- **Long climbs handled differently.** Over 40 minutes, the plan is held to the best NP your power
  curve shows for that long. Over an hour, every climb gets the same target and the finish is capped.
- **Any climb, from any file:**
  - find it by the numbers on its Strava segment page, a lap press, its end points, or a whole route
    file;
  - build it from a ride *down* the road;
  - check the elevation against USGS 3DEP (US only);
  - optionally, fetch a Strava segment with your own API key.
- **Miles and feet, or kilometres and metres.**

The app itself has no account, no upload and no AI model. A physics model, a reserve model and
written rules make the plan, so the same inputs always give the same plan.

This is what it says for Mountain Charlie (4 mi, 1,150 ft) with my profile:

> Ride the climbs at 250–260 W (255–265 on Steep, 245–255 on Ramp), ease to 115–215 W on the dips and
> flatter stretches, and go all out from mile 3.85 (285+ W, about 55 s). Keep at least 7 kJ of your
> 19 kJ reserve until mile 3.00, then spend it all by the line. Two heart-rate checks, at mile 0.65
> (about 4 min in) and mile 1.95 (about 11 min in), tell you whether to drop to the low line (about
> 250 W on the climbs) or step up to the good line (about 265).

## Try it

**In your browser.** Open <https://georgejlee.github.io/climbcard/> and pick a climb from **Try an
example**: it loads a sample ride and plans it. To plan your own, drop in a FIT, TCX or GPX file.
It's read in the browser tab and never uploaded.

**On your computer.** You need [Node.js](https://nodejs.org/) 20 or newer, and nothing else; there
are no packages to install.

```bash
git clone https://github.com/georgejlee/climbcard.git
```

```bash
cd climbcard && npm run web
```

Then open <http://127.0.0.1:8417/web/>. The server answers only to your computer. To run the same
page without cloning:

```bash
npx github:georgejlee/climbcard web
```

**On the command line.** The sample rides are in [examples/](examples/). This one plans Mt Hamilton
(18 mi, about 1½ hours) for the example rider:

```bash
node cli/climbcard.js plan --file examples/mt-hamilton.tcx --lap 2 --sections examples/mt-hamilton-sections.json --temp 12 --cap 45
```

It prints the strategy, then the pacing table, the day range, the checks and the finish. Add
`--rider your-profile.json` to plan for yourself, and `--units metric` for kilometres.
[docs/cli.md](docs/cli.md) has every command.

## Plan your own climb

1. **Get a file that covers the climb.** It can be a ride you've done (Garmin Connect, Strava and
   Wahoo all export FIT files) or a route drawn in a mapping app. A route with no elevation gets it
   from USGS (US only).
2. **Say where the climb is.** Type the length and the start and end elevations from its Strava
   segment page. Or pick the lap you pressed at the bottom, paste its end points, or use the whole
   route file.
3. **Split it into sections:** steady climbing, steep pitches, dips, flats and the finish. Type them
   from the segment's profile, or let the planner draft them.
4. **Fill in your profile.** Start from [examples/rider.json](examples/rider.json) and put in your
   total mass (you, bike and kit), a good-day ceiling and your threshold heart rate. Your FTP is a
   fine first ceiling.
5. **After a few hard efforts,** run `climbcard ceiling` on each. Three of them turn the default range
   into one measured from your own rides.

[docs/getting-started.md](docs/getting-started.md) walks through each step, including how to read the
plan.

## How it compares

Most tools either analyse rides after the fact, or plan a whole course around wind and an FTP.
Climbcard does one narrow thing: it plans a climb you'll race, around the fact that you don't know how
good your legs will be on the day.

| | Climbcard | Best Bike Split | Garmin Power Guide | myWindsock | Xert | intervals.icu | GoldenCheetah | WKO5 / TrainingPeaks |
|---|---|---|---|---|---|---|---|---|
| Price | Free | Freemium | Comes with an Edge | Freemium | Paid | Free (optional support) | Free | Paid |
| Open source | ✓ (MIT) | – | – | – | – | – | ✓ (GPL-3.0) | – |
| No account, nothing uploaded | ✓ | – | – | – | – | – | ✓ | – |
| Power targets by section for a course | ✓ | ✓ | ✓ | Partly | Live only | – | – | – |
| Anaerobic reserve (W′) in the plan | ✓ | Not documented | – (FTP-based) | Partly | Live | – | – | – |
| Low / normal / good-day plans | ✓ (from your recent efforts) | What-if tools | Effort slider | ? | – | – | – | – |
| Heart-rate checks that switch the plan mid-climb | ✓ | – | – | – | – | – | – | – |
| Live targets on the head unit | – (planned) | ✓ | ✓ | Partly | ✓ | – | – | – |
| Wind and weather | – | ✓ | ? | ✓ | – | After the ride | – | – |
| Drafting | – | ? | – | ? | – | – | – | – |
| Training and fitness analysis | Plan vs ride only | Partly | Partly | Partly | ✓ | ✓ | ✓ | ✓ |
| AI features | None | ✓ | None for pacing | Partly | ✓ | Optional | None | Partly |

✓ yes, – no, ? the tool's own documentation doesn't say. Researched in December 2026 from each tool's
own pages; [docs/comparison.md](docs/comparison.md) has the details and sources. Corrections are
welcome: please open an issue.

Of these tools, only Climbcard builds the low/normal/good range from your own recent efforts and
gives heart-rate checks for switching between them. The others do things it doesn't:

- **Wind and whole courses:** Best Bike Split and myWindsock.
- **Live targets on your head unit:** Garmin Power Guide, Best Bike Split and Xert.
- **Training analysis:** intervals.icu, GoldenCheetah and WKO5. Their CP and W′ fits and power
  curves are good numbers for your Climbcard profile.

## How it works

1. **The course** is rebuilt from the file in 10 m steps and smoothed, with flags for barometer jumps
   and spikes.
2. **The physics** gives speed from power: gravity, rolling, air and drivetrain loss, carrying speed
   from one stretch of road to the next.
3. **The reserve** is tracked with the Skiba W′ balance model: it drains above the day's ceiling
   (critical power) and refills below it.
4. **The candidate plans:**
   - *smooth*, the hand method: more power where you're slow;
   - *optimum*, by dynamic programming;
   - *cushioned*, which keeps a low-day cushion;
   - *even*, one target on every climb, for climbs over an hour.

   It picks the simplest plan within 1% or 15 s of the fastest that would still reach the line on a
   low day.
5. **The checks** go where heart rate is readable: not right after a dip, and early enough to matter.
6. **The words:** written rules turn the numbers into the strategy paragraph.

[docs/DESIGN.md](docs/DESIGN.md) explains the design and its reasoning;
[docs/appendix-a-model.md](docs/appendix-a-model.md) has the equations.

**How well does it match real rides?** I checked it against six climbs from my 2026 season, from 22
minutes to 1 hour 10 minutes. At my calibrated system mass, the model's time for my own power was
within 4% on every climb and within 0.5% on average. The mass was fitted on those same rides, so this
isn't an independent test. It also reproduced my hand-made race card for Mountain Charlie to within
0.8 kJ of reserve in every section. It hasn't been checked on other riders yet, so please tell me how
it does for you. [Details](docs/DESIGN.md#9-validation).

## Privacy

- **Ride files stay on your computer.** The web page reads them in the browser tab. Its content
  security policy only lets it reach its own site and the USGS elevation service.
- **USGS gets positions only.** When you choose USGS elevation, the page sends the climb's positions,
  one point every 20 m, and nothing else.
- **Strava is optional, and runs on your own key.** The connector uses your own Strava API app. Its
  tokens stay in `~/.config/climbcard`, and fetched segments are deleted after 7 days, as Strava's
  terms require. Those terms also don't allow data fetched through the API to be sent to AI tools, so
  if you ask an AI agent to look at your rides, use files you exported yourself.
- **No tracking.** There are no analytics, cookies or accounts. The page keeps your inputs in your
  browser's own storage.

## Status and limits

Version 0.1. I built it for my own racing, and it's young.

- **Climbs only.** It plans one climb or hill-climb race. A road race or long ride with many climbs
  isn't modelled yet.
- **No wind, weather or drafting.** A group on the flat makes you faster than the plan.
- **No export to a head unit yet.** Copy the targets onto a card, or into a workout on your device.
- **Defaults fitted to one rider (me).** That includes the heart-rate trigger rule, the long-effort
  defaults and the heat cut. Your own ceiling fits and power curve replace most of them.
- **USGS elevation covers the US only.** Elsewhere, plan on your file's own altitude.
- **The Strava connector is command-line only,** and hasn't yet been tested against Strava's live API.

## Documentation

- [Getting started](docs/getting-started.md): plan your own climb, step by step.
- [Your rider profile](docs/rider-profile.md): what each number means and how to estimate it.
- [Command line](docs/cli.md): every command and option, and the Strava connector.
- [How it compares](docs/comparison.md): the comparison table with sources.
- [Design](docs/DESIGN.md): how it works, and why. The equations are in
  [appendix A](docs/appendix-a-model.md).

## Contributing

Bug reports, rides the model gets wrong, and pull requests are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The sample rides in `examples/` and the test fixtures are my own recordings, shared
under the same license. They have no GPS positions.

Thanks to:

- the people behind the W′ balance model (Skiba and colleagues);
- the USGS 3D Elevation Program and OpenTopoData;
- Garmin's published FIT protocol;
- the open-source cycling tools, GoldenCheetah above all, that made power analysis something anyone
  can study.
