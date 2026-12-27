import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { exiftool, sample, startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const noLeftovers = () => assert.deepEqual(app.leftovers(), [], 'temporary job directories must be gone');

describe('isolation and deletion', () => {
  test('parallel users only ever get their own photo back', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `user-${i}`);
    const results = await Promise.all(names.map((n) => app.edit(sample('GPS.jpg'), [{ op: 'set', group: 'IFD0', tag: 'Artist', value: n }])));
    results.forEach((r, i) => {
      assert.equal(r.status, 200);
      assert.equal(exiftool(r.bytes, '-b', '-IFD0:Artist'), names[i]);
    });
    noLeftovers();
  });

  test('disconnecting mid-job stops it and deletes its files', async () => {
    const big = Buffer.concat([sample('GPS.jpg'), Buffer.alloc(20 * 1024 * 1024, 1)]);
    for (const wait of [5, 40, 90, 140]) {
      const c = new AbortController();
      const p = app.read(big, { signal: c.signal });
      setTimeout(() => c.abort(), wait);
      await p.catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 400));
    noLeftovers();
    assert.equal((await app.read(sample('GPS.jpg'))).status, 200);
  });

  test('nothing is reachable by URL, cached or logged', async () => {
    const r = await app.read(sample('GPS.jpg'));
    assert.equal(r.headers.get('cache-control'), 'no-store');
    for (const p of ['/uploads', '/api/read', '/..%2f..%2fetc/passwd', '/vendor/tagdb.json', '/package.json', '/worker/index.js']) {
      assert.notEqual((await fetch(app.base + p)).status, 200, p);
    }
    assert.ok(!app.logs.join('').match(/GPS\.jpg|FinePix|54\.98/));
  });

  test('pages carry a strict content policy', async () => {
    const r = await fetch(app.base);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src 'self';/);
    assert.ok(!csp.includes('unsafe'));
  });
});
