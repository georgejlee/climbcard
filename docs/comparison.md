# How Ride Planner compares

Researched on 1 December 2026 from each tool's own website, documentation and help pages, with
reviews where the official pages say nothing. Features and prices change. If something here is wrong
or out of date, please open an issue.

**Key:** ✓ yes · – no · Partly · ? the tool's own documentation doesn't say · n/a: the tool makes no
course plan.

| Tool | Price, licence | Runs on · account | Section plan for a course | W′ / reserve in the plan | Day-to-day range | In-ride guidance | Wind | Drafting | Export to head unit | Ride analysis | AI |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Ride Planner** | Free; MIT | Browser or Node, local · no account | ✓ power and lap time per section | ✓ W′ balance, with a low-day floor | ✓ low / normal / good from your recent ceiling fits | Heart-rate checks written into the plan (not on the device yet) | – | – | – (planned) | Plan against ridden only | None: rules only |
| **Best Bike Split** | Freemium (one plan, NP model only); paid about $119/year; closed | Web, iOS · account, cloud | ✓ power and speed per segment | ? (power limits and a TSS cap; no W′ documented) | Partly: what-if tools | ✓ live targets | ✓ | ? | ✓ Garmin, Wahoo ELEMNT (some models), Hammerhead Karoo | Partly: CdA, plan against actual | ✓ |
| **Garmin Power Guide** (and ClimbPro) | Comes with an Edge and a power meter; closed | Edge and Garmin Connect · account | ✓ terrain sections of 200 m or more | – (FTP-based) | Partly: a 10-step effort slider | ✓ section targets on the device; ClimbPro shows what's left of each climb | ? | – | Built in | Partly: power curve, training load | None for pacing |
| **myWindsock** | Freemium; paid about $13–30/year; closed | Web, iOS · account | Partly: intervals you draw, and paid "optimum power plans" | Partly: W′ balance planning tools | ? | Partly: Virtual Partner file | ✓ (its core feature) | ? | Partly: Virtual Partner (beta) | Partly: weather, CdA, W′ balance | Partly |
| **Xert** | About $100/year; closed | Web, mobile, Garmin Connect IQ · account | – before the ride; live targets on a segment | ✓ live (MPA and high-intensity energy) | ? | ✓ Segment Hunter re-sets targets as you ride | – | n/a | Connect IQ app | ✓ | ✓ |
| **intervals.icu** | Free; optional supporter subscription; closed | Web · account | – | n/a | – | – | After the ride only (supporters) | n/a | Workouts only | ✓ CP and W′ fits, W′ balance, fitness and fatigue | Optional connector |
| **GoldenCheetah** | Free; GPL-3.0 | Desktop · local, no account | – | n/a | – | – | n/a | n/a | – | ✓ CP and W′ models, W′ balance, performance charts | None |
| **WKO5** | One-time purchase; closed | Desktop · syncs with a TrainingPeaks account | – | n/a | – | – | n/a | n/a | – | ✓ power-duration model, FRC | None marketed |
| **TrainingPeaks** | Free basic; Premium about $135/year; closed | Web, mobile · account | – | n/a | – | Workouts only | n/a | n/a | Workouts only | ✓ performance charts, power-duration model | Partly: workouts from text |

## What's different about Ride Planner

None of the tools above builds low, normal and good-day versions of a plan from the rider's own
recent efforts. None gives heart-rate checkpoints that say when to switch between them. The closest
are:
- Garmin's effort slider, which can be changed mid-ride;
- Best Bike Split's what-if tools;
- Xert's live targets, which follow its own fatigue model.

Ride Planner is also the only one here that makes a course plan without an account or an upload.

The others do things Ride Planner doesn't. Use them alongside it:
- **Wind and whole-course plans:** Best Bike Split and myWindsock.
- **Live targets on the head unit:** Garmin Power Guide, Best Bike Split and Xert. Xert's Segment
  Hunter is the strongest live pacing for a climb.
- **Training analysis:** intervals.icu, GoldenCheetah, WKO5 and TrainingPeaks. Their CP and W′ fits
  and power curves make good numbers for a Ride Planner profile.

## Notes and sources

**Best Bike Split.** A physics-based race planner.
- Inputs: FTP, weight, CdA and Crr, a GPX or FIT course, and forecast or historical weather.
- Plan models: an NP/IF target, a goal time, or a TSS.
- Exports: Garmin power courses or workouts, Wahoo ELEMNT and Hammerhead Karoo.
- Automatic climb detection.
- Sources: [features](https://www.bestbikesplit.com/cycling-race-planning-tools-features) ·
  [pricing](https://www.bestbikesplit.com/subscription-comparison-and-pricing) ·
  [support](https://www.bestbikesplit.com/support-questions-and-answers)

**Garmin Power Guide.** It's on the Edge, and needs a power meter.
- Inputs: FTP, the course elevation, a projected time, effort level, riding position and gear weight.
- ClimbPro shows the distance, gradient and climbing left on each climb.
- Sources: [Edge 1050 manual](https://www8.garmin.com/manuals-apac/webhelp/edge1050/EN-SG/GUID-5E6327A9-B528-4000-825C-924D835A14B5-8016.html) ·
  [ClimbPro](https://www8.garmin.com/manuals-apac/webhelp/edge1050/EN-SG/GUID-2E49CE26-909B-40DC-A34C-F0A6CED6313C-8425.html)

**myWindsock.** Wind and weather forecasts for routes and Strava segments.
- Power plans and W′ tools are in the paid tiers.
- Its segment predictor estimates a time from watts, CdA and weight.
- Sources: [premium](https://mywindsock.com/my/premium) · [features](https://mywindsock.com/page/help/features/)

**Xert.** An adaptive training platform. MPA is its live estimate of the most power you can produce
right now. Segment Hunter re-sets the target power second by second on a starred segment.
- Sources: [Segment Hunter](https://www.baronbiosys.com/xert-segment-hunter/) ·
  [pricing](https://www.baronbiosys.com/pricing/)

**intervals.icu.** An analysis and planning website.
- It fits eFTP and CP/W′ models to your power curve, and charts W′ balance.
- It syncs workouts to devices; it has no race-pacing feature.
- Sources: [power curve](https://www.intervals.icu/features/power-curve/) ·
  [pricing](https://www.intervals.icu/pricing)

**GoldenCheetah.** A community-built, open-source desktop analysis app.
- It has an extended CP model, W′ balance and performance charts; cloud sync is optional.
- No course pacing.
- Sources: [goldencheetah.org](https://www.goldencheetah.org/) ·
  [GitHub](https://github.com/GoldenCheetah/GoldenCheetah)

**WKO5 and TrainingPeaks.** WKO5 is TrainingPeaks' desktop analysis app. TrainingPeaks is a training
log and planner, with a power-duration model and an "anaerobic battery".
- Sources: [WKO5](https://www.trainingpeaks.com/wko5/) ·
  [TrainingPeaks pricing](https://www.trainingpeaks.com/pricing/for-athletes/)

**Couldn't confirm from official pages:**
- whether Best Bike Split uses any W′ or anaerobic model, or models drafting;
- whether Garmin Power Guide models wind;
- how myWindsock's optimum power plans work;
- whether Xert's Segment Hunter allows for day-to-day freshness.
