# Contributing

Thanks for helping. The most useful contributions right now:

- **Rides the model gets wrong.** If a plan's times are far from what you rode, open an issue. Say:
  - the climb (its Strava segment, if it has one);
  - your profile numbers;
  - what the plan said and what you rode.

  `ride-planner check` on the ride gives the model's time at your own power, which helps. Please
  don't attach files with GPS positions unless you're happy for them to be public.
- **Bugs** in reading FIT, TCX or GPX files from other devices.
- **Documentation** that would have helped you get started.

## Setting up

You need Node.js 20 or newer. There are no dependencies to install.

```bash
git clone https://github.com/georgejlee/ride-planner.git
```

```bash
cd ride-planner && npm test
```

`npm run web` serves the web page at <http://127.0.0.1:8417/web/>. It runs the same engine files
the command line does, with no build step.

## Ground rules

- **No runtime dependencies.** The engine, CLI and web page use only Node's standard library and the
  browser's APIs. That keeps the page working offline and the code auditable. Dev tools that aren't
  needed to run it can be discussed in an issue first.
- **No LLM in the product.** The plan and its words come from the model and from written rules
  (`engine/plan/summary.js`, design section 7). This makes plans repeatable and explainable.
- **Ride data stays on the device.** Nothing may upload a ride file or profile. The only network
  calls are USGS elevation (the climb's positions, when the user picks it) and the optional Strava
  connector with the user's own API key. Strava's API terms don't allow its data to be sent to AI
  tools, so keep Strava responses out of logs and fixtures.
- **Test fixtures carry no positions.** `scripts/trim-ride.mjs` trims a lap from a ride and drops
  GPS. Golden tests (`test/golden-*.test.js`) pin the plan for real climbs. If you change the model
  and a golden test moves, say why in the pull request.
- **One engine for both front ends.** `engine/plan/request.js` is the CLI's plan steps as a single
  function, which the web worker calls. Keep the two in step.

## Code style

- Formatting is [Prettier](https://prettier.io/) with `.prettierrc.json` (100 columns). Run
  `npm run format` before you commit; CI runs `npm run format:check`. Both fetch a pinned Prettier
  through npx, so it never becomes a dependency.
- Modern JavaScript (ES modules) and JSDoc on exported functions.
- Model code uses the short names of the equations in `docs/appendix-a-model.md` (P, CP, W′, K…).
  Each model file lists them near the top.
- Comments say *why*, and point to the design section (`DESIGN.md §6.3`, `appendix A.5`) where there
  is one.
- Keep functions pure where you can: JSON in, JSON out.

## Pull requests

- Run `npm test` and check the page with an example (top right, **Try an example**).
- Describe what changes for a rider: a different target, a new option, a fixed file.
- Add or update a test for any change to the model or the plan.
