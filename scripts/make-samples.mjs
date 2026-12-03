#!/usr/bin/env node
// Write the sample rides in examples/ as TCX files from the trimmed test fixtures, so anyone can
// try the planner (CLI or web page) without a ride file of their own. Each sample keeps time,
// distance, altitude, power, heart rate and speed, and the lap presses; there are no GPS positions.
//
//   node scripts/make-samples.mjs
//
// The samples are the author's own rides (Garmin Edge, 2026), the same data the golden tests use.

import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const SAMPLES = [
  {
    fixture: 'mt-charlie/aug12-climb.json',
    sections: 'mt-charlie/sections.json',
    out: 'mt-charlie',
    date: '2026-08-12',
    name: 'Mountain Charlie',
  },
  {
    fixture: 'diablo/nov21-climb.json',
    sections: 'diablo/sections.json',
    out: 'diablo-north-gate',
    date: '2026-11-21',
    name: 'Diablo North Gate',
  },
  {
    fixture: 'hamilton/nov26-climb.json',
    sections: 'hamilton/sections.json',
    out: 'mt-hamilton',
    date: '2026-11-26',
    name: 'Mt Hamilton',
  },
];

const r = (x, k) => Math.round(x * k) / k;
/** `<tag>value</tag>`, or nothing when the value is missing. */
const el = (tag, v) => (v != null ? `<${tag}>${v}</${tag}>` : '');
const xmlEscape = (s) =>
  String(s).replace(
    /[<>&"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c],
  );

for (const s of SAMPLES) {
  const f = JSON.parse(readFileSync(new URL(`fixtures/${s.fixture}`, root), 'utf8'));
  const idx = Object.fromEntries(f.fields.map((k, i) => [k, i]));
  const t0 = Date.parse(`${s.date}T17:00:00Z`);
  const iso = (t) => new Date(t0 + Math.round(t * 1000)).toISOString();
  const rows = f.samples;
  // Lap starts in seconds from the first sample (the fixture's lap presses), or one lap.
  const starts = (f.laps ?? [0]).filter((t, i, a) => i === 0 || t > a[i - 1]);
  const laps = starts.map((st, i) =>
    rows.filter((x) => x[idx.t] >= st && (i === starts.length - 1 || x[idx.t] < starts[i + 1])),
  );
  const tp = (x) => {
    const p = x[idx.power];
    const hr = x[idx.hr];
    const v = x[idx.speed];
    const alt = x[idx.alt];
    const dist = x[idx.dist];
    const tpx =
      el('ns3:Speed', v != null ? r(v, 1000) : null) +
      el('ns3:Watts', p != null ? Math.round(p) : null);
    const ext = p != null || v != null ? `<Extensions><ns3:TPX>${tpx}</ns3:TPX></Extensions>` : '';
    return (
      `<Trackpoint><Time>${iso(x[idx.t])}</Time>` +
      el('AltitudeMeters', alt != null ? r(alt, 10) : null) +
      el('DistanceMeters', dist != null ? r(dist, 10) : null) +
      el('HeartRateBpm', hr != null ? `<Value>${hr}</Value>` : null) +
      `${ext}</Trackpoint>`
    );
  };
  const lapXml = laps
    .filter((l) => l.length)
    .map((l) => {
      const dur = l.at(-1)[idx.t] - l[0][idx.t];
      const dist = (l.at(-1)[idx.dist] ?? 0) - (l[0][idx.dist] ?? 0);
      const head =
        `<Lap StartTime="${iso(l[0][idx.t])}">` +
        `<TotalTimeSeconds>${r(dur, 10)}</TotalTimeSeconds>` +
        `<DistanceMeters>${r(dist, 10)}</DistanceMeters>` +
        '<Calories>0</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>';
      return `${head}<Track>\n${l.map(tp).join('\n')}\n</Track></Lap>`;
    })
    .join('\n');
  const note =
    `Sample ride for ride-planner, made by scripts/make-samples.mjs from fixtures/${s.fixture}: ` +
    `${f.source} No GPS positions.`;
  const ns = 'http://www.garmin.com/xmlschemas';
  const tcd =
    `<TrainingCenterDatabase xmlns="${ns}/TrainingCenterDatabase/v2" ` +
    `xmlns:ns3="${ns}/ActivityExtension/v2">`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${xmlEscape(note)} -->
${tcd}
<Activities><Activity Sport="Biking"><Id>${iso(0)}</Id>
${lapXml}
</Activity></Activities></TrainingCenterDatabase>
`;
  writeFileSync(new URL(`examples/${s.out}.tcx`, root), xml);
  // The sections file, with the climb's name first so plans are titled with it.
  const sec = JSON.parse(readFileSync(new URL(`fixtures/${s.sections}`, root), 'utf8'));
  writeFileSync(
    new URL(`examples/${s.out}-sections.json`, root),
    `${JSON.stringify({ name: s.name, ...sec }, null, 2)}\n`,
  );
  const lapCount = laps.filter((l) => l.length).length;
  console.log(
    `examples/${s.out}.tcx: ${rows.length} points, ${lapCount} lap(s), ` +
      `${(xml.length / 1024).toFixed(0)} KB`,
  );
}
