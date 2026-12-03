// The web page's engine-side pieces: the browser loader, the plan request pipeline, plan against
// ridden, and the local static server. The page itself is checked in a browser (README).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { loadRideBytes, parseRideBytes, sniffFormat } from '../engine/io/bytes.js';
import { parseTcx } from '../engine/io/tcx.js';
import { parseSegmentSpec, planFromRide, rideSummary } from '../engine/plan/request.js';
import { riddenFromRide } from '../engine/review/ridden.js';
import { makePlan } from '../engine/plan/plan.js';
import { MI, FT } from '../engine/format.js';
import { createStaticServer } from '../scripts/serve.mjs';
import { aug12Samples, mtCharlie, readJson } from './helpers.js';

const enc = (s) => new TextEncoder().encode(s);
const gzip = async (bytes) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  );

// A two-point ride as TCX, and a two-point GPX track.
const trackpoint = (time, alt, dist, watts) =>
  `<Trackpoint><Time>${time}</Time><AltitudeMeters>${alt}</AltitudeMeters>` +
  `<DistanceMeters>${dist}</DistanceMeters>` +
  `<Extensions><TPX><Watts>${watts}</Watts></TPX></Extensions></Trackpoint>`;
const TCX_HEAD =
  '<?xml version="1.0"?><TrainingCenterDatabase><Activities><Activity>' +
  '<Lap StartTime="2026-08-12T16:00:00Z"><Track>';
