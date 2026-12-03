// DEM elevation, route files and the two-source elevation check (placing any climb).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demElevations } from '../engine/elev/dem.js';
import {
  compareElevation,
  describeComparison,
  linePoints,
  withDemElevation,
} from '../engine/course/elevation.js';
import { courseFromFile, selectWindow, planFromRideAsync } from '../engine/plan/request.js';
import { readJson } from './helpers.js';

// A straight road heading north from 37.0, -122.0: 3 km, climbing 6% after the first kilometre.
const M_PER_DEG = 111195;
const road = (d) => (d < 1000 ? 100 : 100 + 0.06 * (d - 1000));
function route({ withAlt = false, step = 25 } = {}) {
  const s = [];
  for (let d = 0; d <= 3000; d += step)
    s.push({
      t: null,
      dist: null,
      alt: withAlt ? road(d) : null,
      lat: 37 + d / M_PER_DEG,
      lon: -122,
      power: null,
      hr: null,
      cad: null,
      speed: null,
      temp: null,
    });
  let prev = null;
  let acc = 0;
  for (const p of s) {
    if (prev) acc += (p.lat - prev.lat) * M_PER_DEG;
    p.dist = acc;
    prev = p;
  }
  return s;
}
// A fake USGS service: answers from the road function, counts requests, can fail once.
function fakeUsgs({ failFirst = false, offset = 0 } = {}) {
  let calls = 0;
  const fn = async (url, init) => {
    calls++;
    if (failFirst && calls === 1) return { ok: false, status: 502 };
    const geom = JSON.parse(new URLSearchParams(init.body).get('geometry'));
    const samples = geom.points.map(([lon, lat], i) => ({
      locationId: i,
      value: String(road((lat - 37) * M_PER_DEG) + offset),
      resolution: 1,
    }));
    return { ok: true, json: async () => ({ samples }) };
  };
  return { fn, calls: () => calls };
}

test('DEM lookups batch, cache, and retry a dropped request', async () => {
  const pts = linePoints(route(), 0, 3000, 10);
  const svc = fakeUsgs({ failFirst: true });
  const cache = new Map();
  const r = await demElevations(pts, { fetch: svc.fn, cache, retries: 2 });
  assert.equal(r.z.length, pts.length);
  assert.ok(Math.abs(r.z.at(-1) - road(3000)) < 0.5);
  const calls = svc.calls();
  assert.equal(calls, 1 + Math.ceil(pts.length / 200)); // one failure, then 200-point batches
  const again = await demElevations(pts, { fetch: svc.fn, cache });
  assert.equal(svc.calls(), calls, 'second lookup comes from the cache');
  assert.equal(again.fetched, 0);
});

test('a route with no elevation is planned on the DEM, from the whole file', async () => {
  const r = await courseFromFile(route(), null, { whole: true, dem: { fetch: fakeUsgs().fn } });
  assert.equal(r.elevSource, 'dem');
  assert.ok(Math.abs(r.device.length - 3000) < 20);
  assert.ok(
    Math.abs(r.device.z.at(-1) - r.device.z[0] - 120) < 3,
    `${r.device.z.at(-1) - r.device.z[0]}`,
  );
  assert.equal(r.device.source, 'dem');
});

test('searching a file with no elevation says to place it by end points or the whole file, with USGS', () => {
  assert.throws(
    () => selectWindow(route(), 'length=1mi,start=100m,end=200m'),
    /end points.*whole file.*USGS elevation/,
  );
});

test('both sources: the file is planned on and the DEM checks it', async () => {
  const r = await courseFromFile(route({ withAlt: true }), null, {
    whole: true,
    elev: 'both',
    dem: { fetch: fakeUsgs({ offset: 5 }).fn },
  });
  assert.equal(r.elevSource, 'file');
  assert.ok(Math.abs(r.comparison.scale) < 0.01);
  assert.equal(r.comparison.levelShifts.length, 0, 'a constant offset is not a level shift');
});

test('the elevation check finds a level shift, spikes and a scale disagreement', () => {
  const s = [];
  for (let x = 0; x <= 5000; x += 10) s.push(x);
  const base = s.map((x) => 100 + 0.05 * x);
  const shifted = { s, z: base.map((z, i) => z + (s[i] > 2500 ? 15 : 0)) };
  assert.equal(compareElevation({ s, z: base }, shifted).levelShifts.length, 1);
  const spiky = { s, z: base.map((z, i) => z + (s[i] > 1000 && s[i] < 1060 ? 8 : 0)) };
  assert.ok(compareElevation({ s, z: base }, spiky).spikes.length >= 1);
  const scaled = { s, z: base.map((z) => 100 + (z - 100) * 1.05) };
  const c = compareElevation({ s, z: base }, scaled);
  assert.ok(c.scaleFlag && Math.abs(c.scale - 0.05) < 0.005);
});

