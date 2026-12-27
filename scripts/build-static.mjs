// Builds the browser-only version into dist/, ready for GitHub Pages or any
// static host. It reuses the server version's pages and photo pipeline, and
// swaps in the files from static/ where the two differ.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const from = (...p) => path.join(root, ...p);
const to = (...p) => path.join(dist, ...p);
const text = (...p) => readFileSync(from(...p), 'utf8');
const lock = JSON.parse(text('exiftool.lock.json'));

rmSync(dist, { recursive: true, force: true });
for (const d of ['shared', 'worker', 'engine', 'fonts', 'vendor']) mkdirSync(to(d), { recursive: true });

// ---- code shared with the server version ------------------------------------
for (const f of ['app.js', 'dom.js', 'map.js', 'styles.css', 'favicon.svg']) cpSync(from('public', f), to(f));
cpSync(from('shared/errors.js'), to('shared/errors.js'));
for (const f of ['edit.js', 'read.js', 'sniff.js', 'tags.js', 'pipeline.js']) cpSync(from('worker', f), to('worker', f));
// ---- replacements -------------------------------------------------------------
cpSync(from('static/config.js'), to('shared/config.js'));
cpSync(from('static/sandbox.js'), to('worker/sandbox.js'));
cpSync(from('static/job-worker.js'), to('job-worker.js'));
cpSync(from('static/api.js'), to('api.js'));
const tagdb = JSON.parse(text('vendor/tagdb.json'));
if (tagdb.version !== lock.version) throw new Error('Run: npm run setup');
writeFileSync(to('worker/tagdb.js'), `export default ${JSON.stringify(tagdb)};\n`);

// ---- third-party files ---------------------------------------------------------
cpSync(from('node_modules/leaflet/dist/leaflet-src.esm.js'), to('vendor/leaflet.js'));
cpSync(from('node_modules/leaflet/dist/leaflet.css'), to('vendor/leaflet.css'));
for (const w of ['400', '600']) for (const s of ['latin', 'latin-ext']) {
  cpSync(from(`node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-${s}-${w}-normal.woff2`), to(`fonts/plex-${s}-${w}.woff2`));
}

// ---- Perl engine -----------------------------------------------------------------
let engine = text('node_modules/@6over3/zeroperl-ts/dist/esm/index.js');
const patch = (find, replace) => {
  if (engine.split(find).length !== 2) throw new Error(`Engine changed, patch no longer fits: ${find.slice(0, 60)}`);
  engine = engine.replace(find, () => replace);
};
// Growing a file copied all of it for every 64 KB written. Grow geometrically instead.
patch('if(F>k(u.node))h=new Uint8Array(F),h.set(u.node.content,0);', 'if(F>k(u.node))h=__grow(u.node,F);');
// Take the compiled module we already have rather than downloading it per run.
patch('async function ce(e){', 'async function ce(e){if(e)return e();');
patch('n=await WebAssembly.instantiate(e,t.wrapImports(a));', 'n={instance:await WebAssembly.instantiate(e,t.wrapImports(a))};');
engine = `// @6over3/zeroperl-ts 1.0.10, Apache-2.0. Modified by PHOTO INTEL: see scripts/build-static.mjs.
function __grow(node,size){const old=node.content,had=old.byteLength;let b=node.__buf;if(!b||old.buffer!==b||b.byteLength<size){b=new ArrayBuffer(Math.max(size*2,65536));new Uint8Array(b).set(old);node.__buf=b}else new Uint8Array(b,had,size-had).fill(0);return new Uint8Array(b,0,size)}
${engine}`;
writeFileSync(to('engine/zeroperl.js'), engine);

