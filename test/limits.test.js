import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { sample, startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const code = (r) => r.json.error?.code;
const noLeftovers = () => assert.deepEqual(app.leftovers(), [], 'temporary job directories must be gone');

describe('limits', () => {
  test('an oversized upload is refused from its declared size, before the body is read', async () => {
    const { port } = new URL(app.base);
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ port, path: '/api/read', method: 'POST', headers: { 'Content-Type': 'application/vnd.photo-intel', 'Content-Length': 500 * 1024 * 1024 } }, (r) => { resolve(r.statusCode); req.destroy(); });
      req.on('error', reject);
      req.flushHeaders(); // no body is ever sent
    });
    assert.equal(status, 413);
  });

  test('a photo just over the limit is refused even when the envelope fits', async () => {
    const small = await startApp({ MAX_UPLOAD_MB: '1' });
    try {
      const over = Buffer.concat([sample('GPS.jpg'), Buffer.alloc(1024 * 1024)]);
      const r = await small.read(over);
      assert.equal(r.status, 413);
      assert.equal(code(r), 'too_large');
      assert.deepEqual(small.leftovers(), []);
      assert.equal((await small.read(sample('GPS.jpg'))).status, 200, 'still working afterwards');
    } finally { small.stop(); }
  });

  test('uploads without a size are refused', async () => {
    const r = await fetch(`${app.base}/api/read`, { method: 'POST', duplex: 'half', headers: { 'Content-Type': 'application/vnd.photo-intel' }, body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); c.close(); } }) });
    assert.equal(r.status, 411);
  });

  test('a run over the time limit is killed and cleaned up', async () => {
    const slow = await startApp({ READ_TIMEOUT_MS: '100' });
    try {
      // 25 MB of tiny JPEG segments keeps the parser busy for longer than 100 ms.
      const seg = Buffer.concat([Buffer.from([0xff, 0xfe, 0, 6]), Buffer.from('abcd')]);
      const r = await slow.read(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(8 * 3_000_000, seg)]));
      assert.equal(r.status, 422);
      assert.equal(code(r), 'timeout');
      assert.deepEqual(slow.leftovers(), []);
    } finally { slow.stop(); }
  });

  test('excess metadata output is cut off', async () => {
    const seg = (i) => { const t = Buffer.from(`${i}:`.padEnd(60_000, 'x')); const h = Buffer.from([0xff, 0xfe, 0, 0]); h.writeUInt16BE(t.length + 2, 2); return Buffer.concat([h, t]); };
    const gps = sample('GPS.jpg');
    const r = await app.read(Buffer.concat([gps.subarray(0, 2), ...Array.from({ length: 120 }, (_, i) => seg(i)), gps.subarray(2)]));
    assert.equal(code(r), 'output_limit');
    noLeftovers();
  });

  test('too many requests from one address are slowed down', async () => {
    const strict = await startApp({ REQUESTS_PER_MINUTE: '2' });
    try {
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await strict.read(sample('GPS.jpg'))).status);
      assert.deepEqual(codes, [200, 200, 429]);
    } finally { strict.stop(); }
  });

  test('other websites cannot post here', async () => {
    const r = await fetch(`${app.base}/api/read`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
    assert.equal(r.status, 415);
    const pre = await fetch(`${app.base}/api/read`, { method: 'OPTIONS' });
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
  });
});
