// Asks the pinned ExifTool which tags it can write (`-listx`) and stores a
// compact lookup. The UI uses it to mark fields editable or read-only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const lock = JSON.parse(readFileSync(path.join(root, 'exiftool.lock.json'), 'utf8'));
const tool = path.join(root, 'vendor', 'exiftool', 'exiftool');
const run = (...args) => execFileSync('perl', [tool, '-config', '', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const version = run('-ver').trim();
if (version !== lock.version) throw new Error(`Expected ExifTool ${lock.version}, found ${version}`);

const attrs = (text) => Object.fromEntries([...text.matchAll(/([\w]+)='([^']*)'/g)].map((m) => [m[1], m[2]]));
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// groups["EXIF:IFD0"].Make = "w" | "wp" (p = permanent: editable, not removable)
const groups = {};
const primary = new Set();
let table = {};
for (const line of run('-listx', '-s', '-f').split('\n')) {
  if (line.startsWith('<table ')) table = attrs(line);
  else if (line.startsWith(' <tag ')) {
    const tag = attrs(line);
    if (tag.writable !== 'true') continue;
    const key = `${tag.g0 ?? table.g0}:${tag.g1 ?? table.g1}`;
    const flags = (tag.flags ?? '').split(',');
    const code = 'w' + (flags.includes('Permanent') ? 'p' : '');
    const slot = (groups[key] ??= {});
    // The same name can appear in several tables. The standard EXIF and GPS tables
    // decide for those groups; elsewhere keep the least capable answer.
    const id = `${key}:${tag.name}`;
    if (table.name === 'Exif::Main' || table.name === 'GPS::Main') {
      if (!primary.has(id) || code === 'w') slot[tag.name] = code;
      primary.add(id);
    } else if (!primary.has(id) && slot[tag.name] !== 'wp') slot[tag.name] = code;
  }
}

// Allowed values for enumerated EXIF tags, so the editor can suggest them.
const choices = {};
let current = null;
let inExif = false;
for (const line of run('-lang', 'en', '-listx', '-EXIF:all').split('\n')) {
  if (line.startsWith('<table ')) inExif = attrs(line).g0 === 'EXIF' || attrs(line).name === 'GPS::Main';
  else if (line.startsWith(' <tag ')) { const t = attrs(line); current = inExif && t.writable === 'true' ? t.name : null; }
  else if (current) {
    const m = line.match(/<val lang='en'>(.*?)<\/val>/);
    if (m) (choices[current] ??= new Set()).add(unescape(m[1]));
  }
}
const small = Object.fromEntries(Object.entries(choices).filter(([, v]) => v.size <= 40).map(([k, v]) => [k, [...v]]));

writeFileSync(path.join(root, 'vendor', 'tagdb.json'), JSON.stringify({ version, groups, choices: small }));
const count = Object.values(groups).reduce((n, g) => n + Object.keys(g).length, 0);
console.log(`Tag database: ${count} writable tags in ${Object.keys(groups).length} groups, ${Object.keys(small).length} with fixed choices`);
