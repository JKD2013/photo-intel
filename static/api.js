// Same exports as public/api.js, but nothing is sent anywhere: the work is done
// by a worker thread in this browser (job-worker.js).
import { LIMITS } from './shared/config.js';
import { ADDABLE } from './worker/tags.js';
import { MAP, TOOL } from './assets.js';

export const words = {
  done: 'Done. Your photo stayed on this device.',
  exported: 'Copy ready. Made on this device.',
  cleared: 'Cleared. Nothing left on this page.',
  refused: 'It was not opened.',
};
export const loadConfig = async () => ({
  tool: TOOL, addable: ADDABLE, map: MAP,
  limits: { uploadBytes: LIMITS.uploadBytes, valueChars: LIMITS.editValueChars, edits: LIMITS.edits },
});

export class ApiError extends Error {
  constructor(body) { super(body.message); Object.assign(this, body); }
}

let thread = null;
let state = null; // { ready, failed, progress, onProgress, jobs }
let nextId = 1;

export function warmUp() {
  if (thread) return;
  const mine = new Worker(new URL('./job-worker.js', import.meta.url), { type: 'module' });
  const s = { ready: false, progress: 0, onProgress: null, jobs: new Map() };
  thread = mine;
  state = s;
  const fail = (body) => { if (thread === mine) stop(); for (const j of s.jobs.values()) j.reject(new ApiError(body)); };
  mine.onmessage = ({ data }) => {
    if (data.failed) return fail({ code: 'network', message: 'ExifTool could not be downloaded. Check the connection and try again.' });
    if ('progress' in data) { s.progress = data.progress; s.ready ||= Boolean(data.ready); s.onProgress?.(); return; }
    const job = s.jobs.get(data.id);
    if (!job) return;
    if (data.error) job.reject(new ApiError(data.error)); else job.resolve({ json: data.json, bytes: data.bytes });
  };
  mine.onerror = () => fail({ code: 'server', message: 'This browser could not run ExifTool. A current version of Chrome, Edge, Firefox or Safari is needed.' });
}

function stop() {
  thread?.terminate();
  thread = null;
  state = null;
}

/** Ends the thread and everything it holds, unless it has only been warming up. */
export function release() { if (state?.used) stop(); }

export function send(path, instructions, file, signal, onProgress) {
  warmUp();
  const s = state;
  s.used = true;
  s.onProgress = () => onProgress?.(s.ready ? null : `Loading ExifTool, ${Math.round(s.progress * 100)}%. This happens on the first visit.`);
  s.onProgress();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    let timer;
    const settle = (fn) => (v) => { clearTimeout(timer); s.jobs.delete(id); signal?.removeEventListener('abort', onAbort); fn(v); };
    const end = (err) => { if (state === s) stop(); s.jobs.get(id)?.reject(err); };
    const onAbort = () => end(signal.reason);
    s.jobs.set(id, { resolve: settle(resolve), reject: settle(reject) });
    signal?.addEventListener('abort', onAbort, { once: true });
    // The clock starts once ExifTool is loaded, so a slow download is not a slow photo.
    const arm = () => { timer = setTimeout(() => end(new ApiError({ code: 'timeout', message: 'This photo took too long to process, so it was stopped.' })), LIMITS.jobTimeoutMs); };
    if (s.ready) arm();
    else { const show = s.onProgress; s.onProgress = () => { show(); if (s.ready && !timer && s.jobs.has(id)) arm(); }; }
    thread.postMessage({ id, path, instructions, file });
  });
}
