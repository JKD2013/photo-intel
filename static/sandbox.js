// Browser counterpart of worker/sandbox.js. Runs the pinned ExifTool in Perl
// compiled to WebAssembly. Each run gets a new interpreter and a new in-memory
// file system holding only ExifTool and one photo; it has no network or disk.
import { LIMITS } from '../shared/config.js';
import { errors } from '../shared/errors.js';
import { MemoryFileSystem, ZeroPerl } from '../engine/zeroperl.js';

let engine = null; // compiled WebAssembly.Module
let tool = null;   // Map of path -> bytes: the exiftool script and its library

/** The library bundle: uint32 BE index length | JSON [[path, size], ...] | file bytes */
export async function installTool(engineBytes, bundle) {
  engine = await WebAssembly.compile(engineBytes);
  const n = new DataView(bundle.buffer, bundle.byteOffset).getUint32(0);
  let at = 4 + n;
  tool = new Map(JSON.parse(new TextDecoder().decode(bundle.subarray(4, at))).map(([path, size]) => {
    const entry = [path, bundle.subarray(at, at + size)];
    at += size;
    return entry;
  }));
}

/** An in-memory stand-in for the server's private job directory. */
export function createJob(photo, ext) {
  const files = new Map([[`in/photo.${ext}`, photo]]);
  return { dir: files, read: async (rel) => files.get(rel) ?? null };
}

const collector = (limit) => {
  const parts = []; let size = 0; let over = false;
  return {
    add: (d) => {
      const b = typeof d === 'string' ? new TextEncoder().encode(d) : d.slice();
      size += b.length;
      if (size > limit) over = true; else parts.push(b);
    },
    get over() { return over; },
    text: async () => new Blob(parts).text(),
  };
};

export async function runExifTool(jobFiles, args) {
  if (!engine) throw new Error('ExifTool is not loaded');
  const out = collector(LIMITS.stdoutBytes);
  const err = collector(LIMITS.stderrBytes);
  const fs = new MemoryFileSystem({ '/': '' });
  for (const [path, bytes] of tool) fs.addFile(`/tool/${path}`, bytes);
  // A copy, so that nothing a run does can reach the caller's bytes.
  for (const [path, bytes] of jobFiles) fs.addFile(`/job/${path}`, bytes.slice());
  fs.ensureDir('/job/out');

  const perl = await ZeroPerl.create({ fileSystem: fs, fetch: () => engine, stdout: out.add, stderr: err.add, env: { HOME: '/nonexistent', LC_ALL: 'C' } });
  let code;
  try {
    ({ exitCode: code } = await perl.runFile('/tool/exiftool', ['-config', '', ...args('/job')]));
    perl.flush();
  } finally { try { perl.dispose(); } catch { /* already shut down by exit() */ } }

  if (out.over) throw errors.tooMuch();
  for (const [name, node] of Object.entries(fs.lookup('/job/out')?.entries ?? {})) {
    if (node.type === 'file') jobFiles.set(`out/${name}`, new Uint8Array(node.content));
  }
  return { code, stdout: await out.text(), stderr: await err.text() };
}
