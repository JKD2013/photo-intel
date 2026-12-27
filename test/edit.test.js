import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { exiftool, row, sample, startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const code = (r) => r.json.error?.code;
const noLeftovers = () => assert.deepEqual(app.leftovers(), [], 'temporary job directories must be gone');

describe('editing', () => {
  test('changed and removed fields survive a re-export and re-read', async () => {
    const photo = sample('GPS.jpg');
    const hash = createHash('sha256').update(photo).digest('hex');
    const r = await app.edit(photo, [
      { op: 'set', group: 'ExifIFD', tag: 'DateTimeOriginal', value: '1999:12:31 23:59:59' },
      { op: 'set', group: 'IFD0', tag: 'Model', value: 'Caméra <b>Ünï</b> 日本' },
      { op: 'remove', group: 'IFD0', tag: 'Artist' },
      { op: 'setGps', lat: -33.856784, lon: 151.215297 },
    ]);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.original, { sha256: hash, unchanged: true });
    assert.equal(r.json.imageDataIdentical, true);

    const { json } = await app.read(r.bytes);
    assert.equal(row(json, 'ExifIFD:DateTimeOriginal').value, '1999:12:31 23:59:59');
    assert.equal(row(json, 'IFD0:Model').value, 'Caméra <b>Ünï</b> 日本');
    assert.equal(row(json, 'IFD0:Artist'), undefined);
    assert.ok(Math.abs(json.gps.lat + 33.856784) < 1e-5 && Math.abs(json.gps.lon - 151.215297) < 1e-5);

    const direct = JSON.parse(exiftool(r.bytes, '-j', '-n', '-GPSLatitude', '-GPSLongitude', '-Artist', '-DateTimeOriginal'))[0];
    assert.ok(Math.abs(direct.GPSLatitude + 33.856784) < 1e-5, 'checked with ExifTool outside the app');
    assert.equal(direct.Artist, undefined);
    assert.equal(row(json, 'IFD0:Make').value, 'FUJIFILM', 'untouched fields stay');

    const d = Object.fromEntries(r.json.changes.map((c) => [c.id, c.change]));
    assert.equal(d['IFD0:Artist'], 'removed');
    assert.equal(d['IFD0:Model'], 'changed');
    noLeftovers();
  });

  test('GPS can be added to a photo that had none', async () => {
    const r = await app.edit(sample('Canon.jpg'), [{ op: 'setGps', lat: 0.5, lon: -179.9 }]);
    const { json } = await app.read(r.bytes);
    assert.deepEqual([json.gps.lat, json.gps.lon], [0.5, -179.9]);
  });

  test('all location data can be removed while the rest stays', async () => {
    const r = await app.edit(sample('GPS.jpg'), [{ op: 'removeLocation' }]);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.remainingLocation, 0);
    const { json } = await app.read(r.bytes);
    assert.equal(json.gps, null);
    assert.deepEqual(json.sections.location, []);
    assert.ok(row(json, 'IFD0:Model'));
    assert.equal(exiftool(r.bytes, '-s', '-a', '-GPS*', '-City', '-Country*').trim(), '');
  });

  test('keyword lists are edited as lists', async () => {
    const r = await app.edit(sample('IPTC.jpg'), [{ op: 'set', group: 'IPTC', tag: 'Keywords', value: ['one, with comma', 'two'] }]);
    const { json } = await app.read(r.bytes);
    assert.deepEqual(row(json, 'IPTC:Keywords').value, ['one, with comma', 'two']);
  });

  test('a value ExifTool rejects fails the whole export and names the field', async () => {
    const r = await app.edit(sample('GPS.jpg'), [
      { op: 'set', group: 'ExifIFD', tag: 'DateTimeOriginal', value: 'last tuesday' },
      { op: 'set', group: 'IFD0', tag: 'Make', value: 'OK' },
    ]);
    assert.equal(r.status, 422);
    assert.equal(code(r), 'fields_rejected');
    assert.deepEqual(r.json.error.fields.map((f) => f.id), ['ExifIFD:DateTimeOriginal']);
    assert.match(r.json.error.fields[0].reason, /YYYY:mm:dd/);
  });

  test('works on HEIC, PNG, WebP and TIFF', async () => {
    for (const f of ['QuickTime.heic', 'PNG.png', 'RIFF.webp', 'ExifTool.tif']) {
      const r = await app.edit(sample(f), [{ op: 'set', group: 'IFD0', tag: 'Model', value: 'Edited' }, { op: 'setGps', lat: 10, lon: 20 }]);
      assert.equal(r.status, 200, `${f} ${JSON.stringify(r.json.error)}`);
      const { json } = await app.read(r.bytes);
      assert.equal(row(json, 'IFD0:Model').value, 'Edited', f);
      assert.equal(json.gps.lat, 10, f);
    }
  });

  test('values that look like ExifTool syntax are stored as plain text', async () => {
    // "-TAG<=FILE" reads a file and "-TAG<OTHER" copies a tag. Neither may be reachable from a value.
    for (const value of ['x<=/etc/passwd', '<=/etc/passwd', '<${FileName}', '=a', '+=1', '@', '-execute', '$(id)', '`id`', '| id', 'line one\nline two']) {
      const r = await app.edit(sample('GPS.jpg'), [{ op: 'set', group: 'IFD0', tag: 'ImageDescription', value }]);
      assert.equal(r.status, 200, value);
      assert.equal(exiftool(r.bytes, '-b', '-IFD0:ImageDescription'), value);
    }
  });

  test('instructions that could reach the filesystem or options are refused', async () => {
    const bad = [
      { op: 'set', group: 'System', tag: 'FileName', value: '/tmp/x' }, { op: 'set', group: 'File', tag: 'SymLink', value: '/tmp/x' },
      { op: 'set', group: 'File', tag: 'HardLink', value: '/tmp/x' }, { op: 'set', group: 'File', tag: 'Geotag', value: '/etc/passwd' },
      { op: 'set', group: 'IFD0', tag: 'Make<', value: '/etc/passwd' }, { op: 'set', group: 'IFD0', tag: 'Make<=', value: 'x' },
      { op: 'set', group: '-config', tag: 'x', value: 'y' }, { op: 'set', group: 'IFD0', tag: 'All', value: '' }, { op: 'remove', group: 'EXIF', tag: 'All' },
      { op: 'set', group: 'IFD0', tag: 'StripOffsets', value: '0' }, { op: 'set', group: 'IFD0', tag: 'Make', value: { a: 1 } }, { op: 'set', group: 'IFD0', tag: 'Make', value: 'a\u0000b' },
      { op: 'set', group: 'IFD0', tag: 'Make', value: 'x'.repeat(3000) }, { op: 'set', group: 'IFD0', tag: 'Make', value: '' }, { op: 'setGps', lat: 91, lon: 0 }, { op: 'setGps', lat: '1', lon: 0 },
      { op: 'set', group: 'IFD0', tag: '__proto__', value: 'x' }, { op: 'nope' }, null,
    ];
    for (const e of bad) {
      const r = await app.edit(sample('GPS.jpg'), [e]);
      assert.equal(r.status, 400, JSON.stringify(e));
    }
    assert.equal((await app.edit(sample('GPS.jpg'), [])).status, 400);
    noLeftovers();
  });
});
