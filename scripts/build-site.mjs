#!/usr/bin/env node
// Build the static site for GitHub Pages: the web page, the engine it imports, and the sample
// rides, laid out as in the repo so every relative path works unchanged, plus a root page that
// opens the app. Nothing is compiled; the page runs the same files as `npm run web`.
//
//   node scripts/build-site.mjs [out-dir]     (default: _site)

import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** Write the site into `out` (emptied first). */
export function buildSite(out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const dir of ['web', 'engine', 'examples'])
    cpSync(resolve(ROOT, dir), resolve(out, dir), { recursive: true });
  writeFileSync(
    resolve(out, 'index.html'),
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ride Planner</title>
  <meta http-equiv="refresh" content="0; url=web/">
</head>
<body><p><a href="web/">Open Ride Planner</a></p></body>
</html>
`,
  );
  // GitHub Pages would otherwise run Jekyll over the files.
  writeFileSync(resolve(out, '.nojekyll'), '');
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] ?? resolve(ROOT, '_site'));
  buildSite(out);
  console.log(`Site written to ${out}. Serve that folder as static files and open web/.`);
}
