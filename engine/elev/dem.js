// Elevation from a digital elevation model (design section 5.3, source 3), for courses with no
// trustworthy altitude of their own: a route file, a segment's line, or a ride on a day the
// barometer drifted.
//
// Providers (both free, no key; each request sends only the course's coordinates):
// - usgs3dep: the USGS 3DEP elevation service. Best available data per point: 1 m lidar where it
//   exists, else 1/3 arc-second (about 10 m). Many points per request.
// - opentopodata: OpenTopoData's "ned10m" (USGS 10 m). 100 points per request, about one request
//   a second. A fallback; the canyon on Mt Charlie showed its 10 m grid can spike.
//
// Works in Node 20+ and in a browser: pass `fetch` if the global one isn't wanted, and `cache`
// ({get(key), set(key, value)}) to avoid asking twice.

export const PROVIDERS = {
  usgs3dep: {
    label: 'USGS 3DEP (1 m lidar where available)',
    maxPoints: 200,
    async request(points, fetchFn) {
      const geometry = JSON.stringify({
        points: points.map((p) => [round(p.lon), round(p.lat)]),
        spatialReference: { wkid: 4326 },
      });
      const body = new URLSearchParams({
        geometry,
        geometryType: 'esriGeometryMultipoint',
        returnFirstValueOnly: 'true',
        f: 'json',
      });
      const r = await reach('the USGS elevation service', () =>
        fetchFn(
          'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
            signal: timeout(),
          },
        ),
      );
      if (!r.ok) throw new Error(`USGS 3DEP answered ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(`USGS 3DEP: ${j.error.message ?? 'error'}`);
      const out = new Array(points.length).fill(null);
      for (const s of j.samples ?? []) {
        const v = Number(s.value);
        out[s.locationId] =
          Number.isFinite(v) && v > -1000
            ? { z: v, resM: resolutionM(s.resolution, points[s.locationId].lat) }
            : null;
      }
      return out;
    },
  },
  opentopodata: {
    label: 'OpenTopoData ned10m (USGS 10 m)',
    maxPoints: 100,
    minIntervalMs: 1100,
    async request(points, fetchFn) {
      const loc = points.map((p) => `${round(p.lat)},${round(p.lon)}`).join('|');
      const r = await reach('OpenTopoData', () =>
        fetchFn(`https://api.opentopodata.org/v1/ned10m?locations=${encodeURIComponent(loc)}`, {
          signal: timeout(),
        }),
      );
      if (!r.ok) throw new Error(`OpenTopoData answered ${r.status}`);
      const j = await r.json();
      if (j.status !== 'OK') throw new Error(`OpenTopoData: ${j.error ?? j.status}`);
      return j.results.map((x) => (x.elevation == null ? null : { z: x.elevation, resM: 10 }));
    },
  },
};

const round = (v) => Math.round(v * 1e6) / 1e6;
// A batch normally answers in a second or two; USGS sometimes hangs for 20 s before failing. Give
// up on it after 15 s so the retry comes sooner.
const timeout = () =>
  typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(15000)
    : undefined;
// A network failure (offline, or in a browser a 502 page that carries no CORS header) only says
// "Failed to fetch": name the service.
async function reach(name, fn) {
  try {
    return await fn();
  } catch (e) {
    throw new Error(`Couldn't reach ${name} (${e.message}). Check the connection and try again.`);
  }
}
// The service reports resolution in the raster's units: metres, or degrees for geographic rasters.
const resolutionM = (res, lat) =>
  res == null ? null : res < 0.01 ? res * 111320 * Math.cos((lat * Math.PI) / 180) : res;
const keyOf = (provider, p) => `${provider}:${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/**
 * Public elevation services drop the odd request (USGS: an occasional 502). Try again, backing
 * off.
 */
async function withRetry(fn, tries) {
  for (let t = 1; ; t++) {
    try {
      return await fn();
    } catch (e) {
      if (t >= tries) throw e;
      await sleep(1000 * 2 ** (t - 1));
    }
  }
}

/**
 * Elevation in metres for each point, or null where the model has no value.
 * @param {{lat:number, lon:number}[]} points
 * @param {{provider?:keyof PROVIDERS, fetch?:Function,
 *          cache?:{get(k:string):any, set(k:string,v:any):void},
 *          onProgress?:(done:number,total:number)=>void}} opts
 * @returns {Promise<{z:(number|null)[], resM:(number|null)[], provider:string, label:string,
 *                    fetched:number}>}
 */
export async function demElevations(points, opts = {}) {
  const name = opts.provider ?? 'usgs3dep';
  const prov = PROVIDERS[name];
  if (!prov) throw new Error(`Unknown elevation provider "${name}"`);
  const fetchFn = opts.fetch ?? globalThis.fetch;
  if (!fetchFn) throw new Error('No fetch available for elevation lookups');
  const z = new Array(points.length).fill(null);
  const resM = new Array(points.length).fill(null);
  const todo = [];
  points.forEach((p, i) => {
    const hit = opts.cache?.get(keyOf(name, p));
    if (hit) {
      z[i] = hit.z;
      resM[i] = hit.resM;
    } else todo.push(i);
  });
  let fetched = 0;
  for (let k = 0; k < todo.length; k += prov.maxPoints) {
    if (k > 0 && prov.minIntervalMs) await sleep(prov.minIntervalMs);
    const idx = todo.slice(k, k + prov.maxPoints);
    const got = await withRetry(
      () =>
        prov.request(
          idx.map((i) => points[i]),
          fetchFn,
        ),
      opts.retries ?? 3,
    );
    idx.forEach((i, j) => {
      if (!got[j]) return;
      z[i] = got[j].z;
      resM[i] = got[j].resM;
      opts.cache?.set(keyOf(name, points[i]), got[j]);
    });
    fetched += idx.length;
    opts.onProgress?.(Math.min(todo.length, k + idx.length), todo.length);
  }
  return { z, resM, provider: name, label: prov.label, fetched };
}
