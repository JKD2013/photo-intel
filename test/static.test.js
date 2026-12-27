import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { rowsOf, sample, startApp } from './helpers.js';
import { loadStatic, plain } from './static-helpers.js';

describe('browser build: edits, refusals and limits', () => {
  let app; let wasm;
  before(async () => { [app, wasm] = await Promise.all([startApp(), loadStatic()]); });
  after(() => app.stop());

  test('edited copies are byte-identical', async () => {
    const edits = [{ op: 'set', group: 'IFD0', tag: 'Model', value: 'Caméra <b> 日本' }, { op: 'set', group: 'ExifIFD', tag: 'DateTimeOriginal', value: '1999:12:31 23:59:59' }, { op: 'setGps', lat: -33.856784, lon: 151.215297 }];
    for (const f of ['GPS.jpg', 'Canon.jpg', 'QuickTime.heic', 'PNG.png', 'RIFF.webp', 'ExifTool.tif']) {
      const [a, b] = await Promise.all([app.edit(sample(f), edits), wasm.edit(sample(f), edits)]);
      assert.equal(a.status, 200, f);
      assert.deepEqual(plain(b), plain(a), f);
      assert.ok(Buffer.from(b.bytes).equals(a.bytes), f);
    }
  });

  test('refuses the same bad files and bad edits', async () => {
    const junk = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 0x5a)]);
    for (const b of [junk, sample('GPS.jpg').subarray(0, 1200), Buffer.concat([Buffer.from('II*\0'), Buffer.alloc(60)]), Buffer.from('plain text, not a photo')]) {
      assert.deepEqual((await wasm.read(b)).json.error.code, (await app.read(b)).json.error.code);
    }
    for (const e of [[{ op: 'set', group: 'ExifIFD', tag: 'DateTimeOriginal', value: 'last tuesday' }], [{ op: 'set', group: 'File', tag: 'SymLink', value: 'x' }], []]) {
      assert.deepEqual((await wasm.edit(sample('GPS.jpg'), e)).json, (await app.edit(sample('GPS.jpg'), e)).json);
    }
  });

  test('only the pinned ExifTool is loaded, never the copy inside the engine', async () => {
    const job = wasm.sandbox.createJob(new Uint8Array(sample('GPS.jpg')), 'jpg');
    const { stdout } = await wasm.sandbox.runExifTool(job.dir, (d) => ['-if', 'print STDOUT join("\\n", grep { /ExifTool/ } values %INC); 0', `${d}/in/photo.jpg`]);
    const loaded = stdout.split('\n').filter((l) => /\.pm$/.test(l));
    assert.ok(loaded.length > 3);
    for (const l of loaded) assert.match(l, /^\/tool\/lib\//);
  });

  test('a large photo is handled in reasonable time', async () => {
    const j = sample('GPS.jpg');
    const big = Buffer.concat([j.subarray(0, -2), Buffer.alloc(25_000_000, 7), j.subarray(-2)]);
    const t = performance.now();
    const r = await wasm.clean(big);
    assert.equal(r.json.error, undefined);
    assert.equal(rowsOf((await wasm.read(r.bytes)).json).filter((x) => x.group === 'IFD0').length, 0);
    assert.ok(performance.now() - t < 30_000, `${Math.round(performance.now() - t)} ms`);
  });
});
