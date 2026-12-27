import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initSandbox, runExifTool } from '../worker/sandbox.js';
import { rateLimiter } from '../web/rate-limit.js';

// Uses ExifTool's own -if Perl expressions to probe the sandbox from inside.
test('code running inside the sandbox has no network, no host files and no way to write outside its job', { skip: process.env.PHOTO_INTEL_SANDBOX === 'container' }, async () => {
  assert.equal(initSandbox('bwrap').mode, 'bwrap');
  const dir = mkdtempSync(path.join(tmpdir(), 'pi-sb-'));
  mkdirSync(path.join(dir, 'in')); mkdirSync(path.join(dir, 'out'), { mode: 0o777 });
  writeFileSync(path.join(dir, 'in', 'a.txt'), 'hello');
  const probe = async (perl) => (await runExifTool(dir, (d) => ['-if', `print STDOUT (${perl}); 0`, `${d}/in/a.txt`], { timeoutMs: 8000 })).stdout.replace(/\s*1 files failed condition\s*$/, '');
  try {
    assert.equal(await probe('-e "/usr/bin/perl" ? "yes" : "no"'), 'yes', 'probe works');
    assert.equal(await probe('(-e "/etc/passwd" || -e "/home" || -e "/root") ? "yes" : "no"'), 'no');
    assert.equal(await probe('open(F, ">", "/job/in/x") ? "yes" : "no"'), 'no', 'source is read-only');
    assert.equal(await probe('open(F, ">", "/tool/x") ? "yes" : "no"'), 'no');
    assert.equal(await probe('open(F, ">", "/x") ? "yes" : "no"'), 'no');
    assert.equal(await probe('open(F, ">", "/job/out/x") ? "yes" : "no"'), 'yes');
    assert.equal(await probe('do { require IO::Socket::INET; IO::Socket::INET->new(PeerAddr => "1.1.1.1:443", Timeout => 2) ? "yes" : "no" }'), 'no');
    assert.equal(await probe('join ",", sort keys %ENV'), 'HOME,LC_ALL,PATH,PWD');
    await assert.rejects(runExifTool(dir, (d) => ['-if', 'while (1) {}', `${d}/in/a.txt`], { timeoutMs: 500 }), { code: 'timeout' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the worker refuses to start without a sandbox', () => {
  assert.throws(() => initSandbox('none'), /must be/);
});

test('rate limiter refills over time and tracks clients separately', () => {
  let t = 0;
  const ok = rateLimiter({ perMinute: 2, now: () => t });
  assert.deepEqual([ok('a'), ok('a'), ok('a'), ok('b')], [true, true, false, true]);
  t = 30_000;
  assert.equal(ok('a'), true);
});
