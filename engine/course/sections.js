// Sections: typed by the rider and classified (design §5.4).
// Automatic sectioning from the fine plan lives in plan/autosection.js.

export const MI = 1609.344;

/** Steepest grade over any window of `winM` metres between course points a and b. */
export function steepest(course, a, b, winM = 100) {
  const step = course.s[1] - course.s[0];
  const w = Math.max(1, Math.round(winM / step));
  let best = -Infinity;
  let at = a;
  for (let i = a; i + w <= b; i++) {
    const g = (course.z[i + w] - course.z[i]) / (course.s[i + w] - course.s[i]);
    if (g > best) {
      best = g;
      at = i;
    }
  }
  if (best === -Infinity) best = (course.z[b] - course.z[a]) / (course.s[b] - course.s[a] || 1);
  return { grade: best, atM: course.s[at] };
}

/**
 * A sections file in miles: sections typed in kilometres (fromKm/toKm, lengthKm) are converted, so
 * the rest of the engine reads miles either way.
 * @param {{lengthMi?:number, lengthKm?:number, sections?:object[]}} file
 */
export function sectionsInMiles(file = {}) {
  const km = (x) => (x == null || x === '' ? x : (Number(x) * 1000) / MI);
  const out = { ...file };
  if (out.lengthMi == null && out.lengthKm != null) out.lengthMi = km(out.lengthKm);
  if (Array.isArray(out.sections)) {
    out.sections = out.sections.map((s) => ({
      ...s,
      fromMi: s.fromMi ?? km(s.fromKm),
      toMi: s.toMi ?? km(s.toKm),
    }));
  }
  return out;
}

/**
 * Turn typed sections ({name, fromMi, toMi, cap?, kick?, cls?}) into course index ranges with
 * stats.
 * Sections must start at mile 0 and meet end to end (a gap would have no target power). The last
 * section runs to the end of the course whatever its toMi says.
 */
export function typedSections(course, typed) {
  const step = course.s[1] - course.s[0];
  const last = course.s.length - 1;
  const TOL_MI = 0.005;
  if (!typed.length) throw new Error('No sections');
  if (Math.abs(typed[0].fromMi) > TOL_MI)
    throw new Error(
      `The first section, "${typed[0].name}", starts at mile ${typed[0].fromMi}, not 0`,
    );
  typed.forEach((t, k) => {
    const prev = typed[k - 1];
    if (prev && Math.abs(prev.toMi - t.fromMi) > TOL_MI) {
      throw new Error(
        `Sections "${prev.name}" and "${t.name}" don't meet: one ends at mile ${prev.toMi}, ` +
          `the next starts at ${t.fromMi}`,
      );
    }
  });
  const at = (mi) => Math.min(last, Math.round((mi * MI) / step));
  const secs = typed.map((t, k) => ({
    ...t,
    a: at(t.fromMi),
    b: k === typed.length - 1 ? last : at(typed[k + 1].fromMi),
  }));
  return classify(course, secs);
}

/** Add length, mean grade, steepest 100 m and a class to each section. */
export function classify(course, secs) {
  const out = secs.map((s) => {
    const len = course.s[s.b] - course.s[s.a];
    const mean = (course.z[s.b] - course.z[s.a]) / len;
    const st = steepest(course, s.a, s.b);
    return { ...s, lengthM: len, meanGrade: mean, steepGrade: st.grade, steepAtM: st.atM };
  });
  out.forEach((s, k) => {
    if (s.cls) return;
    const prev = out[k - 1];
    const next = out[k + 1];
    const short = s.lengthM < 0.3 * MI;
    const g = s.meanGrade;
    if (s.kick && k === out.length - 1) s.cls = 'finish';
    else if (short && g < 0.01 && prev && next && prev.meanGrade > 0.03 && next.meanGrade > 0.03)
      s.cls = 'dip';
    else if (g <= -0.02) s.cls = 'descent';
    else if (s.steepGrade >= 0.12 && s.lengthM < 0.4 * MI) s.cls = 'wall';
    else if (
      short &&
      prev &&
      next &&
      g > prev.meanGrade + 0.01 &&
      g > next.meanGrade + 0.01 &&
      g >= 0.05
    )
      s.cls = 'kicker';
    else if (
      prev &&
      next &&
      g >= 0.01 &&
      g <= prev.meanGrade - 0.025 &&
      g <= next.meanGrade - 0.025
    )
      s.cls = 'bench';
    else if (g >= 0.08) s.cls = 'steep';
    else if (g >= 0.03) s.cls = 'climb';
    else if (g >= 0.01) s.cls = 'false flat';
    else s.cls = 'flat';
  });
  return out;
}

/** Climbing classes: the optimizer never plans these below 60% of CP. */
export const CLIMBING = new Set(['climb', 'steep', 'wall', 'kicker']);
