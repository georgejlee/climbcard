// A small JSON-file cache for DEM lookups, kept in data/cache/ (gitignored) or the user cache
// folder (cli/paths.js). Node only.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export function fileCache(path) {
  let map = new Map();
  if (existsSync(path)) {
    try {
      map = new Map(Object.entries(JSON.parse(readFileSync(path, 'utf8'))));
    } catch {
      map = new Map();
    }
  }
  let dirty = false;
  return {
    get: (k) => map.get(k),
    set: (k, v) => {
      map.set(k, v);
      dirty = true;
    },
    save() {
      if (!dirty) return;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(Object.fromEntries(map)));
      dirty = false;
    },
    get size() {
      return map.size;
    },
  };
}
