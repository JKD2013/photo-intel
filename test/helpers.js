import { execFileSync, fork } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { decodeFrame, encodeFrame } from '../shared/frame.js';

export const ROOT = path.resolve(import.meta.dirname, '..');
// ExifTool's own regression images, unpacked with the pinned release.
export const sample = (name) => readFileSync(path.join(ROOT, 'vendor/exiftool/t/images', name));

/** Starts a real worker and web server on private paths. */
export async function startApp(env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pi-test-'));
  const tmp = path.join(dir, 'work');
  const all = { ...process.env, PHOTO_INTEL_SOCKET: path.join(dir, 's', 'w.sock'), PHOTO_INTEL_TMP: tmp, PORT: '0', REQUESTS_PER_MINUTE: '10000', ...env };
  const logs = [];
  const launch = (file) => new Promise((resolve, reject) => {
    const p = fork(path.join(ROOT, file), { env: all, silent: true });
    p.stdout.on('data', (d) => logs.push(String(d)));
    p.stderr.on('data', (d) => logs.push(String(d)));
    p.once('message', (m) => resolve([p, m]));
    p.once('exit', (c) => reject(new Error(`${file} exited ${c}: ${logs.join('')}`)));
  });
  const [w] = await launch('worker/index.js');
  const [s, { port }] = await launch('web/server.js');
  const base = `http://127.0.0.1:${port}`;
  const post = async (url, json, bytes, opts = {}) => {
    const r = await fetch(base + url, { method: 'POST', body: encodeFrame(json, bytes), headers: { 'Content-Type': 'application/vnd.photo-intel' }, ...opts });
    const buf = Buffer.from(await r.arrayBuffer());
    const out = r.headers.get('content-type').startsWith('application/json') ? { json: JSON.parse(buf) } : decodeFrame(buf);
    return { status: r.status, headers: r.headers, ...out };
  };
  return {
    base, tmp, logs, post,
    read: (bytes, opts) => post('/api/read', {}, bytes, opts),
    edit: (bytes, edits) => post('/api/export', { mode: 'edit', edits }, bytes),
    clean: (bytes, opts = {}) => post('/api/export', { mode: 'clean', ...opts }, bytes),
    leftovers: () => (existsSync(tmp) ? readdirSync(tmp) : []),
    stop: () => { w.removeAllListeners('exit'); s.removeAllListeners('exit'); w.kill(); s.kill(); rmSync(dir, { recursive: true, force: true }); },
  };
}

export const rowsOf = (json) => Object.values(json.sections).flat();
export const row = (json, id) => rowsOf(json).find((r) => r.id === id);

/** Reads tags with ExifTool directly, independently of the app. */
export function exiftool(bytes, ...args) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pi-check-'));
  try {
    writeFileSync(path.join(dir, 'f'), bytes);
    return execFileSync('perl', [path.join(ROOT, 'vendor/exiftool/exiftool'), '-config', '', ...args, path.join(dir, 'f')], { encoding: 'utf8' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Serves dist/ below /photo-intel/, the way GitHub Pages does. */
export async function serveStatic() {
  const { createServer } = await import('node:http');
  const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', txt: 'text/plain' };
  const server = createServer((req, res) => {
    const rel = new URL(req.url, 'http://x').pathname.replace(/^\/photo-intel\//, '') || 'index.html';
    const file = path.join(ROOT, 'dist', rel);
    if (!req.url.startsWith('/photo-intel/') || !file.startsWith(path.join(ROOT, 'dist')) || !existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[rel.split('.').pop()] ?? 'application/octet-stream' });
    return res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/photo-intel/`, leftovers: () => [], stop: () => server.close() };
}
