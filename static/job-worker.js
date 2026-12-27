// A worker thread that handles photos inside the browser. The page ends this
// thread on timeout, on cancel and on Clear results, which frees everything.
import { LIMITS } from './shared/config.js';
import { UserError, errors } from './shared/errors.js';
import { exportJob, readJob } from './worker/pipeline.js';
import { createJob, installTool } from './worker/sandbox.js';
import { sniff } from './worker/sniff.js';
import { ASSETS, TOOL } from './assets.js';

const load = (async () => {
  const total = ASSETS.engine.size + ASSETS.library.size;
  let got = 0;
  const fetchAsset = async ({ file }) => {
    const res = await fetch(new URL(file, import.meta.url));
    if (!res.ok) throw new Error(`${file}: ${res.status}`);
    const parts = [];
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      postMessage({ progress: Math.min(1, got / total) });
    }
    const blob = new Blob(parts);
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    // Compressed by our build, unless the web server already unpacked it.
    const stream = head[0] === 0x1f && head[1] === 0x8b ? blob.stream().pipeThrough(new DecompressionStream('gzip')) : blob.stream();
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  const [engine, library] = await Promise.all([fetchAsset(ASSETS.engine), fetchAsset(ASSETS.library)]);
  await installTool(engine, library);
  // Everything needed is here. No code in this thread has a reason to use the
  // network again, so take the means away before any photo arrives.
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'BroadcastChannel']) {
    try { Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false }); } catch { /* not present */ }
  }
  postMessage({ progress: 1, ready: true });
})();
load.catch(() => postMessage({ failed: true }));

addEventListener('message', async ({ data: { id, path, instructions, file } }) => {
  try {
    await load;
    if (file.size === 0) throw errors.empty();
    if (file.size > LIMITS.uploadBytes) throw errors.tooLarge(LIMITS.uploadBytes);
    const photo = new Uint8Array(await file.arrayBuffer());
    const ext = sniff(photo);
    if (!ext) throw errors.unsupported();
    const job = createJob(photo, ext);
    const { json, bytes } = path === 'read' ? await readJob(job, ext) : await exportJob(job, photo, ext, instructions);
    job.dir.clear();
    postMessage({ id, json: { ...json, tool: TOOL, cleanup: { tempFilesDeleted: true } }, bytes }, bytes ? [bytes.buffer] : []);
  } catch (err) {
    const { error } = err instanceof UserError ? err.toJSON() : { error: { code: 'internal', message: 'This browser hit a problem while running ExifTool. Reload the page and try again.' } };
    if (!(err instanceof UserError)) console.error(err);
    postMessage({ id, error });
  }
});