// ---- ExifTool library, one compressed file ------------------------------------------
const tool = from('vendor/exiftool');
const files = [['exiftool', readFileSync(path.join(tool, 'exiftool'))]];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(tool, full).split(path.sep).join('/');
    // Not used by this app: translations, the city database and manuals.
    if (/ExifTool\/(Lang|Geolocation\.dat)$|\.pod$/.test(rel)) continue;
    if (statSync(full).isDirectory()) walk(full); else files.push([rel, readFileSync(full)]);
  }
};
walk(path.join(tool, 'lib'));
const index = Buffer.from(JSON.stringify(files.map(([p, b]) => [p, b.length])));
const len = Buffer.alloc(4);
len.writeUInt32BE(index.length);

const asset = (name, bytes) => {
  const packed = gzipSync(bytes, { level: 9 });
  const file = `engine/${name}-${createHash('sha256').update(packed).digest('hex').slice(0, 12)}.bin`;
  writeFileSync(to(file), packed);
  return { file, size: packed.length };
};
const ASSETS = {
  engine: asset('perl', readFileSync(from('node_modules/@6over3/zeroperl-ts/dist/esm/zeroperl.wasm'))),
  library: asset('exiftool', Buffer.concat([len, index, ...files.map(([, b]) => b)])),
};
const MAP = { url: process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: process.env.MAP_ATTRIBUTION || '© OpenStreetMap contributors' };
writeFileSync(to('assets.js'), `export const TOOL = ${JSON.stringify({ name: 'ExifTool', version: lock.version })};\nexport const ASSETS = ${JSON.stringify(ASSETS)};\nexport const MAP = ${JSON.stringify(MAP)};\n`);

// ---- page ------------------------------------------------------------------------------
const megabytes = Math.round((ASSETS.engine.size + ASSETS.library.size) / 1e6);
const tiles = new URL(MAP.url.replace('{s}.', '').replace(/[{}]/g, '')).origin;
// A static host cannot send headers, so the policy goes in the page.
const csp = ["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self'", "font-src 'self'", "connect-src 'self'",
  `img-src 'self' blob: data: ${tiles}`, "form-action 'none'", "base-uri 'none'"].join('; ');
let page = text('public/index.html');
const swap = (find, replace) => { const next = page.replace(find, () => replace); if (next === page) throw new Error(`Page changed: ${find}`); page = next; };
swap('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="referrer" content="strict-origin-when-cross-origin">`);
swap(/ {4}<!-- handling -->[\s\S]*<!-- \/handling -->\n/, text('static/handling.html').replace('@SIZE@', megabytes));
swap('needs JavaScript to send your photo and show the results', 'needs JavaScript to read your photo');
writeFileSync(to('index.html'), page);
writeFileSync(to('.nojekyll'), '');

// ---- licenses -----------------------------------------------------------------------------
const section = (title, body) => `${'='.repeat(78)}\n${title}\n${'='.repeat(78)}\n\n${body.trim()}\n\n`;
const readme = text('vendor/exiftool/README');
writeFileSync(to('licenses.txt'), [
  section(`ExifTool ${lock.version} by Phil Harvey: https://exiftool.org/\nUnmodified source: ${lock.url}\nTranslations, the city database and manuals are left out.`, readme.slice(readme.indexOf('COPYRIGHT AND LICENSE'), readme.indexOf('DISTRIBUTION FILES'))),
  section('zeroperl-ts 1.0.10 (Perl 5 compiled to WebAssembly), Apache-2.0, modified\nhttps://github.com/6over3/zeroperl-ts\nPerl itself: GPL or Artistic License, https://dev.perl.org/licenses/', text('static/APACHE-2.0.txt')),
  section('Leaflet 1.9.4, BSD-2-Clause', text('node_modules/leaflet/LICENSE')),
  section('IBM Plex Mono, SIL Open Font License 1.1', text('node_modules/@fontsource/ibm-plex-mono/LICENSE')),
].join(''));

console.log(`dist/ built: ExifTool ${lock.version}, ${files.length} library files, engine ${(ASSETS.engine.size / 1e6).toFixed(1)} MB + library ${(ASSETS.library.size / 1e6).toFixed(1)} MB`);
