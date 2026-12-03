import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTcx } from '../engine/io/tcx.js';
import { parseGpx } from '../engine/io/gpx.js';
import { loadRideFile } from '../engine/io/load.js';
import { parseFit } from '../engine/io/fit.js';

test('TCX trackpoints with power, HR and distance', () => {
  // Two points: plain TPX extensions on the first, ns3-prefixed on the second.
  const xml =
    '<TrainingCenterDatabase><Activities><Activity>' +
    '<Lap StartTime="2026-08-12T16:00:00Z"><Track>\n' +
    '  <Trackpoint><Time>2026-08-12T16:00:00Z</Time><AltitudeMeters>259.1</AltitudeMeters>' +
    '<DistanceMeters>0</DistanceMeters><HeartRateBpm><Value>150</Value></HeartRateBpm>' +
    '<Extensions><TPX><Speed>3.2</Speed><Watts>240</Watts></TPX></Extensions></Trackpoint>\n' +
    '  <Trackpoint><Time>2026-08-12T16:00:01Z</Time><AltitudeMeters>259.3</AltitudeMeters>' +
    '<DistanceMeters>3.2</DistanceMeters><HeartRateBpm><Value>151</Value></HeartRateBpm>' +
    '<Extensions><ns3:TPX><ns3:Speed>3.1</ns3:Speed><ns3:Watts>245</ns3:Watts></ns3:TPX>' +
    '</Extensions></Trackpoint>\n' +
    '  </Track></Lap></Activity></Activities></TrainingCenterDatabase>';
  const r = parseTcx(xml);
  assert.equal(r.samples.length, 2);
  assert.deepEqual(
    [r.samples[1].t, r.samples[1].dist, r.samples[1].power, r.samples[1].hr],
    [1, 3.2, 245, 151],
  );
  assert.deepEqual(r.laps, [0]);
});

test('GPX distance comes from positions', () => {
  const xml = `<gpx><trk><trkseg>
    <trkpt lat="37.0" lon="-122.0"><ele>100</ele></trkpt>
    <trkpt lat="37.001" lon="-122.0"><ele>110</ele></trkpt>
  </trkseg></trk></gpx>`;
  const r = parseGpx(xml);
  assert.ok(Math.abs(r.samples[1].dist - 111.2) < 0.5, `${r.samples[1].dist}`);
});

test('GPX: self-closing points and single-quoted attributes each stay one point', () => {
  const xml =
    '<gpx><trk><trkseg><trkpt lat="37.1" lon="-122.1"/>' +
    '<trkpt lat="37.2" lon="-122.2"><ele>100</ele></trkpt>' +
    "<trkpt lat='37.3' lon='-122.3'><ele>110</ele></trkpt></trkseg></trk></gpx>";
  const r = parseGpx(xml);
  assert.deepEqual(
    r.samples.map((x) => [x.lat, x.alt]),
    [
      [37.1, null],
      [37.2, 100],
      [37.3, 110],
    ],
  );
});

/** Tiny FIT writer for tests: file id, one big-endian record definition, records, one lap. */
function syntheticFit() {
  const out = [];
  const u8 = (...b) => out.push(...b);
  const be = (v, n) => {
    for (let i = n - 1; i >= 0; i--) out.push((v >>> (8 * i)) & 0xff);
  };
  const le = (v, n) => {
    for (let i = 0; i < n; i++) out.push((v >>> (8 * i)) & 0xff);
  };
  // file_id (global 0), little-endian: field 0 "type", enum.
  u8(0x40, 0, 0);
  le(0, 2);
  u8(1, 0, 1, 0x00);
  u8(0x00, 4); // activity
  // record (global 20), big-endian: timestamp, distance, altitude, power, heart rate, latitude.
  u8(0x41, 0, 1);
  be(20, 2);
  u8(6, 253, 4, 0x86, 5, 4, 0x86, 2, 2, 0x84, 7, 2, 0x84, 3, 1, 0x02, 0, 4, 0x85);
  const T = 1000000030; // low 5 bits = 30, so the third record's compressed timestamp rolls over
  const rec = (dist, altM, power, hr, latDeg) => {
    be(dist * 100, 4);
    be((altM + 500) * 5, 2);
    be(power, 2);
    u8(hr);
    be(Math.round((latDeg * 2 ** 31) / 180), 4);
  };
  u8(0x01);
  be(T, 4);
  rec(0, 250, 240, 150, 37.1);
  u8(0x80 | (1 << 5) | ((T + 1) & 0x1f));
  be(0xffffffff, 4);
  rec(4, 250.4, 0xffff, 151, 37.1001); // compressed ts, timestamp field invalid, no power
  u8(0x80 | (1 << 5) | ((T + 2) & 0x1f));
  be(0xffffffff, 4);
  rec(8, 250.8, 250, 152, 37.1002);
  // lap (global 19), little-endian: start_time.
  u8(0x42, 0, 0);
  le(19, 2);
  u8(1, 2, 4, 0x86);
  u8(0x02);
  le(T, 4);
  const data = Uint8Array.from(out);
  const h = new Uint8Array(14);
  const dv = new DataView(h.buffer);
  dv.setUint8(0, 14);
  dv.setUint8(1, 0x20);
  dv.setUint16(2, 2134, true);
  dv.setUint32(4, data.length, true);
  h.set([0x2e, 0x46, 0x49, 0x54], 8);
  return Uint8Array.from([...h, ...data, 0, 0]);
}

test('FIT: big- and little-endian definitions, compressed timestamps with rollover, invalid values', () => {
  const r = parseFit(syntheticFit());
  assert.equal(r.fileType, 'activity');
  assert.deepEqual(
    r.samples.map((x) => x.t),
    [0, 1, 2],
  );
  assert.deepEqual(
    r.samples.map((x) => x.dist),
    [0, 4, 8],
  );
  assert.deepEqual(
    r.samples.map((x) => Math.round(x.alt * 10) / 10),
    [250, 250.4, 250.8],
  );
  assert.deepEqual(
    r.samples.map((x) => x.power),
    [240, null, 250],
  );
  assert.deepEqual(
    r.samples.map((x) => x.hr),
    [150, 151, 152],
  );
  assert.ok(Math.abs(r.samples[2].lat - 37.1002) < 1e-6);
  assert.deepEqual(r.laps, [0]);
});
