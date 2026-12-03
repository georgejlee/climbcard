// Display units. The engine works in metres and keeps course positions in miles (section files are
// typed from Strava's miles); this turns them into what the rider reads: miles and feet, or
// kilometres and metres. Mass is shown in pounds or kilograms.

import { MI, FT } from './format.js';

export const LB = 0.45359237;

/**
 * @param {'imperial'|'metric'|undefined} name
 */
export function displayUnits(name = 'imperial') {
  const metric = name === 'metric';
  /** Miles -> the display distance. */
  const d = (mi) => (metric ? (mi * MI) / 1000 : mi);
  /** Feet -> the display height. */
  const e = (ft) => (metric ? ft * FT : ft);
  return {
    name: metric ? 'metric' : 'imperial',
    metric,
    d,
    e,
    /** The display distance -> miles (for editors that store miles). */
    toMi: (x) => (metric ? (x * 1000) / MI : x),
    dUnit: metric ? 'km' : 'mi',
    eUnit: metric ? 'm' : 'ft',
    mUnit: metric ? 'kg' : 'lb',
    /** "3.85" in the display unit. */
    dist: (mi, k = 2) => d(mi).toFixed(k),
    /** "4,275 ft" / "1,303 m". */
    elev: (ft) => `${Math.round(e(ft)).toLocaleString('en-US')} ${metric ? 'm' : 'ft'}`,
    /** "mile 3.85" / "km 6.20": a place along the course. */
    at: (mi, k = 2) => `${metric ? 'km' : 'mile'} ${d(mi).toFixed(k)}`,
    /** "Mile" / "Km": the column or label word. */
    place: metric ? 'Km' : 'Mile',
    /** "0.31 mi" / "0.50 km". */
    len: (mi, k = 2) => `${d(mi).toFixed(k)} ${metric ? 'km' : 'mi'}`,
    /** kg -> "163 lb" / "73.9 kg". */
    mass: (kg) => (metric ? `${kg.toFixed(1)} kg` : `${Math.round(kg / LB)} lb`),
  };
}

/** The units a rider profile asks for, overridden by an explicit choice. */
export const unitsFor = (rider, override) => displayUnits(override ?? rider?.units ?? 'imperial');
