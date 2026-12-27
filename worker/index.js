// The isolated worker. Listens only on a unix socket; has no TCP port.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { EXIFTOOL, LIMITS, MAX_BODY, SOCKET_PATH } from '../shared/config.js';
import { UserError, errors } from '../shared/errors.js';
import { decodeFrame, encodeFrame } from '../shared/frame.js';
import { diffRows, orientationOf, planEdits, stripArgs, verifyEdits } from './edit.js';
import { WORK_ROOT, prepareWorkRoot, sweep, withJob } from './jobs.js';
import { coordinates, messages, readPhoto } from './read.js';
import { initSandbox, runExifTool } from './sandbox.js';
import { sniff } from './sniff.js';
import { ADDABLE } from './tags.js';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const tool = { name: 'ExifTool', version: EXIFTOOL.version };

function publicView({ rows, warnings, info }) {
  const sections = { device: [], capture: [], timestamps: [], location: [], other: [] };
  for (const { g0, g1, g2, section, structural, ...row } of rows) sections[section].push(row);
  return {
    file: { type: info.FileType, extension: info.FileTypeExtension, mime: info.MIMEType, width: info.width, height: info.height },
    gps: coordinates(rows),
    sections,
    warnings,
    truncated: Boolean(info.truncated),
    clean: { orientation: orientationOf(rows) !== 1, colorProfile: rows.some((r) => r.g0 === 'ICC_Profile') },
  };
}

async function handleRead(photo, ext, signal) {
  return withJob(photo, ext, async (dir) => ({ json: publicView(await readPhoto(dir, `in/photo.${ext}`, signal)) }));
}

async function handleExport(photo, ext, req, signal) {
  if (req.mode !== 'edit' && req.mode !== 'clean') throw errors.badRequest();
  return withJob(photo, ext, async (dir) => {
    const source = `in/photo.${ext}`;
    const target = `out/photo.${ext}`;
    const before = await readPhoto(dir, source, signal);

    let args; let checks = [];
    if (req.mode === 'edit') ({ args, checks } = planEdits(req.edits, before.rows));
    else {
      const orientation = orientationOf(before.rows);
      args = stripArgs({ keepOrientation: req.keepOrientation === true && orientation !== 1 ? orientation : 0, keepColorProfile: req.keepColorProfile === true }, before.rows);
    }

    // -o writes a new file. The source is mounted read-only.
    const run = await runExifTool(dir, (d) => [...args, '-o', `${d}/${target}`, '--', `${d}/${source}`], { timeoutMs: LIMITS.writeTimeoutMs, signal });
    const notes = messages(run.stderr);
    const bytes = await readFile(path.join(dir, target)).catch(() => null);
    if (!bytes || run.code !== 0) {
      throw new UserError(422, 'write_failed', 'ExifTool would not write this file, so no copy was made.', { details: notes.slice(0, 5) });
    }

    const after = await readPhoto(dir, target, signal);
    const coords = coordinates(after.rows);
    const failed = verifyEdits(checks, after.rows, coords, notes);
    if (failed.length) {
      throw new UserError(422, 'fields_rejected', 'Some changes were not accepted, so no copy was made. Fix these fields and export again.', { fields: failed });
    }

    const original = await readFile(path.join(dir, source));
    const leftover = after.rows.filter((r) => !r.structural && !(req.keepColorProfile && r.g0 === 'ICC_Profile') && !(req.keepOrientation && r.tag === 'Orientation'));
    return {
      bytes,
      json: {
        mode: req.mode,
        file: { extension: ext, mime: after.info.MIMEType, bytes: bytes.length },
        changes: diffRows(before.rows, after.rows),
        gps: coords,
        // Location still present after an edit, e.g. inside maker notes.
        remainingLocation: after.rows.filter((r) => r.section === 'location' && !r.derived).length,
        remaining: req.mode === 'clean' ? leftover.map((r) => ({ label: r.label, group: r.group, value: String(r.value).slice(0, 200) })) : undefined,
        structuralCount: after.rows.filter((r) => r.structural).length,
        notes: notes.map((n) => n.replace(/^Warning:\s*(\[minor\]\s*)?/, '')).slice(0, 10),
        original: { sha256: sha256(photo), unchanged: sha256(original) === sha256(photo) },
        copy: { sha256: sha256(bytes) },
        imageDataIdentical: before.info.imageDataHash && after.info.imageDataHash
          ? before.info.imageDataHash === after.info.imageDataHash : null,
      },
    };
  });
}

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
    const result = req.url === '/read' ? await handleRead(photo, ext, abort.signal) : await handleExport(photo, ext, frame.json ?? {}, abort.signal);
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
