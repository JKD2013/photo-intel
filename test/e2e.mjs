// Drives the real app in Chromium at desktop and phone size.
//   node test/e2e.mjs            the server version
//   node test/e2e.mjs static     the browser-only build in dist/
//   node test/e2e.mjs https://…  a published browser-only copy
// Needs Playwright available to Node. Screenshots go to test/output.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ROOT, exiftool, sample, serveStatic, startApp } from './helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = path.join(ROOT, 'test/output');
mkdirSync(out, { recursive: true });
const file = (name, buffer, mimeType = 'image/jpeg') => ({ name, buffer, mimeType });
const tagged = readFileSync(path.join(ROOT, 'test/tagged.jpg'));
const target = process.argv[2] ?? 'server';
const isStatic = target !== 'server';
const app = target.startsWith('https:') ? { base: target, leftovers: () => [], stop() {} } : isStatic ? await serveStatic() : await startApp({ MAX_UPLOAD_MB: '5' });
const origin = new URL(app.base).origin;
const browser = await chromium.launch();

async function run(name, contextOptions) {
  const ctx = await browser.newContext({ acceptDownloads: true, ...contextOptions });
  const page = await ctx.newPage();
  const problems = []; const outside = []; let posted = 0;
  page.on('request', (r) => { if (r.method() !== 'GET') posted += 1; });
  page.on('console', (m) => { if (m.type() === 'error' && !/tile\.openstreetmap|status of 4\d\d|ERR_FILE_NOT_FOUND/.test(m.text() + m.location().url)) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(origin)) outside.push({ url: r.url(), method: r.method(), body: r.postData(), headers: r.headers() }); });
  const shot = (s, fullPage = true) => page.screenshot({ path: path.join(out, `${isStatic ? 'static-' : ''}${name}-${s}.png`), fullPage });
  const fits = async (s) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), contextOptions.viewport.width, `${name} ${s}: page scrolls sideways`);
  const choose = (f) => page.locator('#file').setInputFiles(f);
  const save = async (label) => { const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]); return { name: d.suggestedFilename(), bytes: readFileSync(await d.path()) }; };
  const step = (s) => console.log(`  ${name}: ${s}`);

  await page.goto(app.base);
  await page.waitForFunction(() => document.querySelector('.tool-name').textContent.includes('13.'));
  assert.ok(!(await page.locator('#results').isVisible()));
  assert.equal(await page.locator('.row').count(), 0, 'no example metadata before a photo is chosen');
  await fits('start'); await shot('1-start');
  if (isStatic) {
    // Cancelling while ExifTool is still loading must leave a page that works.
    await choose(file('first.jpg', tagged)); await page.locator('#cancel').click();
    assert.ok(await page.locator('#start').isVisible());
  }

  // refusals
  await choose(file('notes.jpg', Buffer.from('this is not a photo, just text')));
  await page.getByText('Unsupported file').first().waitFor();
  await choose(file('broken.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 1)])));
  await page.getByText('This photo could not be read').first().waitFor();
  await fits('error'); await shot('2-malformed');
  posted = 0;
  await choose(file('huge.jpg', Buffer.concat([tagged, Buffer.alloc((isStatic ? 31 : 6) * 1024 * 1024)])));
  await page.getByText('That photo is too large').first().waitFor();
  assert.equal(posted, 0, 'oversized file is never uploaded');
  await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/uri-list', 'https://example.com/a.jpg'); dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true })); });
  await page.getByText('Links are not fetched').first().waitFor();
  step('unsupported, malformed, oversized and link drops refused');

  // photo without GPS
  await choose(file('no-gps.jpg', sample('Canon.jpg')));
  await page.getByText('No GPS coordinates').waitFor();
  assert.ok(await page.getByText('This is not an error').isVisible());
  assert.equal(await page.locator('#map').count(), 0);
  assert.equal(outside.length, 0, 'nothing outside was contacted without GPS');
  await fits('no gps'); await shot('3-no-gps');
  await page.locator('#clear').click();
  step('no-GPS photo explained, no map loaded');

  // photo with GPS
  await choose(file('IMG_20260504_102030.jpg', tagged));
  await page.locator('#coordinates').waitFor();
  assert.equal(await page.locator('#coordinates').textContent(), '51.477928, -0.001545');
  await page.waitForFunction(() => document.querySelectorAll('.leaflet-tile-loaded').length > 3, null, { timeout: 20000 }).catch(() => console.log('  (map images did not load here)'));
  assert.ok(await page.locator('.pin').isVisible());
  await fits('results'); await shot('4-results'); await shot('4-results-fold', false);
  for (const r of outside) {
    assert.match(r.url, /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    assert.equal(r.method, 'GET'); assert.equal(r.body, null);
    assert.ok(!r.headers.referer || new URL(r.headers.referer).pathname === '/');
  }
  assert.ok(outside.length > 0);
  step(`GPS plotted; ${outside.length} outside requests, all plain map tiles`);

  // edit
  await page.locator('#edit').click();
  assert.ok(await page.locator('#export').isDisabled());
  const field = (id) => page.locator(`.row[data-id="${id}"] input, .row[data-id="${id}"] textarea`);
  await field('ExifIFD:DateTimeOriginal').fill('nonsense');
  await field('IFD0:Model').fill('<img src=x onerror=alert(1)>');
  await page.getByRole('button', { name: 'Remove Artist' }).click({ force: true, timeout: 1000 }).catch(async () => { await page.locator('.group[data-section="other"] summary').click(); await page.getByRole('button', { name: 'Remove Artist' }).click(); });
  await page.locator('#lat').fill('-33.856784'); await page.locator('#lon').fill('151.215297');
  assert.equal(await page.locator('#bar-note').textContent(), '4 changes');
  await fits('edit'); await shot('5-edit');
  await page.locator('#export').click();
  await page.locator('.row.bad .why').waitFor();
  assert.match(await page.locator('.row.bad .why').textContent(), /YYYY:mm:dd/);
  await shot('5-edit-rejected', false);
  assert.equal(await page.locator('#bar-note').textContent(), '4 changes', 'other edits are kept');
  await field('ExifIFD:DateTimeOriginal').fill('1999:12:31 23:59:59');
  await page.locator('#export').click();
  await page.getByText('Edited copy ready').waitFor();
  await fits('report'); await shot('6-edited');
  const edited = await save();
  assert.equal(edited.name, 'IMG_20260504_102030-edited.jpg');
  const tags = JSON.parse(exiftool(edited.bytes, '-j', '-n', '-Model', '-Artist', '-DateTimeOriginal', '-GPSLatitude', '-GPSLongitude'))[0];
  assert.deepEqual([tags.Model, tags.Artist, tags.DateTimeOriginal, tags.GPSLatitude.toFixed(4), tags.GPSLongitude.toFixed(4)], ['<img src=x onerror=alert(1)>', undefined, '1999:12:31 23:59:59', '-33.8568', '151.2153']);
  step('edited copy exported and confirmed with ExifTool');

  // the edited copy, read back through the page
  await page.locator('#clear').click();
  assert.equal(await page.locator('.row').count(), 0);
  await choose(file('edited.jpg', edited.bytes));
  await page.getByText('-33.856784, 151.215297').waitFor();
  assert.equal(await page.locator('.row[data-id="IFD0:Model"] .val').textContent(), '<img src=x onerror=alert(1)>', 'markup is shown as text');

  // remove location only
  await page.locator('#edit').click(); await page.locator('#drop-location').click();
  await shot('7-remove-location');
  await page.locator('#export').click(); await page.getByText('Edited copy ready').waitFor();
  assert.equal(exiftool((await save()).bytes, '-s', '-a', '-GPS*', '-City').trim(), '');
  step('all location data removed on request');

  // clean copy
  await page.locator('#clean').click(); await shot('8-clean-dialog', false);
  await page.getByRole('button', { name: 'Make clean copy' }).click();
  await page.getByText('Clean copy ready').waitFor(); await shot('9-clean');
  const clean = await save();
  assert.equal(clean.name, 'photo-clean.jpg');
  assert.equal(exiftool(clean.bytes, '-a', '-s', '-EXIF:All', '-XMP:All', '-IPTC:All', '-Time:All', '--System:All').trim(), '');
  step('clean copy has no metadata left');

  // clear results
  const loads = (u) => page.evaluate((src) => new Promise((r) => { const i = new Image(); i.onload = () => r(true); i.onerror = () => r(false); i.src = src; }), u);
  const urls = [await page.locator('#download').getAttribute('href'), await page.locator('#preview img').getAttribute('src')];
  for (const u of urls) assert.equal(await loads(u), true, 'photo is in memory before clearing');
  await page.locator('#clear').click();
  assert.ok(await page.locator('#start').isVisible());
  assert.equal(await page.locator('.row, #preview img, #report *').count(), 0);
  assert.equal(await page.locator('#file').inputValue(), '');
  assert.ok(!(await page.content()).includes('edited.jpg'));
  for (const u of urls) assert.equal(await loads(u), false, 'photo and export are released by clearing');
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length), 0);
  assert.deepEqual(app.leftovers(), []);
  await shot('10-cleared', false);
  assert.deepEqual(problems, []);
  if (isStatic) { assert.equal(posted, 0, 'the photo was never sent anywhere'); step('no request ever carried data'); }
  step(`Clear results emptied the page${isStatic ? '' : '; server work folder empty'}`);
  await ctx.close();
}

try {
  const results = await Promise.allSettled([run('desktop', { viewport: { width: 1440, height: 900 } }), run('mobile', { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })]);
  for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
  if (!process.exitCode) console.log('e2e passed');
} finally { await browser.close(); app.stop(); }
