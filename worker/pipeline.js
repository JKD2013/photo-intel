// What happens to a photo, start to finish. Both versions of the app run this
// same file: on the server (worker/index.js) and in the browser (static/).
// `job` is { dir, read(relativePath) }: a private place holding one photo.
import { LIMITS } from '../shared/config.js';
import { UserError, errors } from '../shared/errors.js';
import { diffRows, orientationOf, planEdits, stripArgs, verifyEdits } from './edit.js';
import { coordinates, messages, readPhoto } from './read.js';
import { runExifTool } from './sandbox.js';

async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
}

function publicView({ rows, warnings, info }) {
  const sections = { device: [], capture: [], timestamps: [], location: [], other: [] };
  for (const { g0, g1, g2, section, structural, ...row } of rows) sections[section].push(row);
  return {
    file: { type: info.FileType, extension: info.FileTypeExtension, mime: info.MIMEType, width: info.width, height: info.height },
    gps: coordinates(rows),
    sections,
    warnings,
    truncated: Boolean(info.truncated),
    clean: { orientation: orientationOf(rows) !== 1, colorProfile: rows.some((r) => r.g0 === 'ICC_Profile') },
  };
}

export async function readJob(job, ext, signal) {
  return { json: publicView(await readPhoto(job.dir, `in/photo.${ext}`, signal)) };
}

export async function exportJob(job, photo, ext, req, signal) {
  if (req?.mode !== 'edit' && req?.mode !== 'clean') throw errors.badRequest();
  const { dir } = job;
  const source = `in/photo.${ext}`;
  const target = `out/photo.${ext}`;
  const before = await readPhoto(dir, source, signal);

  let args; let checks = [];
  if (req.mode === 'edit') ({ args, checks } = planEdits(req.edits, before.rows));
  else {
    const orientation = orientationOf(before.rows);
    args = stripArgs({ keepOrientation: req.keepOrientation === true && orientation !== 1 ? orientation : 0, keepColorProfile: req.keepColorProfile === true }, before.rows);
  }

  // -o writes a new file. The source is mounted read-only.
  const run = await runExifTool(dir, (d) => [...args, '-o', `${d}/${target}`, '--', `${d}/${source}`], { timeoutMs: LIMITS.writeTimeoutMs, signal });
  const notes = messages(run.stderr);
  const bytes = await job.read(target);
  if (!bytes || run.code !== 0) {
    throw new UserError(422, 'write_failed', 'ExifTool would not write this file, so no copy was made.', { details: notes.slice(0, 5) });
  }

  const after = await readPhoto(dir, target, signal);
  const coords = coordinates(after.rows);
  const failed = verifyEdits(checks, after.rows, coords, notes);
  if (failed.length) {
    throw new UserError(422, 'fields_rejected', 'Some changes were not accepted, so no copy was made. Fix these fields and export again.', { fields: failed });
  }

  const original = await job.read(source);
  const photoHash = await sha256(photo);
  const leftover = after.rows.filter((r) => !r.structural && !(req.keepColorProfile && r.g0 === 'ICC_Profile') && !(req.keepOrientation && r.tag === 'Orientation'));
  return {
    bytes,
    json: {
      mode: req.mode,
      file: { extension: ext, mime: after.info.MIMEType, bytes: bytes.length },
      changes: diffRows(before.rows, after.rows),
      gps: coords,
      // Location still present after an edit, e.g. inside maker notes.
      remainingLocation: after.rows.filter((r) => r.section === 'location' && !r.derived).length,
      remaining: req.mode === 'clean' ? leftover.map((r) => ({ label: r.label, group: r.group, value: String(r.value).slice(0, 200) })) : undefined,
      structuralCount: after.rows.filter((r) => r.structural).length,
      notes: notes.map((n) => n.replace(/^Warning:\s*(\[minor\]\s*)?/, '')).slice(0, 10),
      original: { sha256: photoHash, unchanged: (await sha256(original)) === photoHash },
      copy: { sha256: await sha256(bytes) },
      imageDataIdentical: before.info.imageDataHash && after.info.imageDataHash
        ? before.info.imageDataHash === after.info.imageDataHash : null,
    },
  };
}
