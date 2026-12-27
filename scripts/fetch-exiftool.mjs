// Downloads the pinned ExifTool release, refuses anything whose SHA-256 differs
// from exiftool.lock.json, and unpacks it to vendor/exiftool.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const lock = JSON.parse(readFileSync(path.join(root, 'exiftool.lock.json'), 'utf8'));
const dest = path.join(root, 'vendor', 'exiftool');
const work = mkdtempSync(path.join(tmpdir(), 'exiftool-fetch-'));

try {
  const archive = path.join(work, 'exiftool.tar.gz');
  // curl rather than fetch(): it honours the usual proxy and CA settings.
  execFileSync('curl', ['-fsSL', '--proto', '=https', '--max-time', '180', '-o', archive, lock.url], { stdio: 'inherit' });

  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (actual !== lock.sha256) {
    throw new Error(`Checksum mismatch for ExifTool ${lock.version}\n  expected ${lock.sha256}\n  got      ${actual}`);
  }

  execFileSync('tar', ['-xzf', archive, '-C', work, '--no-same-owner']);
  mkdirSync(path.dirname(dest), { recursive: true });
  rmSync(dest, { recursive: true, force: true });
  try {
    renameSync(path.join(work, `Image-ExifTool-${lock.version}`), dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    execFileSync('cp', ['-r', path.join(work, `Image-ExifTool-${lock.version}`), dest]);
  }
  console.log(`ExifTool ${lock.version} verified and unpacked to vendor/exiftool`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
