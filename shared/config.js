import { readFileSync } from 'node:fs';
import path from 'node:path';

const int = (name, fallback, min, max) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
};

export const ROOT = path.resolve(import.meta.dirname, '..');
export const EXIFTOOL = JSON.parse(readFileSync(path.join(ROOT, 'exiftool.lock.json'), 'utf8'));
export const SOCKET_PATH = process.env.PHOTO_INTEL_SOCKET || path.join(ROOT, '.run', 'worker.sock');

const MB = 1024 * 1024;
export const LIMITS = Object.freeze({
  uploadBytes: int('MAX_UPLOAD_MB', 30, 1, 200) * MB,
  headerJsonBytes: 64 * 1024,        // edit instructions that travel with a photo
  readTimeoutMs: int('READ_TIMEOUT_MS', 10_000, 100, 120_000),
  writeTimeoutMs: int('WRITE_TIMEOUT_MS', 20_000, 100, 120_000),
  cpuSeconds: 20,
  memoryBytes: 1024 * MB,
  stdoutBytes: 4 * MB,
  stderrBytes: 64 * 1024,
  rows: 3000,
  valueChars: 2000,
  edits: 200,
  editValueChars: 2000,
  editListItems: 100,
  concurrentJobs: int('MAX_JOBS', 3, 1, 32),
  queuedJobs: int('MAX_QUEUE', 12, 0, 500),
  requestsPerMinute: int('REQUESTS_PER_MINUTE', 60, 1, 100_000),
});

/** Largest request body: 4-byte length, instructions, photo. */
export const MAX_BODY = 4 + LIMITS.headerJsonBytes + LIMITS.uploadBytes;
export const BODY_TYPE = 'application/vnd.photo-intel';
