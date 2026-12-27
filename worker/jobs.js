// One private directory per job, always removed before the reply is sent.
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WORK_ROOT = process.env.PHOTO_INTEL_TMP || path.join(os.tmpdir(), 'photo-intel');
const STALE_MS = 3 * 60_000;

export async function prepareWorkRoot() {
  await mkdir(WORK_ROOT, { recursive: true, mode: 0o700 });
  await chmod(WORK_ROOT, 0o700);
  await sweep(0); // anything here is left over from a crash
}

export async function withJob(bytes, ext, fn) {
  const dir = await mkdtemp(path.join(WORK_ROOT, 'job-'));
  let result;
  try {
    await mkdir(path.join(dir, 'in'));
    await mkdir(path.join(dir, 'out'), { mode: 0o777 });
    await chmod(path.join(dir, 'out'), 0o777); // the sandbox user writes here; the parent is 0700
    await writeFile(path.join(dir, 'in', `photo.${ext}`), bytes, { mode: 0o444, flag: 'wx' });
    result = await fn({ dir, read: (rel) => readFile(path.join(dir, rel)).catch(() => null) });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  return { ...result, tempFilesDeleted: !existsSync(dir) };
}

/** Safety net for directories orphaned by a crash. */
export async function sweep(olderThanMs = STALE_MS) {
  for (const name of await readdir(WORK_ROOT).catch(() => [])) {
    if (!name.startsWith('job-')) continue;
    const full = path.join(WORK_ROOT, name);
    const s = await stat(full).catch(() => null);
    if (s && Date.now() - s.mtimeMs >= olderThanMs) await rm(full, { recursive: true, force: true });
  }
}
