// Public web tier: static files plus two endpoints that stream a photo to the
// worker. It never writes a photo to disk, never logs one, and has no URL that
// could serve one back.
import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { BODY_TYPE, EXIFTOOL, LIMITS, MAX_BODY, ROOT, SOCKET_PATH } from '../shared/config.js';
import { UserError, errors } from '../shared/errors.js';
import { decodeFrame } from '../shared/frame.js';
import { rateLimiter } from './rate-limit.js';

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const TILE_URL = process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = process.env.MAP_ATTRIBUTION || '© OpenStreetMap contributors';
const tileOrigin = new URL(TILE_URL.replace('{s}.', '').replace(/[{}]/g, '')).origin;

// ---- static files: an explicit list, so no path from a request reaches the disk -----
const plex = path.join(ROOT, 'node_modules/@fontsource/ibm-plex-mono/files');
const FILES = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/api.js': ['public/api.js', 'text/javascript; charset=utf-8'],
  '/dom.js': ['public/dom.js', 'text/javascript; charset=utf-8'],
  '/map.js': ['public/map.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['public/styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['public/favicon.svg', 'image/svg+xml'],
  '/vendor/leaflet.js': ['node_modules/leaflet/dist/leaflet-src.esm.js', 'text/javascript; charset=utf-8'],
  '/vendor/leaflet.css': ['node_modules/leaflet/dist/leaflet.css', 'text/css; charset=utf-8'],
};
for (const w of ['400', '600']) for (const s of ['latin', 'latin-ext']) {
  FILES[`/fonts/plex-${s}-${w}.woff2`] = [path.join(plex, `ibm-plex-mono-${s}-${w}-normal.woff2`), 'font/woff2'];
}
const files = new Map(Object.entries(FILES).map(([url, [file, type]]) => {
  const full = path.resolve(ROOT, file);
  return [url, { full, type, size: statSync(full).size }];
}));

const SECURITY = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "connect-src 'self'",
    `img-src 'self' blob: data: ${tileOrigin}`, "form-action 'none'", "frame-ancestors 'none'", "base-uri 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // OpenStreetMap requires a referrer. This sends the site's origin, never a path.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function json(res, status, body, headers = {}) {
  if (res.destroyed || res.headersSent) return;
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': data.length, ...headers });
  res.end(data);
}

function worker(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath: SOCKET_PATH, path: pathname, timeout: 5000 }, (r) => {
      const chunks = [];
      r.on('data', (d) => chunks.push(d));
      r.on('end', () => { try { resolve(decodeFrame(Buffer.concat(chunks)).json); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// ---- the two photo endpoints ----------------------------------------------------------
const allowed = rateLimiter({ perMinute: LIMITS.requestsPerMinute });
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim()) || req.socket.remoteAddress;

function photoRequest(req, res, pathname) {
  // Refusals before the body is read close the connection, so the rest of an
  // oversized upload is never accepted.
  const refuse = (err, headers = {}) => { json(res, err.status, err, { Connection: 'close', ...headers }); req.resume(); };

  if (!allowed(clientIp(req))) return refuse(new UserError(429, 'rate_limited', 'Too many photos in a short time. Wait a minute and try again.'), { 'Retry-After': '60' });
  // A custom type means other sites cannot post here without a CORS preflight, which is never granted.
  if (req.headers['content-type'] !== BODY_TYPE) return refuse(new UserError(415, 'bad_request', 'Unexpected request type.'));
  const length = Number(req.headers['content-length']);
  if (!Number.isInteger(length) || length <= 0) return refuse(new UserError(411, 'bad_request', 'The upload size is required.'));
  if (length > MAX_BODY) return refuse(errors.tooLarge(LIMITS.uploadBytes));

  const upstream = http.request({ socketPath: SOCKET_PATH, path: pathname, method: 'POST', headers: { 'Content-Length': length } }, (r) => {
    if (res.destroyed) return r.destroy();
    res.writeHead(r.statusCode, { ...SECURITY, 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Cache-Control': 'no-store', 'Content-Length': r.headers['content-length'] });
    r.pipe(res);
    r.on('error', () => res.destroy());
  });
  upstream.on('error', () => json(res, 503, new UserError(503, 'worker_down', 'The photo worker is not responding. Try again in a moment.')));
  // The person cleared the results or closed the tab: stop the job too.
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  req.on('error', () => upstream.destroy());
  req.pipe(upstream);
}

const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 90_000, headersTimeout: 10_000 }, async (req, res) => {
  const pathname = req.url.split('?')[0];

  if (pathname === '/api/read' || pathname === '/api/export') {
    if (req.method !== 'POST') return json(res, 405, { error: { code: 'method', message: 'Use POST.' } }, { Allow: 'POST' });
    return photoRequest(req, res, pathname.slice(4));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: { code: 'method', message: 'Not allowed.' } });

  if (pathname === '/api/config') {
    const { addable } = await worker('/config').catch(() => ({ addable: [] }));
    return json(res, 200, {
      tool: { name: 'ExifTool', version: EXIFTOOL.version }, addable,
      limits: { uploadBytes: LIMITS.uploadBytes, valueChars: LIMITS.editValueChars, edits: LIMITS.edits },
      map: { url: TILE_URL, attribution: TILE_ATTRIBUTION },
    });
  }
  if (pathname === '/healthz') {
    const health = await worker('/health').catch(() => null);
    return json(res, health ? 200 : 503, { ok: Boolean(health) });
  }

  const file = files.get(pathname);
  if (!file) return json(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
  const cache = pathname.startsWith('/fonts/') ? 'public, max-age=604800' : 'no-cache';
  res.writeHead(200, { ...SECURITY, 'Content-Type': file.type, 'Cache-Control': cache });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file.full).on('error', () => res.destroy()).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`PHOTO INTEL on http://${HOST}:${server.address().port}`);
  process.send?.({ port: server.address().port });
});
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
