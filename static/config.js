// Browser counterpart of shared/config.js.
const MB = 1024 * 1024;
export const LIMITS = Object.freeze({
  uploadBytes: 30 * MB,
  jobTimeoutMs: 120_000, // whole job; the page ends the worker thread when it is reached
  readTimeoutMs: 0, writeTimeoutMs: 0, // not used here, see jobTimeoutMs
  stdoutBytes: 4 * MB,
  stderrBytes: 64 * 1024,
  rows: 3000,
  valueChars: 2000,
  edits: 200,
  editValueChars: 2000,
  editListItems: 100,
});
