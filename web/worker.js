// Web Worker: parses the ride file and runs the engine off the page's thread (design 11.3).
// Messages in:  {type:'load', id, name, bytes}  {type:'plan', seq, id, req}
//               {type:'check', seq, id, req, sections}
// Messages out: {type:'loaded', id, info}  {type:'plan', seq, result, ms}
//               {type:'check', seq, result, ms}  {type:'progress', seq, done, total} (USGS lookups)
//               {type:'error', seq?, id?, message}
//
// USGS elevation (req.elev 'dem' or 'both') is the one network call: the climb's positions go to
// the USGS 3DEP elevation service, and nothing else. Answers are kept in memory while the page is
// open, so re-planning after an edit doesn't ask again.

import { loadRideBytes } from '../engine/io/bytes.js';
import { planFromRide, planFromRideAsync, rideSummary } from '../engine/plan/request.js';
import { riddenFromRide } from '../engine/review/ridden.js';

const rides = new Map(); // id -> parsed ride (only the latest file is kept)
const demCache = new Map(); // "usgs3dep:lat,lon" -> {z, resM}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'load') {
      const parsed = await loadRideBytes(m.bytes, m.name);
      if (!parsed.samples.length) throw new Error('No track points in this file');
      rides.clear();
      rides.set(m.id, parsed);
      self.postMessage({ type: 'loaded', id: m.id, info: rideSummary(parsed) });
      return;
    }
    const ride = rides.get(m.id);
    if (!ride) throw new Error('The ride file is no longer loaded. Drop it in again.');
    const t0 = performance.now();
    // The page sends lap numbers; the lap start times stay here with the file.
    const req = { ...m.req, laps: ride.laps };
    if (m.type === 'plan') {
      const useDem = req.elev === 'dem' || req.elev === 'both';
      const result = useDem
        ? await planFromRideAsync(ride.samples, {
            ...req,
            dem: {
              provider: 'usgs3dep',
              cache: demCache,
              onProgress: (done, total) =>
                self.postMessage({ type: 'progress', seq: m.seq, done, total }),
            },
          })
        : planFromRide(ride.samples, req);
      self.postMessage({ type: 'plan', seq: m.seq, result, ms: performance.now() - t0 });
    } else if (m.type === 'check') {
      const result = riddenFromRide(ride.samples, req, m.sections);
      self.postMessage({ type: 'check', seq: m.seq, result, ms: performance.now() - t0 });
    }
  } catch (e) {
    self.postMessage({ type: 'error', kind: m.type, seq: m.seq, id: m.id, message: e.message });
  }
};
