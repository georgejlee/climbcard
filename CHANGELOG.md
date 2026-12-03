# Changelog

## 0.1.0 (2026-12-03)

First public release. Try it at <https://georgejlee.github.io/climbcard/>.

- **Plans for any climb.** Courses come from a ride or route file (FIT, FIT.GZ, TCX, GPX). They're
  placed by segment length and elevations, a lap, end points or the whole file, or reversed from a
  descent. Elevation can be checked against USGS 3DEP (US), and there's an optional Strava segment
  connector.
- **The plan:**
  - a strategy paragraph;
  - targets and lap times by section from a dynamic physics model;
  - the W′ reserve after each section, with a low-day floor;
  - low, normal and good days from the rider's own ceiling fits, with a heat cut;
  - heart-rate checks with re-planned targets;
  - a long-effort NP ceiling and even pacing over an hour;
  - a capped finish kick.
- **Commands** to build the profile from your rides: `ceiling` (the day's ceiling from a hard effort)
  and `curve` (best power by duration).
- **Web page** that runs the same engine in the browser, with sample climbs under "Try an example"
  and a first-run example rider.
- **Miles and feet, or kilometres and metres.**
- **Installable command line** (`climbcard`), a static site for GitHub Pages, and CI.