test("withDemElevation keeps a ride's other fields", async () => {
  const ride = route({ withAlt: true }).map((p, i) => ({ ...p, t: i, power: 200 }));
  const r = await withDemElevation(ride, { fetch: fakeUsgs({ offset: 3 }).fn });
  assert.ok(r.samples.every((p) => p.power === 200 || p.power === null));
  assert.ok(Math.abs(r.samples[10].alt - (road(r.samples[10].dist) + 3)) < 0.5);
});

test('planFromRideAsync plans a route file end to end', async () => {
  const out = await planFromRideAsync(route(), {
    whole: true,
    auto: true,
    rider: readJson('rider/george.json'),
    env: { mode: 'steady', tempC: 15 },
    dem: { fetch: fakeUsgs().fn },
  });
  assert.equal(out.error, null);
  assert.equal(out.elevation.source, 'dem');
  assert.ok(out.plan.days.normal.time > 0);
  assert.ok(out.start.lat > 36.99 && out.start.lat < 37.01);
});

// ---------- what the web page reads from a plan (the segment options on the page) ----------

const george = readJson('rider/george.json');
const autoReq = { auto: true, rider: george, env: { mode: 'steady', tempC: 15 } };

test("plan output says where the course came from, in the file's own miles, and where to press lap", async () => {
  const out = await planFromRideAsync(route({ withAlt: true }), {
    ...autoReq,
    whole: true,
    elev: 'both',
    dem: { fetch: fakeUsgs({ offset: 6 }).fn },
  });
  assert.equal(out.error, null);
  assert.equal(out.placed.by, 'whole');
  assert.ok(Math.abs(out.span.startMi) < 1e-9 && Math.abs(out.span.endMi * 1609.344 - 3000) < 20);
  assert.equal(
    out.start.elevSource,
    'USGS',
    'the start elevation comes from the DEM when there is one',
  );
  assert.ok(Math.abs(out.start.elevFt * 0.3048 - 106) < 0.5);
  const fileOnly = await planFromRideAsync(route({ withAlt: true }), { ...autoReq, whole: true });
  assert.equal(fileOnly.start.elevSource, null);
  assert.ok(Math.abs(fileOnly.start.elevFt * 0.3048 - 100) < 0.5);
});

test('a reversed course is shaded on the file where it really is', () => {
  // The road ridden downhill: the same points in reverse order, with times.
  const down = route({ withAlt: true })
    .reverse()
    .map((p, i, a) => ({ ...p, t: i, dist: 3000 - p.dist }));
  const w = selectWindow(down, null, { whole: true, reverse: true });
  assert.ok(Math.abs(w.span.startDist) < 1e-6 && Math.abs(w.span.endDist - 3000) < 1);
  const pos = selectWindow(down, null, {
    reverse: true,
    position: { start: [37 + 1000 / M_PER_DEG, -122], end: [37 + 2000 / M_PER_DEG, -122] },
  });
  // Up the road the climb runs from 1 km to 2 km; on the downhill file that is 1 km to 2 km from
  // its start too.
  assert.ok(
    Math.abs(pos.pick.startDist - 1000) < 30 && Math.abs(pos.pick.endDist - 2000) < 30,
    `${pos.pick.startDist} ${pos.pick.endDist}`,
  );
  assert.ok(
    Math.abs(pos.span.startDist - 1000) < 30 && Math.abs(pos.span.endDist - 2000) < 30,
    `${pos.span.startDist} ${pos.span.endDist}`,
  );
});

test('the elevation check can word its scale advice for the page', () => {
  const s = [0, 1000, 2000];
  const c = compareElevation({ s, z: [0, 50, 100] }, { s, z: [0, 55, 110] });
  assert.match(describeComparison(c, 'a', 'b').join(' '), /net=/);
  assert.match(
    describeComparison(c, 'a', 'b', { scaleHint: 'Type the net climb.' }).join(' '),
    /Type the net climb\./,
  );
});

test('an unreachable elevation service is named in the error', async () => {
  const offline = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    demElevations(linePoints(route(), 0, 500, 50), { fetch: offline, retries: 1 }),
    /Couldn't reach the USGS elevation service \(Failed to fetch\)/,
  );
});

test('a placement error is reported as finding the segment, a DEM failure as elevation', async () => {
  const lap = await planFromRideAsync(
    route({ withAlt: true }).map((p, i) => ({ ...p, t: i })),
    { ...autoReq, segment: {}, lap: 3, laps: [0], elev: 'both', dem: { fetch: fakeUsgs().fn } },
  );
  assert.equal(lap.stage, 'find');
  assert.match(lap.error, /Lap 3/);
  const down = await planFromRideAsync(route(), {
    ...autoReq,
    whole: true,
    elev: 'dem',
    dem: {
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
      retries: 1,
    },
  });
  assert.equal(down.stage, 'elevation');
  assert.match(down.error, /USGS/);
});
