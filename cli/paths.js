// Where the command line keeps its caches (USGS elevation lookups, Strava segments).
//
// In a git checkout, data/ beside the code (gitignored), as before. When installed as a package
// (npm install -g or npx), the user's cache folder instead: CLIMBCARD_CACHE_DIR, else
// $XDG_CACHE_HOME/climbcard, else ~/.cache/climbcard. The package folder is never written to.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = existsSync(fileURLToPath(new URL('../.git', import.meta.url)));
export const DATA_DIR =
  process.env.CLIMBCARD_CACHE_DIR ??
  (checkout
    ? fileURLToPath(new URL('../data', import.meta.url))
    : join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'climbcard'));
export const DEM_CACHE_FILE = join(DATA_DIR, 'cache', 'dem.json');
export const STRAVA_CACHE_DIR = join(DATA_DIR, 'api-cache', 'strava');
