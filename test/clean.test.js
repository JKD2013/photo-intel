import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { exiftool, row, sample, startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const noLeftovers = () => assert.deepEqual(app.leftovers(), [], 'temporary job directories must be gone');

describe('clean copy', () => {
  const PRIVATE = ['-a', '-u', '-s', '-G1', '-EXIF:Make', '-Model', '-Software', '-Artist', '-Copyright', '-ImageDescription', '-Time:All', '-Location:All', '-Author:All', '-XMP:All', '-IPTC:All', '-MakerNotes:All', '-ICC_Profile:All', '-ThumbnailImage', '-Comment', '--System:All'];
  for (const f of ['GPS.jpg', 'Canon.jpg', 'Nikon.jpg', 'Apple.jpg', 'Sony.jpg', 'Panasonic.jpg', 'ExifTool.jpg', 'XMP.jpg', 'IPTC.jpg', 'AFCP.jpg', 'FotoStation.jpg', 'PNG.png', 'RIFF.webp', 'QuickTime.heic', 'QuickTime.avif', 'ExifTool.tif', 'GeoTiff.tif']) {
    test(`leaves nothing identifying in ${f}`, async () => {
      const r = await app.clean(sample(f));
      assert.equal(r.status, 200, JSON.stringify(r.json.error));
      assert.deepEqual(r.json.remaining, []);
      assert.equal(exiftool(r.bytes, ...PRIVATE).trim(), '');
      assert.notEqual(r.json.imageDataIdentical, false);
      noLeftovers();
    });
  }

  test('removes data hidden after the end of a JPEG', async () => {
    const r = await app.clean(Buffer.concat([sample('GPS.jpg'), Buffer.from('SECRET-TRAILER'), sample('Apple.jpg')]));
    assert.equal(r.status, 200);
    assert.ok(!r.bytes.includes('SECRET-TRAILER') && !r.bytes.includes('Apple'));
  });

  test('metadata added to a HEIC is really gone from the bytes', async () => {
    const e = await app.edit(sample('QuickTime.heic'), [{ op: 'set', group: 'IFD0', tag: 'Artist', value: 'FINDME-NAME' }, { op: 'setGps', lat: 1, lon: 2 }]);
    assert.ok(e.bytes.includes('FINDME-NAME'));
    const c = await app.clean(e.bytes);
    assert.ok(!c.bytes.includes('FINDME-NAME'));
  });

  test('keeps rotation and colour profile only when asked', async () => {
    const rotated = (await app.edit(sample('ExifTool.jpg'), [{ op: 'set', group: 'IFD0', tag: 'Orientation', value: 'Rotate 90 CW' }])).bytes;
    const plain = (await app.read((await app.clean(rotated)).bytes)).json;
    assert.equal(row(plain, 'IFD0:Orientation'), undefined);
    const kept = await app.clean(rotated, { keepOrientation: true, keepColorProfile: true });
    const { json } = await app.read(kept.bytes);
    assert.equal(row(json, 'IFD0:Orientation').num, '6');
    assert.equal(row(json, 'ICC_Profile:ProfileDescription').value, 'Adobe RGB (1998)');
    assert.equal(row(json, 'IFD0:Make'), undefined);
  });
});
