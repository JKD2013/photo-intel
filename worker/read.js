// Turns ExifTool's JSON into rows for the UI. Nothing is invented here: every
// row is a tag ExifTool returned, with its own label and value.
import { LIMITS } from '../shared/config.js';
import { errors } from '../shared/errors.js';
import { runExifTool } from './sandbox.js';
import { ACCEPTED_TYPES } from './sniff.js';
import { capability, choicesFor, isStructural, sectionFor } from './tags.js';

// -l            adds each tag's description and unconverted value
// -G:0:1:2:4    unsimplified group names, so a key always splits into 5 parts
// jsonq         quotes numbers: long serial numbers and "14.0" stay exact
// --System:all  drops name/date/permissions of our temporary copy
// -struct is deliberately never used (CVE-2026-151084 needed it).
const READ_ARGS = ['-j', '-l', '-a', '-G:0:1:2:4', '-api', 'structformat=jsonq', '-api', 'ImageHashType=SHA256', '-ImageDataHash', '-All', '--System:all'];

const BINARY = /^\(Binary data \d+ bytes/;

function toText(v) {
  if (v === null || v === undefined) return '';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function clip(s) {
  return s.length > LIMITS.valueChars ? [s.slice(0, LIMITS.valueChars), true] : [s, false];
}

export function parseOutput(stdout) {
  let doc;
  try { doc = JSON.parse(stdout)[0]; } catch { throw errors.malformed(); }
  if (!doc) throw errors.malformed();

  const rows = [];
  const warnings = [];
  const info = {};
  const seen = new Map();

  for (const [key, entry] of Object.entries(doc)) {
    if (key === 'SourceFile') continue;
    const [g0, g1, g2, , ...rest] = key.split(':');
    const tag = rest.join(':');
    const raw = entry?.val;

    if (g0 === 'ExifTool') {
      if (tag === 'Warning') warnings.push(cleanMessage(toText(raw)));
      if (tag === 'Error') info.error = cleanMessage(toText(raw));
      continue;
    }
    if (tag === 'ImageDataHash') { info.imageDataHash = toText(raw); continue; }
    if (g0 === 'File' && ['FileType', 'MIMEType', 'FileTypeExtension'].includes(tag)) info[tag] = toText(raw);
    if (tag === 'ImageWidth') info.width ??= Number(toText(raw)) || undefined;
    if (tag === 'ImageHeight') info.height ??= Number(toText(raw)) || undefined;
    if (rows.length >= LIMITS.rows) { info.truncated = true; continue; }

    const isList = Array.isArray(raw);
    let truncated = false;
    let value;
    if (isList) value = raw.slice(0, 200).map((v) => { const [s, t] = clip(toText(v)); truncated ||= t; return s; });
    else [value, truncated] = clip(toText(raw));
    if (isList && raw.length > 200) truncated = true;

    const row = { g0, group: g1, g1, g2, tag, label: entry?.desc || tag, value };
    if (entry?.num !== undefined && !isList) row.num = clip(toText(entry.num))[0];
    if (!isList && BINARY.test(value)) row.binary = true;
    if (truncated) row.truncated = true;
    if (g0 === 'Composite') row.derived = true;
    row.section = sectionFor(row);

    // The same tag twice in one group: only the first can be addressed.
    const base = `${g1}:${tag}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    row.id = n === 1 ? base : `${base}#${n}`;

    const cap = n === 1 ? capability(row) : { editable: false, removable: false };
    row.editable = cap.editable && !truncated;
    row.removable = cap.removable;
    row.structural = isStructural(row);
    const choices = row.editable && choicesFor(row);
    if (choices) row.choices = choices;
    rows.push(row);
  }
  return { rows, warnings, info };
}

/** Removes our temporary paths from ExifTool's messages. */
export function cleanMessage(line) {
  return line.replace(/\s+-\s+\S*\/(in|out)\/photo\.\w+\s*$/, '').replace(/\S*\/(in|out)\/photo\.\w+/g, 'photo').trim();
}

export function messages(stderr) {
  return stderr.split('\n').filter((l) => /^(Warning|Error)/.test(l)).map(cleanMessage);
}

/** Signed decimal coordinates, or null. Uses only values ExifTool returned. */
export function coordinates(rows) {
  const find = (group, tag) => rows.find((r) => r.group === group && r.tag === tag);
  for (const group of ['Composite', 'XMP-exif']) {
    const lat = Number.parseFloat(find(group, 'GPSLatitude')?.num ?? find(group, 'GPSLatitude')?.value);
    const lon = Number.parseFloat(find(group, 'GPSLongitude')?.num ?? find(group, 'GPSLongitude')?.value);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon, source: group };
    }
  }
  return null;
}

export async function readPhoto(jobDir, relPath, signal) {
  const { stdout } = await runExifTool(jobDir, (dir) => [...READ_ARGS, '--', `${dir}/${relPath}`], { timeoutMs: LIMITS.readTimeoutMs, signal });
  const parsed = parseOutput(stdout);
  const { info } = parsed;
  if (info.error || !info.FileType) throw errors.malformed();
  if (!ACCEPTED_TYPES.has(info.FileType)) throw errors.unsupported();
  // A header with no picture behind it: ExifTool says "format error" and gives no size.
  if (!info.width || !info.height) throw errors.malformed();
  return parsed;
}
