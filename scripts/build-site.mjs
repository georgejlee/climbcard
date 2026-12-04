#!/usr/bin/env node
// Build the static site for GitHub Pages: the web page, the engine it imports, and the sample
// rides, laid out as in the repo so every relative path works unchanged, plus a root page that
// opens the app. Nothing is compiled; the page runs the same files as `npm run web`.
//
//   node scripts/build-site.mjs [out-dir]     (default: _site)

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * The link-preview tags (description, Open Graph, Twitter card) from web/index.html, between its
 * social:start and social:end comments. Link crawlers read the front page and don't follow its
 * redirect, so the front page needs the same tags.
 */
function socialTags() {
  const page = readFileSync(resolve(ROOT, 'web', 'index.html'), 'utf8');
  const m = /<!-- social:start -->([\s\S]*?)<!-- social:end -->/.exec(page);
  if (!m) throw new Error('web/index.html has no social:start / social:end block');
  // One tag per line, however the formatter wrapped them in the page.
  return m[1]
    .split('<')
    .map((tag) => tag.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((tag) => `  <${tag}`)
    .join('\n');
}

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
  <title>Climbcard</title>
  <link rel="icon" href="web/favicon.svg" type="image/svg+xml">
${socialTags()}
  <meta http-equiv="refresh" content="0; url=web/">
</head>
<body><p><a href="web/">Open Climbcard</a></p></body>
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
