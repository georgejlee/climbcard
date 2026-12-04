// The static site (GitHub Pages) and the package: every module the page loads must resolve inside
// the built site by a relative path, and the samples the page offers must be there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { buildSite } from '../scripts/build-site.mjs';

const walk = (dir) =>
  readdirSync(dir).flatMap((f) =>
    statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)],
  );

test('built site: every import and import.meta.url path resolves inside it', () => {
  const out = mkdtempSync(join(tmpdir(), 'rp-site-'));
  try {
    buildSite(out);
    // Link previews: the front page (the shared address) carries the tags, and the image exists.
    const front = readFileSync(join(out, 'index.html'), 'utf8');
    for (const tag of [
      'og:title',
      'og:description',
      'og:image',
      'twitter:card',
      'name="description"',
    ])
      assert.ok(front.includes(tag), `front page has ${tag}`);
    assert.ok(
      front.includes('href="web/favicon.svg"') && existsSync(join(out, 'web', 'favicon.svg')),
      'favicon',
    );
    const image = /property="og:image" content="https:\/\/[^/]+\/climbcard\/([^"]+)"/.exec(front);
    assert.ok(
      image && existsSync(join(out, image[1])),
      `preview image ${image?.[1]} is in the site`,
    );
    assert.ok(
      existsSync(join(out, 'index.html')) &&
        existsSync(join(out, 'web', 'index.html')) &&
        existsSync(join(out, '.nojekyll')),
    );
    const missing = [];
    for (const file of walk(out).filter((f) => f.endsWith('.js'))) {
      const src = readFileSync(file, 'utf8');
      const specs = [
        ...src.matchAll(/^\s*import\s[^'"]*?from\s+'([^']+)'/gm),
        ...src.matchAll(/^\s*export\s[^'"]*?from\s+'([^']+)'/gm),
        ...src.matchAll(/import\('([^'`$]+)'\)/g),
        ...src.matchAll(/new URL\('([^'`$]+)', import\.meta\.url\)/g),
      ].map((m) => m[1]);
      for (const spec of specs) {
        if (spec.startsWith('node:')) {
          // Node-only modules may import node: builtins, but nothing the page loads may.
          if (file.includes(`${join(out, 'web')}`))
            missing.push(`${relative(out, file)} imports ${spec}`);
          continue;
        }
        if (!spec.startsWith('.')) {
          missing.push(`${relative(out, file)}: bare import ${spec}`);
          continue;
        }
        const target = resolve(dirname(file), spec);
        if (!target.startsWith(out) || !existsSync(target))
          missing.push(`${relative(out, file)} -> ${spec}`);
      }
    }
    assert.deepEqual(missing, []);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the page offers only samples that exist, each with its sections', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const block = app.slice(
    app.indexOf('const EXAMPLES = {'),
    app.indexOf('};', app.indexOf('const EXAMPLES = {')),
  );
  const keys = [...block.matchAll(/^\s+'([a-z-]+)': \{/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 3);
  for (const k of keys) {
    for (const f of [`${k}.tcx`, `${k}-sections.json`])
      assert.ok(existsSync(new URL(`../examples/${f}`, import.meta.url)), f);
  }
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  for (const k of keys) assert.ok(html.includes(`value="${k}"`), `menu option ${k}`);
  assert.ok(existsSync(new URL('../examples/rider.json', import.meta.url)));
});
