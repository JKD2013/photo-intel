// The browser-only build must behave exactly like the server version. These
// tests run the built files from dist/ (WebAssembly) next to the real server
// (native Perl) and compare results, including the bytes of exported photos.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { ROOT, sample, startApp } from './helpers.js';

const dist = (f) => path.join(ROOT, 'dist', f);
/** Builds dist/ if needed (npm test does it once up front) and loads it in Node. */
export async function loadStatic() {
  if (!existsSync(dist('assets.js'))) execFileSync('node', [path.join(ROOT, 'scripts/build-static.mjs')]);
  const { exportJob, readJob } = await import(dist('worker/pipeline.js'));
  const { sniff } = await import(dist('worker/sniff.js'));
  const { ASSETS } = await import(dist('assets.js'));
  const sandbox = await import(dist('worker/sandbox.js'));
  const { errors } = await import(dist('shared/errors.js'));
  await sandbox.installTool(gunzipSync(readFileSync(dist(ASSETS.engine.file))), new Uint8Array(gunzipSync(readFileSync(dist(ASSETS.library.file)))));
  const run = async (bytes, fn) => {
    const photo = new Uint8Array(bytes);
    const ext = sniff(photo);
    if (!ext) return { json: errors.unsupported().toJSON() };
    try { return await fn(sandbox.createJob(photo, ext), photo, ext); } catch (e) { if (!e.toJSON) throw e; return { json: e.toJSON() }; }
  };
  return {
    sandbox,
    read: (b) => run(b, (job, photo, ext) => readJob(job, ext)),
    edit: (b, edits) => run(b, (job, photo, ext) => exportJob(job, photo, ext, { mode: 'edit', edits })),
    clean: (b, o = {}) => run(b, (job, photo, ext) => exportJob(job, photo, ext, { mode: 'clean', ...o })),
  };
}

export const plain = ({ json }) => { const { tool, cleanup, ...rest } = json; return JSON.parse(JSON.stringify(rest)); };

/** Compares both versions on one share of ExifTool's sample photos. */
export function compareShard(shard, shards) {
  describe(`browser build matches the server version, part ${shard + 1} of ${shards}`, () => {
    let app; let wasm;
    before(async () => { [app, wasm] = await Promise.all([startApp(), loadStatic()]); });
    after(() => app.stop());
    const photos = readdirSync(path.join(ROOT, 'vendor/exiftool/t/images')).filter((f) => /\.(jpg|png|webp|heic|avif|tif|dng|pdf|gif)$/.test(f));
    assert.ok(photos.length > 40);
    for (const f of photos.filter((_, i) => i % shards === shard)) {
      test(f, async () => {
        const bytes = sample(f);
        const [a, c, b] = await Promise.all([app.read(bytes), app.clean(bytes), wasm.read(bytes)]);
        assert.deepEqual(plain(b), plain(a));
        const d = await wasm.clean(bytes);
        assert.deepEqual(plain(d), plain(c));
        if (!c.json.error) assert.ok(Buffer.from(d.bytes).equals(c.bytes), 'clean copies are byte-identical');
      });
    }
  });
}