const TCX = `${TCX_HEAD}
  ${trackpoint('2026-08-12T16:00:00Z', '259.1', '0', '240')}
  ${trackpoint('2026-08-12T16:00:01Z', '259.3', '3.2', '245')}
  </Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
const GPX =
  '<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>' +
  '<trkpt lat="37.0" lon="-122.0"><ele>100</ele></trkpt>' +
  '<trkpt lat="37.001" lon="-122.0"><ele>110</ele></trkpt>' +
  '</trkseg></trk></gpx>';

test('bytes loader: same samples as the text parser, plain or gzipped, named or not', async () => {
  const want = parseTcx(TCX).samples;
  assert.deepEqual(parseRideBytes(enc(TCX), 'ride.tcx').samples, want);
  assert.deepEqual((await loadRideBytes(await gzip(enc(TCX)), 'ride.tcx.gz')).samples, want);
  assert.deepEqual(
    (await loadRideBytes((await gzip(enc(TCX))).buffer, 'download')).samples,
    want,
    'gzip found by magic number, format by content',
  );
  const g = await loadRideBytes(enc(GPX), 'route');
  assert.equal(g.format, 'gpx');
  assert.ok(Math.abs(g.samples[1].dist - 111.2) < 0.5);
});

test('bytes loader: format sniffing and a clear error for anything else', () => {
  const fitHead = new Uint8Array(14);
  fitHead.set([0x2e, 0x46, 0x49, 0x54], 8);
  assert.equal(sniffFormat(fitHead, 'activity'), 'fit');
  assert.equal(sniffFormat(enc('x'), 'A.FIT.GZ'), 'fit');
  assert.throws(() => sniffFormat(enc('hello'), 'notes.txt'), /FIT, TCX or GPX/);
});

test('segment spec reads the CLI form', () => {
  const t = parseSegmentSpec('length=4.027mi,start=850ft,end=1934ft,time=26:43');
  assert.ok(Math.abs(t.lengthM - 4.027 * MI) < 1e-9);
  assert.ok(Math.abs(t.startAltM - 850 * FT) < 1e-9);
  assert.equal(t.elapsedS, 1603);
  assert.throws(() => parseSegmentSpec('length=4mi,gain=1100ft'), /net=/);
  assert.throws(() => parseSegmentSpec('length=4mi'), /elevations|net climb/);
});

const george = readJson('rider/george.json');
const sections = readJson('mt-charlie/sections.json');
const req = {
  segment: 'length=4.027mi,start=850ft,end=1934ft',
  name: 'Mountain Charlie',
  sections,
  rider: george,
  env: { mode: 'dynamic', tempC: 13, massStart: true },
};
const samples = aug12Samples();
const out = planFromRide(samples, req);

test('plan request = the CLI pipeline: Mt Charlie, 13 °C, mass start, dynamic picks smooth at ~22:05', () => {
  assert.equal(out.error, null);
  assert.equal(out.plan.chosen, 'smooth');
  assert.equal(out.plan.days.normal.CP, 232, 'normal = median of the five ceiling fits');
  const M = mtCharlie();
  const direct = makePlan(M.course, M.sections, george, {
    mode: 'dynamic',
    tempC: 13,
    massStart: true,
  });
  assert.equal(
    out.plan.days.normal.time,
    direct.days.normal.time,
    'same course, sections and options as the CLI',
  );
  assert.ok(
    Math.abs(out.plan.days.normal.time - (22 * 60 + 5)) < 2,
    `normal day ${out.plan.days.normal.time}`,
  );
  assert.ok(
    Math.abs(out.device.scale - 1.019) < 0.002,
    'device measured the climb ~1.9% longer than Strava',
  );
  assert.equal(out.profile.mi.length, out.profile.ft.length);
  assert.ok(Math.abs(out.profile.mi.at(-1) - 4.027) < 1e-6);
});

test('plan request: failures still report what was found, and say which step failed', () => {
  const noSec = planFromRide(samples, { ...req, sections: { lengthMi: 4.027 } });
  assert.equal(noSec.stage, 'sections');
  assert.match(noSec.error, /sections/);
  assert.ok(noSec.found.length >= 1);
  const gap = planFromRide(samples, {
    ...req,
    sections: {
      lengthMi: 4.027,
      sections: [
        { name: 'A', fromMi: 0, toMi: 2 },
        { name: 'B', fromMi: 2.1, toMi: 4.027 },
      ],
    },
  });
  assert.match(gap.error, /don't meet/);
  const lost = planFromRide(samples, { ...req, segment: { lengthM: 4.027 * MI, startAltM: 3000 } });
  assert.equal(lost.stage, 'find');
  assert.match(lost.error, /No stretch/);
});

test('plan request: automatic sections report how many typed boundaries they match', () => {
  const a = planFromRide(samples, { ...req, auto: true });
  assert.equal(a.error, null);
  assert.ok(a.auto.matched.hits >= 9, `${a.auto.matched.hits} of ${a.auto.matched.of}`);
});

test('plan against ridden: totals match climbcard check, sections add up to the ridden time', () => {
  const rd = riddenFromRide(samples, req, out.plan.sections);
  assert.ok(Math.abs(rd.ridden.time - (27 * 60 + 9)) < 1, `ridden ${rd.ridden.time}`);
  assert.equal(rd.runs.length, 3);
  assert.ok(Math.abs(rd.kappa - 0.964) < 0.002, `kappa ${rd.kappa}`);
  assert.equal(rd.sections.length, out.plan.sections.length);
  assert.ok(Math.abs(rd.sections.reduce((a, s) => a + s.riddenTime, 0) - rd.ridden.time) < 1e-6);
  assert.equal(rd.sections.at(-1).riddenLap, rd.ridden.time);
});

test('ride summary for the file card', () => {
  const s = rideSummary({ format: 'tcx', start: null, samples, laps: [] });
  assert.ok(s.hasPower && s.hasAlt);
  assert.ok(s.overview.mi.length > 100 && s.overview.mi.length <= 700);
});

function get(port, path, { host = `127.0.0.1:${port}`, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const r = httpRequest(
      { host: '127.0.0.1', port, path, method, headers: { Host: host } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res));
      },
    );
    r.on('error', reject);
    r.end();
  });
}

test('static server: local only, serves the page with its policy, refuses hidden files and other hosts', async () => {
  const server = createStaticServer({ port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port, address } = server.address();
  try {
    assert.equal(address, '127.0.0.1');
    const page = await get(port, '/web/index.html');
    assert.equal(page.statusCode, 200);
    // The page may fetch from itself and the USGS elevation service, nothing else.
    assert.match(
      page.headers['content-security-policy'],
      /connect-src 'self' https:\/\/elevation\.nationalmap\.gov;/,
    );
    assert.equal(
      (await get(port, '/engine/plan/plan.js')).headers['content-type'],
      'text/javascript; charset=utf-8',
    );
    assert.equal((await get(port, '/')).headers.location, '/web/');
    assert.equal(
      (await get(port, '/web/index.html', { host: `localhost:${port}` })).statusCode,
      200,
    );
    assert.equal(
      (await get(port, '/web/index.html', { host: `evil.example:${port}` })).statusCode,
      403,
    );
    assert.equal((await get(port, '/.git/config')).statusCode, 404);
    assert.equal((await get(port, '/web/%2e%2e/%2e%2e/etc/passwd')).statusCode, 404);
    assert.equal((await get(port, '/web/index.html', { method: 'POST' })).statusCode, 405);
  } finally {
    server.close();
  }
});

test('plan against ridden uses the same window as the plan (a lap), and refuses a reversed course', () => {
  const D = samples.filter((s) => s.dist !== null).at(-1).dist;
  const lapReq = { ...req, segment: {}, lap: 1, laps: [0] };
  const lapOut = planFromRide(samples, lapReq);
  assert.equal(lapOut.error, null);
  assert.equal(lapOut.placed.by, 'lap');
  const rd = riddenFromRide(samples, lapReq, lapOut.plan.sections);
  assert.ok(
    Math.abs(rd.ridden.lengthMi * MI - (D - samples.find((s) => s.dist !== null).dist)) < 5,
    'lap 1 is the whole file',
  );
  assert.throws(() => riddenFromRide(samples, { ...lapReq, reverse: true }, []), /descent/);
});

test('ride summary: lap list for the page, and no duration for an untimed GPX route', async () => {
  const s = rideSummary({ format: 'tcx', start: null, samples, laps: [0, 600] });
  assert.equal(s.laps, 2);
  assert.equal(s.lapList[1].n, 2);
  assert.ok(s.lapList[1].distMi > 0 && s.lapList[1].startMi > 0);
  const route = await loadRideBytes(
    enc(
      GPX.replaceAll('trkpt', 'rtept')
        .replace('<trk><trkseg>', '<rte>')
        .replace('</trkseg></trk>', '</rte>'),
    ),
    'route.gpx',
  );
  assert.equal(rideSummary(route).durationS, 0);
});
