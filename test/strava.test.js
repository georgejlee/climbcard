// The Strava segment connector, with a fake API (no network, no account).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSegmentRef,
  stravaClient,
  streamsToSamples,
  segmentTarget,
  windowByPosition,
} from '../engine/strava/segment.js';
import { courseFromRide } from '../engine/plan/request.js';

const M_PER_DEG = 111195;
// A loop ride: out north 4 km on a climb, back down the same road, then out again 2 km.
function ride() {
  const s = [];
  let t = 0;
  const leg = (from, to, step) => {
    for (let y = from; step > 0 ? y <= to : y >= to; y += step, t++) s.push({ t, y });
  };
  leg(0, 4000, 10);
  leg(3990, 0, -20);
  leg(10, 2000, 10);
  let d = 0;
  return s.map((p, i) => {
    if (i) d += Math.abs(p.y - s[i - 1].y);
    return {
      t: p.t,
      dist: d,
      alt: 100 + 0.06 * p.y,
      lat: 37 + p.y / M_PER_DEG,
      lon: -122,
      power: 220,
      hr: 160,
      cad: 85,
      speed: 5,
      temp: 12,
    };
  });
}
const segStreams = () => {
  const ll = [];
  const dist = [];
  const alt = [];
  for (let y = 1000; y <= 3000; y += 50) {
    ll.push([37 + y / M_PER_DEG, -122]);
    dist.push(y - 1000);
    alt.push(100 + 0.06 * y);
  }
  return { latlng: { data: ll }, distance: { data: dist }, altitude: { data: alt } };
};

test('segment links and ids parse', () => {
  assert.equal(parseSegmentRef('https://www.strava.com/segments/6860329'), 6860329);
  assert.equal(parseSegmentRef('strava.com/segments/646647?filter=overall'), 646647);
  assert.equal(parseSegmentRef(' 9501411 '), 9501411);
  assert.throws(() => parseSegmentRef('mt diablo'), /Not a Strava segment/);
});

test('the client sends the token and maps Strava errors to plain messages', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push([url, init.headers.Authorization]);
    if (url.endsWith('/segments/404')) return { ok: false, status: 404 };
    return {
      ok: true,
      status: 200,
      json: async () =>
        url.includes('streams') ? segStreams() : { id: 1, name: 'Test climb', distance: 2000 },
    };
  };
  const c = stravaClient({
    baseUrl: 'https://example.test/api/v3',
    getAccessToken: async () => 'tok',
    fetch: fetchFn,
  });
  assert.equal((await c.getSegment(1)).name, 'Test climb');
  await c.getSegmentStreams(1);
  assert.deepEqual(seen[0], ['https://example.test/api/v3/segments/1', 'Bearer tok']);
  assert.match(seen[1][0], /streams\?keys=latlng,distance,altitude&key_by_type=true$/);
  await assert.rejects(c.getSegment(404), /no such segment/);
});

test('streams become samples and a segment target', () => {
  const samples = streamsToSamples(segStreams());
  assert.equal(samples[0].dist, 0);
  assert.equal(samples.at(-1).dist, 2000);
  const t = segmentTarget({ distance: 2000 }, samples);
  assert.equal(t.lengthM, 2000);
  assert.ok(Math.abs(t.netM - 120) < 1e-9);
});

test('a segment is placed on the rider’s file by position, on the first pass up', () => {
  const r = ride();
  const st = segStreams();
  const start = st.latlng.data[0];
  const end = st.latlng.data.at(-1);
  const w = windowByPosition(r, start, end);
  assert.ok(
    Math.abs(w.startDist - 1000) < 15 && Math.abs(w.endDist - 3000) < 15,
    `${w.startDist}–${w.endDist}`,
  );
  // The descent passes the end before the start; reversed, the climb is found on the way down.
  assert.throws(() => windowByPosition(r, [37.5, -122], end), /never comes within/);
  const c = courseFromRide(r, { lengthM: 2000 }, { position: { start, end } });
  assert.ok(Math.abs(c.device.length - 2000) < 30);
  assert.ok(c.device.z.at(-1) - c.device.z[0] > 110);
});
