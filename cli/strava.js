// The Strava segment connector for the command line (design section 3.6). Node only.
//
// Your own API app's credentials and tokens live in ~/.config/climbcard/strava.json (mode 600),
// outside the project. Fetched segments are cached in data/api-cache/strava/ (gitignored; the user
// cache folder when installed as a package, cli/paths.js) and
// purged after 7 days, as Strava's API Policy requires.
//
// Strava API data must not reach an LLM. Run these commands yourself; don't ask an AI assistant to
// run them or paste their output into a chat.

import { createServer } from 'node:http';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
  chmodSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRAVA_CACHE_DIR } from './paths.js';
import {
  stravaClient,
  parseSegmentRef,
  streamsToSamples,
  CACHE_DAYS,
  DEFAULT_BASE_URL,
} from '../engine/strava/segment.js';

const CONFIG_DIR = process.env.CLIMBCARD_CONFIG_DIR ?? join(homedir(), '.config', 'climbcard');
const CONFIG = join(CONFIG_DIR, 'strava.json');
const CACHE_DIR = STRAVA_CACHE_DIR;
const TOKEN_URL = 'https://www.strava.com/oauth/token';
const AUTH_URL = 'https://www.strava.com/oauth/authorize';

function readConfig() {
  if (!existsSync(CONFIG)) return {};
  return JSON.parse(readFileSync(CONFIG, 'utf8'));
}

function writeConfig(c) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG, JSON.stringify(c, null, 2), { mode: 0o600 });
  chmodSync(CONFIG, 0o600);
}

/** climbcard strava setup --client-id N --client-secret S [--base-url U] */
export function stravaSetup(a) {
  const c = readConfig();
  const id = a['client-id'] ?? process.env.STRAVA_CLIENT_ID;
  const secret = a['client-secret'] ?? process.env.STRAVA_CLIENT_SECRET;
  if (!id || !secret)
    throw new Error(
      'Needs --client-id and --client-secret from your Strava API app (strava.com/settings/api)',
    );
  Object.assign(c, { client_id: String(id), client_secret: String(secret) });
  if (a['base-url']) c.base_url = a['base-url'];
  writeConfig(c);
  console.log(`Saved your Strava app credentials to ${CONFIG} (readable only by you).`);
  console.log(
    'In your app\'s settings, set "Authorization Callback Domain" to 127.0.0.1. ' +
      'Then run: climbcard strava auth',
  );
}

/** climbcard strava auth [--port 8723]: one-time sign-in through your browser, answered on 127.0.0.1. */
export async function stravaAuth(a) {
  const c = readConfig();
  if (!c.client_id || !c.client_secret) throw new Error('Run "climbcard strava setup" first');
  const port = Number(a.port ?? 8723);
  const redirect = `http://127.0.0.1:${port}/callback`;
  const url = `${AUTH_URL}?client_id=${encodeURIComponent(c.client_id)}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&approval_prompt=auto&scope=read`;
  console.log('Open this link, sign in to Strava and approve read access:');
  console.log(`  ${url}`);
  const code = await new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url, redirect);
      if (u.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      const err = u.searchParams.get('error');
      const got = u.searchParams.get('code');
      res
        .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(
          got
            ? 'Climbcard is connected to Strava. You can close this tab.'
            : `Strava sign-in failed: ${err ?? 'no code'}`,
        );
      srv.close();
      if (got) resolve(got);
      else reject(new Error(`Strava sign-in failed: ${err ?? 'no code'}`));
    });
    srv.listen(port, '127.0.0.1');
    setTimeout(
      () => {
        srv.close();
        reject(new Error('Timed out waiting for the Strava sign-in (5 minutes)'));
      },
      5 * 60 * 1000,
    ).unref();
  });
  const tok = await tokenRequest({
    client_id: c.client_id,
    client_secret: c.client_secret,
    code,
    grant_type: 'authorization_code',
  });
  writeConfig({
    ...c,
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    expires_at: tok.expires_at,
    athlete_id: tok.athlete?.id ?? null,
  });
  console.log('Connected. Tokens saved; they refresh automatically.');
}

async function tokenRequest(body) {
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  if (!r.ok) throw new Error(`Strava token request failed (${r.status})`);
  return r.json();
}

async function accessToken() {
  const c = readConfig();
  if (!c.refresh_token)
    throw new Error(
      'Not connected to Strava. Run "climbcard strava setup", then "climbcard strava auth".',
    );
  if (c.access_token && c.expires_at && c.expires_at - 60 > Date.now() / 1000)
    return c.access_token;
  const tok = await tokenRequest({
    client_id: c.client_id,
    client_secret: c.client_secret,
    refresh_token: c.refresh_token,
    grant_type: 'refresh_token',
  });
  writeConfig({
    ...c,
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    expires_at: tok.expires_at,
  });
  return tok.access_token;
}

/** Delete cached Strava objects older than 7 days. Returns how many were removed. */
export function purgeCache(now = Date.now()) {
  if (!existsSync(CACHE_DIR)) return 0;
  let n = 0;
  for (const f of readdirSync(CACHE_DIR)) {
    const p = join(CACHE_DIR, f);
    let fetchedAt = statSync(p).mtimeMs;
    try {
      fetchedAt = Date.parse(JSON.parse(readFileSync(p, 'utf8')).fetchedAt) || fetchedAt;
    } catch {
      /* unreadable: age by file time */
    }
    if (now - fetchedAt > CACHE_DAYS * 864e5) {
      unlinkSync(p);
      n++;
    }
  }
  return n;
}

/**
 * The segment and its streams, from the 7-day cache or the API.
 * @returns {Promise<{segment:object, streams:object, samples:object[], fetchedAt:string,
 *                    fromCache:boolean}>}
 */
export async function loadSegment(ref) {
  purgeCache();
  const id = parseSegmentRef(ref);
  const file = join(CACHE_DIR, `segment-${id}.json`);
  if (existsSync(file)) {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    return { ...c, samples: streamsToSamples(c.streams), fromCache: true };
  }
  const cfg = readConfig();
  const client = stravaClient({
    baseUrl: process.env.RP_STRAVA_BASE ?? cfg.base_url ?? DEFAULT_BASE_URL,
    getAccessToken: accessToken,
  });
  const [segment, streams] = await Promise.all([
    client.getSegment(id),
    client.getSegmentStreams(id),
  ]);
  const fetchedAt = new Date().toISOString();
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify({ fetchedAt, segment, streams }));
  return { segment, streams, samples: streamsToSamples(streams), fetchedAt, fromCache: false };
}

export function expiresIn(fetchedAt) {
  const days = CACHE_DAYS - (Date.now() - Date.parse(fetchedAt)) / 864e5;
  return days > 1 ? `${Math.floor(days)} days` : `${Math.max(0, Math.round(days * 24))} hours`;
}
