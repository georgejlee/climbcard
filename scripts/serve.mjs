#!/usr/bin/env node
// Tiny static server for the web page: `npm run web`, then open http://127.0.0.1:8417/web/
//
// - Listens on 127.0.0.1 only, never on the network.
// - Serves the repo folder read-only (the page imports engine/ directly). Hidden files and folders
//   (.git, .claude) are never served. GET and HEAD only.
// - Answers only requests addressed to 127.0.0.1 or localhost, so another website can't reach it
//   through DNS rebinding.
// - The content security policy lets pages load and fetch from this server only, plus one outside
//   address: the USGS 3DEP elevation service, which the page asks for elevation only when the rider
//   picks USGS elevation (it sends the climb's positions, nothing else).
//
//   node scripts/serve.mjs [--port 8417]

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST = '127.0.0.1';
export const DEFAULT_PORT = 8417;
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.tcx': 'application/xml',
  '.gpx': 'application/xml',
  '.fit': 'application/octet-stream',
  '.gz': 'application/gzip',
};

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self'",
  "connect-src 'self' https://elevation.nationalmap.gov",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** @param {{root?:string, port?:number}} o */
export function createStaticServer({ root = ROOT, port = DEFAULT_PORT } = {}) {
  const base = resolve(root);
  return createServer(async (req, res) => {
    const send = (code, body = '', headers = {}) => {
      res.writeHead(code, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': CSP,
        ...headers,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    try {
      const actualPort = res.socket?.localPort ?? port;
      const host = String(req.headers.host ?? '').toLowerCase();
      if (host !== `${HOST}:${actualPort}` && host !== `localhost:${actualPort}`)
        return send(403, 'Forbidden host\n');
      if (req.method !== 'GET' && req.method !== 'HEAD')
        return send(405, 'Method not allowed\n', { Allow: 'GET, HEAD' });
      const url = new URL(req.url ?? '/', `http://${HOST}`);
      if (url.pathname === '/') return send(302, '', { Location: '/web/' });
      let rel;
      try {
        rel = decodeURIComponent(url.pathname);
      } catch {
        return send(400, 'Bad path\n');
      }
      const parts = rel.split('/').filter(Boolean);
      if (parts.some((p) => p.startsWith('.') || p.includes('\\') || p.includes('\0')))
        return send(404, 'Not found\n');
      let file = resolve(join(base, ...parts));
      if (file !== base && !file.startsWith(base + sep)) return send(404, 'Not found\n');
      let st = await stat(file).catch(() => null);
      if (st?.isDirectory()) {
        if (!url.pathname.endsWith('/')) return send(301, '', { Location: `${url.pathname}/` });
        file = join(file, 'index.html');
        st = await stat(file).catch(() => null);
      }
      if (!st?.isFile()) return send(404, 'Not found\n');
      const body = await readFile(file);
      send(200, body, {
        'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': body.length,
      });
    } catch (e) {
      send(500, `Server error: ${e.message}\n`);
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--port');
  const port = Number(i > 0 ? process.argv[i + 1] : process.env.PORT) || DEFAULT_PORT;
  const server = createStaticServer({ port });
  server.on('error', (e) => {
    console.error(
      e.code === 'EADDRINUSE'
        ? `Port ${port} is in use. Try: npm run web -- --port ${port + 1}`
        : e.message,
    );
    process.exit(1);
  });
  server.listen(port, HOST, () =>
    console.log(`Climbcard: http://${HOST}:${port}/web/  (local only; Ctrl-C stops it)`),
  );
}
