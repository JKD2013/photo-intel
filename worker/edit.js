// Validates edit instructions and turns them into ExifTool arguments.
import { LIMITS } from '../shared/config.js';
import { errors } from '../shared/errors.js';
import { isAddable } from './tags.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const COORD_TAGS = new Set(['GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef']);
const isCoordRow = (group, tag) => (group === 'GPS' || group === 'XMP-exif') && COORD_TAGS.has(tag);

function checkValue(v) {
  if (typeof v !== 'string') throw errors.badRequest('A field value was not text.');
  if (v.length > LIMITS.editValueChars) throw errors.badRequest(`Field values can be up to ${LIMITS.editValueChars} characters.`);
  if (CONTROL.test(v)) throw errors.badRequest('Field values cannot contain control characters.');
  return v;
}

/**
 * @param edits  instructions from the browser
 * @param rows   what ExifTool just read from this same file. A field can only be
 *               changed if it is in there and writable, or on the short add list.
 */
export function planEdits(edits, rows) {
  if (!Array.isArray(edits) || edits.length === 0) throw errors.badRequest('There are no changes to export.');
  if (edits.length > LIMITS.edits) throw errors.badRequest(`Up to ${LIMITS.edits} changes can be made at once.`);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const args = [];
  const checks = [];
  const done = new Set();
  const once = (key) => { if (done.has(key)) throw errors.badRequest('The same field was changed twice.'); done.add(key); };
  // Later assignments win in ExifTool, so group removals go first.
  const ordered = [...edits].sort((a, b) => (b?.op === 'removeLocation') - (a?.op === 'removeLocation'));
  const droppingLocation = ordered[0]?.op === 'removeLocation';

  for (const e of ordered) {
    if (!e || typeof e !== 'object') throw errors.badRequest();

    if (e.op === 'removeLocation') {
      once('location');
      args.push('-GPS:All=');
      for (const r of rows) {
        const isPlace = r.section === 'location' || r.group === 'GPS' || (r.group === 'XMP-exif' && r.tag.startsWith('GPS'));
        if (!isPlace || r.derived) continue;
        // Permanent maker-note fields can't be deleted one by one. They are not a
        // failure: the report counts whatever location data is still there.
        if (r.group !== 'GPS' && !r.removable) continue;
        if (r.group !== 'GPS') args.push(`-${r.group}:${r.tag}=`);
        checks.push({ kind: 'removed', id: r.id, label: r.label });
      }
      continue;
    }

    if (e.op === 'setGps') {
      once('gps');
      const { lat, lon } = e;
      if (typeof lat !== 'number' || !(Math.abs(lat) <= 90)) throw errors.badRequest('Latitude must be between -90 and 90.');
      if (typeof lon !== 'number' || !(Math.abs(lon) <= 180)) throw errors.badRequest('Longitude must be between -180 and 180.');
      if (droppingLocation) throw errors.badRequest('Location cannot be removed and set in the same export.');
      const [la, lo] = [lat.toFixed(8), lon.toFixed(8)];
      // The Ref tags accept a signed number and store the hemisphere.
      args.push(`-GPS:GPSLatitude=${la}`, `-GPS:GPSLatitudeRef=${la}`, `-GPS:GPSLongitude=${lo}`, `-GPS:GPSLongitudeRef=${lo}`);
      if (byId.has('XMP-exif:GPSLatitude') || byId.has('XMP-exif:GPSLongitude')) {
        args.push(`-XMP-exif:GPSLatitude=${la}`, `-XMP-exif:GPSLongitude=${lo}`);
      }
      checks.push({ kind: 'gps', lat, lon, label: 'Coordinates' });
      continue;
    }

    if (e.op !== 'set' && e.op !== 'remove') throw errors.badRequest();
    const { group, tag } = e;
    if (typeof group !== 'string' || typeof tag !== 'string' || !NAME.test(group) || !NAME.test(tag)) throw errors.badRequest();
    const id = `${group}:${tag}`;
    once(id);
    if (isCoordRow(group, tag)) throw errors.badRequest('Latitude and longitude are changed together.');
    const row = byId.get(id);

    if (e.op === 'remove') {
      if (!row?.removable) throw errors.badRequest(`${row?.label ?? id} cannot be removed on its own.`);
      args.push(`-${id}=`);
      checks.push({ kind: 'removed', id, label: row.label });
      continue;
    }

    if (row ? !row.editable : !isAddable(group, tag)) throw errors.badRequest(`${row?.label ?? id} cannot be edited.`);
    const values = (Array.isArray(e.value) ? e.value : [e.value]).map(checkValue);
    if (values.length === 0 || values.length > LIMITS.editListItems) throw errors.badRequest();
    if (values.length > 1 && !Array.isArray(row?.value)) throw errors.badRequest(`${row?.label ?? id} takes a single value.`);
    if (values.some((v) => v === '')) throw errors.badRequest(`${row?.label ?? id} is empty. Remove the field instead.`);
    for (const v of values) args.push(`-${id}=${v}`);
    checks.push({ kind: 'set', id, tag, label: row?.label ?? tag, before: row?.value, wanted: values });
  }
  return { args, checks };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Re-reads the export and lists every instruction that did not take effect. */
export function verifyEdits(checks, after, coords, notes) {
  const byId = new Map(after.map((r) => [r.id, r]));
  const failed = [];
  for (const c of checks) {
    if (c.kind === 'removed' && byId.has(c.id)) failed.push({ id: c.id, label: c.label, reason: 'ExifTool could not remove this field from this file.' });
    if (c.kind === 'gps' && !(coords && Math.abs(coords.lat - c.lat) < 1e-4 && Math.abs(coords.lon - c.lon) < 1e-4)) {
      failed.push({ id: 'gps', label: c.label, reason: 'The coordinates could not be written to this file.' });
    }
    if (c.kind === 'set') {
      const now = byId.get(c.id)?.value;
      const note = notes.find((n) => n.includes(c.id) || new RegExp(`\\b${c.tag}\\b`).test(n));
      const wanted = c.wanted.length > 1 ? c.wanted : c.wanted[0];
      if (now === undefined || (note && same(now, c.before) && !same(now, wanted))) {
        failed.push({ id: c.id, label: c.label, reason: note?.replace(/^(Warning|Error):\s*(\[minor\]\s*)?/, '').replace(/ (in|for) \S+:\S+( \(\w+\))?$/, '') ?? 'ExifTool did not accept this value.' });
      }
    }
  }
  return failed;
}

/** Field-by-field difference between two reads, ignoring image layout. */
export function diffRows(before, after) {
  const show = (r) => (!r.derived && !r.structural) || r.section === 'location' || r.tag === 'Orientation';
  const a = new Map(before.filter(show).map((r) => [r.id, r]));
  const b = new Map(after.filter(show).map((r) => [r.id, r]));
  const out = [];
  const brief = (v) => { const s = Array.isArray(v) ? v.join('; ') : v; return s.length > 200 ? `${s.slice(0, 200)}…` : s; };
  for (const [id, r] of a) {
    const n = b.get(id);
    if (r.derived || n?.derived) continue;
    if (!n) out.push({ id, label: r.label, group: r.group, change: 'removed', before: brief(r.value) });
    else if (!same(r.value, n.value)) out.push({ id, label: r.label, group: r.group, change: 'changed', before: brief(r.value), after: brief(n.value) });
  }
  for (const [id, r] of b) if (!a.has(id) && !r.derived) out.push({ id, label: r.label, group: r.group, change: 'added', after: brief(r.value) });
  return out;
}

/** Everything ExifTool can delete, plus the TIFF tags `-all=` leaves behind. */
export function stripArgs({ keepOrientation, keepColorProfile }, rows) {
  const args = ['-m', '-All='];
  if (keepColorProfile) args.push('--ICC_Profile:All');
  if (rows.some((r) => r.g0 === 'File' && r.tag === 'FileType' && r.value === 'TIFF')) {
    args.push('-CommonIFD0=');
    for (const t of ['GeoTiffDirectory', 'GeoTiffDoubleParams', 'GeoTiffAsciiParams', 'ModelTransform', 'PixelScale', 'ModelTiePoint']) args.push(`-IFD0:${t}=`);
    // Main-image tags outside CommonIFD0, and those of further pages.
    for (const r of rows) {
      if (r.g0 !== 'EXIF' || !r.removable || !/^(IFD\d+|SubIFD\d*)$/.test(r.group)) continue;
      if (r.tag === 'Orientation' && keepOrientation) continue;
      args.push(`-${r.group}:${r.tag}=`);
    }
  }
  if (keepOrientation) args.push(`-IFD0:Orientation#=${keepOrientation}`);
  return args;
}

export function orientationOf(rows) {
  const n = Number(rows.find((r) => r.group === 'IFD0' && r.tag === 'Orientation')?.num);
  return Number.isInteger(n) && n >= 1 && n <= 8 ? n : 1;
}
