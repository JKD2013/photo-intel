import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ROOT, exiftool, rowsOf, sample, startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const noLeftovers = () => assert.deepEqual(app.leftovers(), [], 'temporary job directories must be gone');

describe('reading', () => {
  test('groups real tags and returns signed coordinates', async () => {
    const { status, json } = await app.read(sample('GPS.jpg'));
    assert.equal(status, 200);
    assert.ok(json.sections.device.some((r) => r.id === 'IFD0:Model' && r.value === 'FinePixS1Pro'));
    assert.ok(json.sections.capture.some((r) => r.tag === 'ShutterSpeedValue'));
    assert.ok(json.sections.timestamps.some((r) => r.tag === 'DateTimeOriginal' && r.value === '2002:07:13 15:58:28'));
    assert.ok(Math.abs(json.gps.lat - 54.98966667) < 1e-6 && Math.abs(json.gps.lon + 1.91416667) < 1e-6);
    assert.equal(json.cleanup.tempFilesDeleted, true);
    noLeftovers();
  });

  test('every value shown is one ExifTool returned', async () => {
    const photo = sample('Canon.jpg');
    const { json } = await app.read(photo);
    const direct = JSON.parse(exiftool(photo, '-j', '-a', '-G1', '-api', 'structformat=jsonq'))[0];
    const shown = rowsOf(json).filter((r) => !r.id.includes('#'));
    assert.ok(shown.length > 50);
    for (const r of shown) assert.deepEqual(r.value, direct[`${r.group}:${r.tag}`], r.id);
  });

  test("never reports the server's own temporary file as metadata", async () => {
    const { json } = await app.read(sample('GPS.jpg'));
    const all = JSON.stringify(json);
    for (const s of ['FileModifyDate', 'FileName', 'Directory', 'FilePermissions', '/job', 'photo-intel', app.tmp]) assert.ok(!all.includes(s), s);
  });

  test('a photo with no GPS is a normal result', async () => {
    const { status, json } = await app.read(sample('Canon.jpg'));
    assert.equal(status, 200);
    assert.equal(json.gps, null);
    assert.equal(json.sections.location.length, 0);
    assert.equal(json.error, undefined);
  });

  test('finds coordinates stored only in XMP', async () => {
    const edited = await app.edit(sample('Canon.jpg'), [{ op: 'set', group: 'IFD0', tag: 'Artist', value: 'x' }]);
    assert.equal(edited.status, 200);
    const dir = mkdtempSync(path.join(tmpdir(), 'pi-xmp-'));
    writeFileSync(path.join(dir, 'a.jpg'), sample('Canon.jpg'));
    execFileSync('perl', [path.join(ROOT, 'vendor/exiftool/exiftool'), '-config', '', '-q', '-XMP-exif:GPSLatitude=-33.5', '-XMP-exif:GPSLongitude=151.25', '-o', path.join(dir, 'b.jpg'), path.join(dir, 'a.jpg')]);
    const { json } = await app.read(readFileSync(path.join(dir, 'b.jpg')));
    rmSync(dir, { recursive: true });
    assert.deepEqual([json.gps.lat, json.gps.lon], [-33.5, 151.25]);
  });

  for (const [name, type] of [['PNG.png', 'PNG'], ['RIFF.webp', 'Extended WEBP'], ['QuickTime.heic', 'HEIF'], ['QuickTime.avif', 'AVIF'], ['ExifTool.tif', 'TIFF']]) {
    test(`accepts ${type}`, async () => {
      const { status, json } = await app.read(sample(name));
      assert.equal(status, 200);
      assert.equal(json.file.type, type);
    });
  }
});
