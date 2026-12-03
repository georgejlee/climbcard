// Plan against ridden, for a course built from the same file (what `climbcard check` prints, plus a
// section-by-section table). Aligning another ride by position isn't built yet.

import { courseFromRide } from '../plan/request.js';
import { scaleCourse, rebin, binAverage } from '../course/build.js';
import { actualOnCourse } from '../course/actual.js';
import { simulate } from '../model/physics.js';
import { normalizedPower, mean } from '../model/np.js';
import { fitClimbingScale } from '../model/calibrate.js';
import { physicsOf, val } from '../rider.js';
import { MI } from '../format.js';

/**
 * @param samples  ride samples (the file the plan was built from)
 * @param req      the plan request (segment, match, lap, laps, whole, position, sections.lengthMi,
 *                 rider, env)
 * @param planSections  plan.sections from the plan result: [{name, fromMi, toMi, target, lap}]
 */
export function riddenFromRide(samples, req, planSections = []) {
  if (req.reverse)
    throw new Error(
      'This course is built from a descent of the road, so there is no ride up it to compare',
    );
  // The file's own elevation, over the same stretch as the plan (a match, a lap, the end points or
  // the whole file).
  const { target, device } = courseFromRide(samples, req.segment, {
    match: req.match,
    lap: req.lap,
    laps: req.laps,
    whole: req.whole,
    position: req.position,
  });
  if (!samples.some((s) => s.power != null && s.power > 0))
    throw new Error('This file has no power, so there is nothing to compare');
  const rider = req.rider;
  const phys = physicsOf(rider);
  const tempC = Number(req.env?.tempC ?? 20);
  const cap =
    req.env?.capKmh != null && req.env.capKmh !== ''
      ? Number(req.env.capKmh)
      : (val(rider.descentCapKmh?.twisty) ?? 29);
  const act = actualOnCourse(samples, device);
  const p1 = act.sec.map((x) => x.power);

  // Model time at the ride's own power: the hand model, then dynamic with a loose and the rider's
  // cap.
  const dt = act.time.slice(1).map((t, i) => t - act.time[i]);
  const { course: cb, pieces } = rebin(device, 0.05 * MI);
  const runs = [
    {
      label: 'steady, 0.05 mi bins, 40 km/h cap (hand model)',
      time: simulate(cb, binAverage(act.power, dt, pieces), phys, {
        mode: 'steady',
        tempC,
        cap: 40 / 3.6,
      }).total,
    },
    {
      label: 'dynamic, 40 km/h cap',
      time: simulate(device, act.power, phys, { mode: 'dynamic', tempC, cap: 40 / 3.6 }).total,
    },
    {
      label: `dynamic, ${cap} km/h cap`,
      time: simulate(device, act.power, phys, { mode: 'dynamic', tempC, cap: cap / 3.6 }).total,
    },
  ].map((r) => ({ ...r, delta: r.time - act.total, pct: (r.time - act.total) / act.total }));
  const fit = fitClimbingScale(device, act.power, act.total, phys, {
    mode: 'dynamic',
    tempC,
    cap: cap / 3.6,
  });

  // Section by section. The plan's course is the device course stretched to the reference length,
  // with the same points, so a section's miles map back to the same point indices.
  const refLen = req.sections?.lengthMi ? req.sections.lengthMi * MI : target.lengthM;
  const course = scaleCourse(device, refLen);
  const step = course.s[1] - course.s[0];
  const last = course.s.length - 1;
  const idx = (mi) => Math.min(last, Math.max(0, Math.round((mi * MI) / step)));
  const sections = planSections.map((s, k) => {
    const a = idx(s.fromMi);
    const b = k === planSections.length - 1 ? last : idx(s.toMi);
    let e = 0;
    let t = 0;
    for (let i = a; i < b; i++) {
      e += act.power[i] * dt[i];
      t += dt[i];
    }
    return {
      name: s.name,
      fromMi: s.fromMi,
      toMi: s.toMi,
      plannedW: s.target?.normal ?? null,
      plannedLap: s.lap ?? null,
      riddenW: t > 0 ? e / t : null,
      riddenTime: act.time[b] - act.time[a],
      riddenLap: act.time[b],
    };
  });

  return {
    ridden: {
      time: act.total,
      ap: mean(p1),
      np: normalizedPower(p1),
      lengthMi: device.length / MI,
    },
    env: { tempC, capKmh: cap },
    runs,
    kappa: fit.kappa,
    sections,
  };
}
