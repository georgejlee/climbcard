// Minimal FIT decoder: reads record (20), lap (19), course point (32) and file id (0) messages.
// Enough for ride files and course files. Writing FIT (workouts) isn't built yet.

const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in Unix seconds

const BASE = {
  0x00: { size: 1, get: (v, o) => v.getUint8(o), bad: 0xff },
  0x01: { size: 1, get: (v, o) => v.getInt8(o), bad: 0x7f },
  0x02: { size: 1, get: (v, o) => v.getUint8(o), bad: 0xff },
  0x03: { size: 2, get: (v, o, le) => v.getInt16(o, le), bad: 0x7fff },
  0x04: { size: 2, get: (v, o, le) => v.getUint16(o, le), bad: 0xffff },
  0x05: { size: 4, get: (v, o, le) => v.getInt32(o, le), bad: 0x7fffffff },
  0x06: { size: 4, get: (v, o, le) => v.getUint32(o, le), bad: 0xffffffff },
  0x07: { size: 1, get: null, bad: null }, // string
  0x08: { size: 4, get: (v, o, le) => v.getFloat32(o, le), bad: null },
  0x09: { size: 8, get: (v, o, le) => v.getFloat64(o, le), bad: null },
  0x0a: { size: 1, get: (v, o) => v.getUint8(o), bad: 0 },
  0x0b: { size: 2, get: (v, o, le) => v.getUint16(o, le), bad: 0 },
  0x0c: { size: 4, get: (v, o, le) => v.getUint32(o, le), bad: 0 },
  0x0d: { size: 1, get: (v, o) => v.getUint8(o), bad: 0xff },
};

function readField(view, off, size, baseType, le) {
  const bt = BASE[baseType & 0x1f];
  if (!bt) return null;
  if ((baseType & 0x1f) === 0x07) {
    let s = '';
    for (let i = 0; i < size; i++) {
      const c = view.getUint8(off + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }
  if (size < bt.size || !bt.get) return null;
  const val = bt.get(view, off, le);
  return val === bt.bad ? null : val;
}

/** @param {ArrayBuffer|Uint8Array} buf */
export function decodeFit(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = view.getUint8(0);
  const dataSize = view.getUint32(4, true);
  const tag = String.fromCharCode(...bytes.subarray(8, 12));
  if (tag !== '.FIT') throw new Error('Not a FIT file');
  const end = Math.min(headerSize + dataSize, bytes.length);
  const defs = new Map();
  const out = { fileType: null, records: [], laps: [], coursePoints: [] };
  let off = headerSize;
  let lastTs = 0;
  while (off < end) {
    const h = view.getUint8(off++);
    let local;
    let tsOffset = null;
    if (h & 0x80) {
      local = (h >> 5) & 0x03;
      tsOffset = h & 0x1f;
    } else {
      local = h & 0x0f;
      if (h & 0x40) {
        const le = view.getUint8(off + 1) === 0;
        const global = view.getUint16(off + 2, le);
        const n = view.getUint8(off + 4);
        off += 5;
        const fields = [];
        for (let i = 0; i < n; i++, off += 3) {
          fields.push({
            num: view.getUint8(off),
            size: view.getUint8(off + 1),
            type: view.getUint8(off + 2),
          });
        }
        let devSize = 0;
        if (h & 0x20) {
          const nd = view.getUint8(off++);
          for (let i = 0; i < nd; i++, off += 3) devSize += view.getUint8(off + 1);
        }
        defs.set(local, { global, le, fields, devSize });
        continue;
      }
    }
    const def = defs.get(local);
    if (!def)
      throw new Error(`FIT: data message for undefined local type ${local} at byte ${off - 1}`);
    const msg = {};
    for (const f of def.fields) {
      msg[f.num] = readField(view, off, f.size, f.type, def.le);
      off += f.size;
    }
    off += def.devSize;
    if (msg[253] != null) lastTs = msg[253];
    if (tsOffset !== null) {
      let ts = (lastTs & ~0x1f) + tsOffset;
      if (tsOffset < (lastTs & 0x1f)) ts += 0x20;
      lastTs = ts;
      msg[253] = ts;
    }
    if (def.global === 0) out.fileType = msg[0];
    else if (def.global === 20) out.records.push(msg);
    else if (def.global === 19) out.laps.push(msg);
    else if (def.global === 32) out.coursePoints.push(msg);
  }
  return out;
}

const semi = (v) => (v == null ? null : (v * 180) / 2 ** 31);

/** Convert a decoded FIT file to the common sample format. */
export function parseFit(buf) {
  const fit = decodeFit(buf);
  const recs = fit.records.filter((r) => r[253] != null);
  const t0 = recs.length ? recs[0][253] : null;
  const samples = recs.map((r, i) => {
    const alt = r[78] != null ? r[78] / 5 - 500 : r[2] != null ? r[2] / 5 - 500 : null;
    const speed = r[73] != null ? r[73] / 1000 : r[6] != null ? r[6] / 1000 : null;
    return {
      t: t0 === null ? i : r[253] - t0,
      dist: r[5] != null ? r[5] / 100 : null,
      alt,
      lat: semi(r[0]),
      lon: semi(r[1]),
      hr: r[3] ?? null,
      cad: r[4] ?? null,
      speed,
      power: r[7] ?? null,
      temp: r[13] ?? null,
    };
  });
  const laps = fit.laps
    .map((l) => (l[2] != null && t0 !== null ? l[2] - t0 : null))
    .filter((x) => x !== null);
  const coursePoints = fit.coursePoints.map((c) => ({
    dist: c[4] != null ? c[4] / 100 : null,
    lat: semi(c[2]),
    lon: semi(c[3]),
    name: c[6] ?? '',
    type: c[5] ?? null,
  }));
  return {
    format: 'fit',
    fileType:
      fit.fileType === 4 ? 'activity' : fit.fileType === 6 ? 'course' : String(fit.fileType),
    start: t0 === null ? null : new Date((t0 + FIT_EPOCH) * 1000).toISOString(),
    samples,
    laps,
    coursePoints,
  };
}
