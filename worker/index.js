// The isolated worker. Listens only on a unix socket; has no TCP port.
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { EXIFTOOL, LIMITS, MAX_BODY, SOCKET_PATH } from '../shared/config.js';
import { UserError, errors } from '../shared/errors.js';
import { decodeFrame, encodeFrame } from '../shared/frame.js';
import { WORK_ROOT, prepareWorkRoot, sweep, withJob } from './jobs.js';
import { exportJob, readJob } from './pipeline.js';
import { initSandbox } from './sandbox.js';
import { sniff } from './sniff.js';
import { ADDABLE } from './tags.js';

const tool = { name: 'ExifTool', version: EXIFTOOL.version };

// ---- a small fixed-size job queue -------------------------------------------------
let running = 0;
const waiting = [];
async function slot(signal) {
  if (running >= LIMITS.concurrentJobs) {
    if (waiting.length >= LIMITS.queuedJobs) throw errors.busy();
    await new Promise((resolve, reject) => {
      const entry = { resolve };
      waiting.push(entry);
      signal.addEventListener('abort', () => {
        const i = waiting.indexOf(entry);
        if (i >= 0) { waiting.splice(i, 1); reject(signal.reason); }
      }, { once: true });
    });
  } else running++;
  return () => { const next = waiting.shift(); if (next) next.resolve(); else running--; };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > MAX_BODY) { reject(errors.tooLarge(LIMITS.uploadBytes)); req.removeAllListeners('data'); req.resume(); } else chunks.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, json, bytes) {
  if (res.destroyed) return;
  const body = encodeFrame(json, bytes);
  res.writeHead(status, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableFinished) abort.abort(new Error('client went away')); });
  let release;
  try {
    if (req.method === 'GET' && req.url === '/health') {
      const leftovers = (await readdir(WORK_ROOT)).length;
      return send(res, 200, { ok: true, tool, sandbox: sandbox.mode, running, activeJobDirectories: leftovers });
    }
    if (req.method === 'GET' && req.url === '/config') return send(res, 200, { tool, addable: ADDABLE });
    if (req.method !== 'POST' || !['/read', '/export'].includes(req.url)) return send(res, 404, { error: { code: 'not_found', message: 'Not found.' } });

    let frame;
    const body = await readBody(req);
    try { frame = decodeFrame(body, LIMITS.headerJsonBytes); } catch { throw errors.badRequest(); }
    const photo = frame.bytes;
    if (photo.length === 0) throw errors.empty();
    if (photo.length > LIMITS.uploadBytes) throw errors.tooLarge(LIMITS.uploadBytes);
    const ext = sniff(photo);
    if (!ext) throw errors.unsupported();

    release = await slot(abort.signal);
    const result = await withJob(photo, ext, (job) => (req.url === '/read'
      ? readJob(job, ext, abort.signal) : exportJob(job, photo, ext, frame.json, abort.signal)));
    send(res, 200, { ...result.json, tool, cleanup: { tempFilesDeleted: result.tempFilesDeleted } }, result.bytes);
  } catch (err) {
    if (abort.signal.aborted) return;
    if (err instanceof UserError) return send(res, err.status, err);
    console.error('worker error:', err?.code ?? '', err?.message?.replace(/\/\S+/g, '[path]'));
    send(res, 500, { error: { code: 'internal', message: 'The worker hit an unexpected problem. The temporary files were deleted.' } });
  } finally {
    release?.();
  }
});

const sandbox = initSandbox();
await prepareWorkRoot();
setInterval(() => sweep().catch(() => {}), 60_000).unref();

mkdirSync(path.dirname(SOCKET_PATH), { recursive: true, mode: 0o700 });
rmSync(SOCKET_PATH, { force: true });
server.requestTimeout = 60_000;
server.listen(SOCKET_PATH, () => {
  chmodSync(SOCKET_PATH, 0o600);
  console.log(`worker ready: ExifTool ${sandbox.version}, sandbox=${sandbox.mode}`);
  process.send?.('ready');
});
const stop = () => { rmSync(SOCKET_PATH, { force: true }); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
