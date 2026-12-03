// Small display helpers shared by the CLI and the web page.

export const MI = 1609.344;
export const FT = 0.3048;

/** 1385 -> "23:05"; 4200 -> "1:10:00". */
export function fmtTime(s) {
  if (s == null || !isFinite(s)) return '—';
  const r = Math.round(s);
  const h = Math.floor(r / 3600);
  const m = Math.floor((r % 3600) / 60);
  const sec = r % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

/** "26:43" or "1:07:30" or "1603" -> seconds. */
export function parseTime(str) {
  const parts = String(str).split(':').map(Number);
  return parts.reduce((a, b) => a * 60 + b, 0);
}

/** "4.027mi", "6.48km", "850ft", "259m" -> metres. */
export function parseLength(str) {
  const m = /^\s*([-\d.]+)\s*(mi|km|ft|m)?\s*$/i.exec(String(str));
  if (!m) throw new Error(`Cannot read length "${str}"`);
  const v = Number(m[1]);
  const u = (m[2] ?? 'm').toLowerCase();
  return u === 'mi' ? v * MI : u === 'km' ? v * 1000 : u === 'ft' ? v * FT : v;
}

/** Round to a display step: watts to 5, times as above. */
export const w5 = (P) => 5 * Math.round(P / 5);
