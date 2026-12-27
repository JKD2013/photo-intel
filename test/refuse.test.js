import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { sample, startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const code = (r) => r.json.error?.code;
const noLeftovers = () => assert.deepEqual(app.leftovers(), [], 'temporary job directories must be gone');

describe('refusing files', () => {
  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const malformed = {
    'JPEG header followed by junk': Buffer.concat([jpegHeader, Buffer.alloc(4000, 0x5a)]),
    'JPEG cut off partway through its metadata': sample('GPS.jpg').subarray(0, 1200),
    'PNG signature with nothing after it': Buffer.concat([sample('PNG.png').subarray(0, 8), Buffer.alloc(50)]),
    'TIFF header with nothing after it': Buffer.concat([Buffer.from('II*\0'), Buffer.alloc(60)]),
    'HEIC brand with no image': Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic\0\0\0\0mif1heic')]),
  };
  for (const [name, bytes] of Object.entries(malformed)) {
    test(`malformed: ${name}`, async () => {
      const r = await app.read(bytes);
      assert.equal(r.status, 422);
      assert.equal(code(r), 'malformed');
      noLeftovers();
    });
  }

  const unsupported = {
    PDF: sample('PDF.pdf'), 'text renamed to .jpg': Buffer.from('hello, I am not a photo at all'), SVG: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    'Windows program': sample('EXE.exe'), GIF: sample('GIF.gif'), 'DjVu (CVE-2021-22204 vector)': sample('DjVu.djvu'), video: sample('QuickTime.mov'),
    'camera RAW that looks like TIFF': sample('DNG.dng'), 'Canon CR2': sample('CanonRaw.cr2'), 'a web address': Buffer.from('https://example.com/photo.jpg'),
  };
  for (const [name, bytes] of Object.entries(unsupported)) {
    test(`unsupported: ${name}`, async () => {
      const r = await app.read(bytes);
      assert.equal(r.status, 415);
      assert.equal(code(r), 'unsupported');
      noLeftovers();
    });
  }

  test('empty upload', async () => assert.equal(code(await app.read(Buffer.alloc(0))), 'empty'));

  test('export refuses the same files', async () => {
    assert.equal(code(await app.clean(sample('PDF.pdf'))), 'unsupported');
    assert.equal(code(await app.clean(malformed['JPEG header followed by junk'])), 'malformed');
    noLeftovers();
  });
});
