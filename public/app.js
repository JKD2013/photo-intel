import { $, h, size, count } from './dom.js';
import { loadConfig, release, send, warmUp, words } from './api.js';
import { drawMap } from './map.js';

const SECTIONS = {
  device: ['Device and lens', 'No camera or lens details in this file.'],
  capture: ['Capture settings', 'No exposure or camera settings in this file.'],
  timestamps: ['Timestamps', 'No dates or times in this file.'],
  location: ['Location', ''],
  other: ['Everything else ExifTool returned', 'Nothing else in this file.'],
};
const COORD_IDS = new Set(['GPS', 'XMP-exif'].flatMap((g) => ['GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef'].map((t) => `${g}:${t}`)));

let config = { addable: [], limits: { uploadBytes: 30 * 1024 * 1024 }, map: null, tool: { name: 'ExifTool', version: '' } };

// The only copy of the photo this app keeps is this object, in this tab.
const blank = () => ({ file: null, data: null, previewUrl: null, downloadUrl: null, map: null, editing: false, edits: new Map(), added: [], coords: null, dropLocation: false, errors: new Map() });
let state = blank();
let inflight = null;

const say = (text) => { $('#status').textContent = text; };
const show = (view) => {
  for (const id of ['start', 'working', 'results']) $(`#${id}`).hidden = id !== view;
  $('#bar').hidden = view !== 'results';
};

// ---- choosing a photo ------------------------------------------------------------------
function problem(title, message) {
  const box = $('#problem');
  box.replaceChildren(h('b', {}, title), message);
  box.hidden = false;
  say(title);
}

const TITLES = { too_large: 'That photo is too large', unsupported: 'Unsupported file', malformed: 'This photo could not be read', empty: 'Empty file', timeout: 'Stopped: took too long', output_limit: 'Too much metadata', busy: 'Server is busy', rate_limited: 'Slow down for a minute', network: 'Connection lost', worker_down: 'Reader unavailable' };

async function open(file) {
  reset();
  if (file.size === 0) return problem(TITLES.empty, 'That file has nothing in it. Choose another photo.');
  if (file.size > config.limits.uploadBytes) return problem(TITLES.too_large, `It is ${size(file.size)}. The limit is ${size(config.limits.uploadBytes)}. ${words.refused}`);

  state.file = file;
  $('#working-name').textContent = file.name;
  show('working');
  $('#working-title').focus();
  say('Reading');
  const mine = new AbortController();
  inflight = mine;
  try {
    const { json } = await send('read', {}, file, mine.signal, (text) => { if (inflight === mine) $('#working-name').textContent = text ?? file.name; });
    if (inflight !== mine) return;
    state.data = json;
    render();
    show('results');
    $('#file-name').focus();
    say(json.cleanup?.tempFilesDeleted ? words.done : 'Done');
  } catch (err) {
    if (mine.signal.aborted) return;
    reset();
    problem(TITLES[err.code] ?? 'Something went wrong', err.message);
    $('#start-title').focus();
  } finally {
    if (inflight === mine) inflight = null;
  }
}

/** Drops the photo, its results and any export from this page, and stops running work. */
function reset() {
  inflight?.abort();
  inflight = null;
  release();
  state.map?.remove();
  for (const url of [state.previewUrl, state.downloadUrl]) if (url) URL.revokeObjectURL(url);
  state = blank();
  $('#file').value = '';
  for (const el of [$('#preview'), $('#file-name'), $('#file-facts'), $('#warnings'), $('#report'), $('#working-name'), ...document.querySelectorAll('.group')]) el.replaceChildren();
  $('#report').hidden = true;
  $('#problem').hidden = true;
  $('#results').classList.remove('editing');
  if ($('#clean-dialog').open) $('#clean-dialog').close('cancel');
  show('start');
}

function clearResults() {
  reset();
  say(words.cleared);
  scrollTo(0, 0);
  $('#start-title').focus();
}

// ---- results -----------------------------------------------------------------------------
function render() {
  const { file, data, editing } = state;
  const f = data.file;
  if (!state.previewUrl) {
    state.previewUrl = URL.createObjectURL(file);
    $('#preview').replaceChildren(h('img', {
      src: state.previewUrl, alt: 'The photo you chose',
      onerror: () => $('#preview').replaceChildren(h('p', {}, `This browser can't display ${f.type} photos. The metadata is not affected.`)),
    }));
  }
  $('#file-name').textContent = file.name;
  $('#file-facts').textContent = `${f.type}, ${f.width} x ${f.height} pixels, ${size(file.size)}`;
  const notes = [...data.warnings.map((w) => `ExifTool: ${w}`), ...(data.truncated ? ['This photo has more fields than are listed here.'] : [])];
  $('#warnings').replaceChildren(...notes.map((n) => h('li', {}, n)));
  $('#warnings').hidden = notes.length === 0;

  $('#results').classList.toggle('editing', editing);
  $('#edit-help').hidden = !editing;
  state.map?.remove();
  state.map = null;
  for (const name of Object.keys(SECTIONS)) renderSection(name);
  updateBar();
}

function renderSection(name) {
  const el = $(`.group[data-section="${name}"]`);
  const wasOpen = $('details', el)?.open;
  const [title, none] = SECTIONS[name];
  const rows = [...state.data.sections[name], ...(state.editing ? state.added.filter((a) => a.section === name) : [])];
  const list = rows.length ? h('dl', {}, rows.map((r) => (state.editing ? editRow(r) : viewRow(r)))) : null;
  const total = h('span', {}, count(state.data.sections[name].length, 'field'));
  const body = [];
  if (name === 'location') body.push(...location());
  if (list) body.push(list);
  else if (none) body.push(h('p', { class: 'none' }, none));
  if (state.editing) body.push(addMenu(name));

  if (name === 'other') el.replaceChildren(h('details', { open: wasOpen }, h('summary', {}, h('span', {}, title), count(rows.length, 'field')), body));
  else el.replaceChildren(h('h3', {}, title, ' ', total), ...body.filter(Boolean));
  if (name === 'location') mountMap();
}

const text = (v) => (Array.isArray(v) ? v.join('\n') : v);
const label = (r) => h('dt', {}, h('span', {}, r.label), h('i', { 'aria-hidden': 'true' }));

function viewRow(r) {
  const value = text(r.value);
  return h('div', { class: `row${r.derived ? ' derived' : ''}`, 'data-id': r.id }, label(r),
    h('dd', { class: 'val' }, value === '' ? '(empty)' : value, r.truncated ? ' … (shortened)' : ''),
    h('dd', { class: 'src', title: r.derived ? 'Calculated by ExifTool from other fields' : `Stored in ${r.group}` }, r.derived ? 'calculated' : r.group));
}

function location() {
  const { gps } = state.data;
  if (state.editing) return [coordEditor()];
  if (!gps) {
    return [h('div', { class: 'place' },
      h('p', { class: 'big' }, 'No GPS coordinates'),
      h('p', {}, "This is not an error. Many cameras never record a position, phones let you turn it off, and most social and messaging apps remove it. It says nothing about where the photo was taken."),
      h('p', {}, 'You can add coordinates, or change any other field, with Edit fields.'))];
  }
  const where = `${gps.lat.toFixed(6)}, ${gps.lon.toFixed(6)}`;
  return [h('div', { class: 'place' },
    h('p', { class: 'big', id: 'coordinates' }, where),
    gps.lat === 0 && gps.lon === 0 ? h('p', {}, '0, 0 is often written by devices that had no position yet.') : null,
    h('div', { class: 'map', id: 'map', role: 'region', 'aria-label': `Map centred on ${where}` }),
    h('p', { class: 'quiet', id: 'map-note' }, 'Your browser loads this map from OpenStreetMap, which can see the area shown and your IP address. The photo is never sent there. These coordinates can be edited like any other field.'))];
}

function mountMap() {
  const el = $('#map');
  if (!el || !config.map) return;
  const mine = state;
  drawMap(el, state.data.gps, config.map, () => { $('#map-note').textContent = 'The map images did not load. The coordinates above are complete without them.'; })
    .then((m) => { if (state === mine && el.isConnected) state.map = m; else m?.remove(); })
    .catch(() => { $('#map-note').textContent = 'The map could not be drawn. The coordinates above are complete without it.'; });
}

// ---- editing -------------------------------------------------------------------------------
const isPlace = (r) => r.group === 'GPS' || state.data.sections.location.some((x) => x.id === r.id);

function editRow(r) {
  const value = text(r.value);
  const edit = state.edits.get(r.id);
  const error = state.errors.get(r.id);
  const el = h('div', { class: 'row', 'data-id': r.id }, label(r));
  const coord = COORD_IDS.has(r.id);
  const dropped = state.dropLocation && isPlace(r) && (r.removable || r.group === 'GPS');

  if (dropped || edit?.op === 'remove') {
    el.classList.add('gone');
    el.append(h('dd', { class: 'val' }, value), h('dd', { class: 'tool' }, dropped ? null
      : h('button', { type: 'button', class: 'link undo', 'aria-label': `Keep ${r.label}`, onclick: () => { state.edits.delete(r.id); redraw(el, r); } }, 'Undo')));
  } else if (!r.editable || coord) {
    el.append(h('dd', { class: 'val' }, value), h('dd', { class: 'tool' }, r.removable && !coord ? removeButton(r, el)
      : h('span', { class: 'fixed' }, coord ? 'see above' : r.derived ? 'calculated' : 'fixed')));
  } else {
    const list = Array.isArray(r.value);
    const props = {
      value: edit ? text(edit.value) : value, 'aria-label': `${r.label} (${r.group})`, maxLength: config.limits.valueChars, spellcheck: 'false', autocomplete: 'off', placeholder: r.hint ?? '',
      oninput: (e) => {
        const now = e.target.value;
        if (now === value && !r.isNew) state.edits.delete(r.id);
        else state.edits.set(r.id, { op: 'set', group: r.group, tag: r.tag, value: list ? now.split('\n').filter(Boolean) : now });
        state.errors.delete(r.id);
        el.classList.toggle('changed', state.edits.has(r.id));
        el.classList.remove('bad');
        $('.why', el)?.remove();
        updateBar();
      },
    };
    const long = list || value.includes('\n') || value.length > 80;
    const field = long ? h('textarea', { ...props, rows: Math.min(6, Math.max(2, value.split('\n').length)) }) : h('input', { type: 'text', ...props });
    const cell = h('dd', { class: 'val' }, field);
    if (r.choices && !long) {
      const id = `choices-${r.id.replace(/\W/g, '-')}`;
      field.setAttribute('list', id);
      cell.append(h('datalist', { id }, r.choices.map((c) => h('option', { value: c }))));
    }
    el.classList.toggle('changed', Boolean(edit));
    el.append(cell, h('dd', { class: 'tool' }, r.isNew
      ? h('button', { type: 'button', class: 'link', 'aria-label': `Don't add ${r.label}`, onclick: () => { state.added = state.added.filter((a) => a !== r); state.edits.delete(r.id); state.errors.delete(r.id); renderSection(r.section); updateBar(); } }, 'Cancel')
      : r.removable ? removeButton(r, el) : h('span', { class: 'fixed' }, 'edit only')));
  }
  if (error) { el.classList.add('bad'); el.append(h('dd', { class: 'why' }, error)); }
  return el;
}

const removeButton = (r, el) => h('button', { type: 'button', class: 'link', 'aria-label': `Remove ${r.label}`, onclick: () => { state.edits.set(r.id, { op: 'remove', group: r.group, tag: r.tag }); state.errors.delete(r.id); redraw(el, r); } }, 'Remove');

function redraw(el, r) {
  const next = editRow(r);
  el.replaceWith(next);
  $('button', next)?.focus();
  updateBar();
}

function coordEditor() {
  const { gps } = state.data;
  const hasPlace = state.data.sections.location.length > 0;
  if (state.dropLocation) {
    return h('div', { class: 'coords' },
      h('p', {}, 'All removable location data will be left out of the edited copy: coordinates, GPS time, and any city or country names.'),
      h('button', { type: 'button', class: 'btn', id: 'keep-location', onclick: () => { state.dropLocation = false; renderSection('location'); renderSection('timestamps'); updateBar(); $('#drop-location')?.focus(); } }, 'Keep location data'));
  }
  const start = { lat: gps ? String(+gps.lat.toFixed(6)) : '', lon: gps ? String(+gps.lon.toFixed(6)) : '' };
  const now = state.coords ?? start;
  const box = h('div', { class: `coords${state.coords ? ' changed' : ''}` });
  const oninput = () => {
    const v = { lat: $('#lat').value.trim(), lon: $('#lon').value.trim() };
    state.coords = v.lat === start.lat && v.lon === start.lon ? null : v;
    state.errors.delete('gps');
    box.classList.toggle('changed', Boolean(state.coords));
    box.classList.remove('bad');
    $('.why', box)?.remove();
    updateBar();
  };
  const input = (id, title, value, placeholder) => h('label', {}, title, h('input', { id, type: 'text', inputMode: 'text', autocomplete: 'off', value, placeholder, oninput }));
  const error = state.errors.get('gps');
  if (error) box.classList.add('bad');
  box.append(input('lat', 'Latitude', now.lat, '-90 to 90'), input('lon', 'Longitude', now.lon, '-180 to 180'),
    ...(error ? [h('p', { class: 'why' }, error)] : []),
    h('p', { class: 'quiet' }, 'Decimal degrees. South and west are negative.'));
  if (hasPlace) box.append(h('button', { type: 'button', class: 'btn danger', id: 'drop-location', onclick: dropLocation }, 'Remove all location data'));
  return box;
}

function dropLocation() {
  state.dropLocation = true;
  state.coords = null;
  state.errors.delete('gps');
  for (const r of Object.values(state.data.sections).flat()) if (isPlace(r)) state.edits.delete(r.id);
  renderSection('location');
  renderSection('timestamps');
  updateBar();
  $('#keep-location').focus();
}

function addMenu(name) {
  const have = new Set([...Object.values(state.data.sections).flat(), ...state.added].map((r) => r.id));
  const options = config.addable.filter((a) => a.section === name && !have.has(`${a.group}:${a.tag}`));
  if (!options.length) return null;
  return h('div', { class: 'add' }, 'Add:', options.map((a) => h('button', {
    type: 'button',
    onclick: () => {
      const r = { ...a, id: `${a.group}:${a.tag}`, value: '', editable: true, isNew: true };
      state.added.push(r);
      state.edits.set(r.id, { op: 'set', group: r.group, tag: r.tag, value: '' });
      renderSection(name);
      updateBar();
      $(`.group[data-section="${name}"] .row[data-id="${r.id}"] input`).focus();
    },
  }, a.label)));
}

const changeCount = () => state.edits.size + (state.coords ? 1 : 0) + (state.dropLocation ? 1 : 0);

function updateBar() {
  const { editing } = state;
  const n = changeCount();
  $('#edit').hidden = editing;
  $('#clean').hidden = editing;
  $('#export').hidden = !editing;
  $('#discard').hidden = !editing;
  $('#export').disabled = n === 0;
  $('#discard').textContent = n ? 'Discard' : 'Cancel';
  $('#bar-note').textContent = editing && n ? count(n, 'change') : '';
}

function setEditing(on) {
  Object.assign(state, { editing: on, edits: new Map(), added: [], coords: null, dropLocation: false, errors: new Map() });
  if (on) closeReport();
  render();
}

/** Problems worth catching before uploading. The server checks everything again. */
function localErrors() {
  const found = new Map();
  for (const [id, e] of state.edits) if (e.op === 'set' && (e.value.length === 0)) found.set(id, 'Enter a value, or remove the field.');
  if (state.coords) {
    const [lat, lon] = [state.coords.lat, state.coords.lon].map((v) => (/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(v) ? Number(v) : NaN));
    if (!(Math.abs(lat) <= 90)) found.set('gps', 'Latitude must be a number from -90 to 90.');
    else if (!(Math.abs(lon) <= 180)) found.set('gps', 'Longitude must be a number from -180 to 180.');
  }
  return found;
}

function showFieldErrors(errors) {
  state.errors = errors;
  for (const name of Object.keys(SECTIONS)) renderSection(name);
  if ($('.group[data-section="other"] .bad')) $('.group[data-section="other"] details').open = true;
  const first = $('.bad input, .bad textarea');
  first?.focus();
  first?.scrollIntoView({ block: 'center' });
  say(`${count(errors.size, 'field needs', 'fields need')} attention`);
}

// ---- exporting -------------------------------------------------------------------------------
async function exportCopy(instructions, button) {
  const mine = new AbortController();
  inflight?.abort();
  inflight = mine;
  const { file } = state;
  const caption = button.textContent;
  button.disabled = true;
  button.textContent = 'Working…';
  say('Writing the copy and checking it');
  try {
    const { json, bytes } = await send('export', instructions, file, mine.signal);
    if (inflight !== mine) return;
    if (instructions.mode === 'edit') setEditing(false);
    report(json, bytes, file.name);
    say(words.exported);
  } catch (err) {
    if (mine.signal.aborted) return;
    if (err.fields?.length) {
      const errors = new Map(err.fields.map((f) => [f.id, f.reason]));
      showFieldErrors(errors);
    } else {
      failed(err);
      say('No copy was made');
    }
  } finally {
    button.textContent = caption;
    button.disabled = false;
    if (inflight === mine) inflight = null;
    if (state.data) updateBar();
  }
}

function startEditExport() {
  const errors = localErrors();
  if (errors.size) return showFieldErrors(errors);
  const edits = [...state.edits.values()];
  if (state.coords) edits.push({ op: 'setGps', lat: Number(state.coords.lat), lon: Number(state.coords.lon) });
  if (state.dropLocation) edits.push({ op: 'removeLocation' });
  return exportCopy({ mode: 'edit', edits }, $('#export'));
}

function closeReport() {
  if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
  state.downloadUrl = null;
  $('#report').replaceChildren();
  $('#report').hidden = true;
}

function openReport(isFailure, ...children) {
  const el = $('#report');
  el.classList.toggle('failed', isFailure);
  el.replaceChildren(...children.flat().filter(Boolean));
  el.hidden = false;
  $('h3', el).tabIndex = -1;
  $('h3', el).focus({ preventScroll: true });
  el.scrollIntoView({ block: 'start' });
}

function failed(err) {
  closeReport();
  openReport(true, h('h3', {}, 'No copy was made'), h('p', {}, err.message),
    err.details?.length ? h('ul', {}, err.details.map((d) => h('li', {}, d))) : null);
}

function report(json, bytes, originalName) {
  closeReport();
  const clean = json.mode === 'clean';
  state.downloadUrl = URL.createObjectURL(new Blob([bytes], { type: json.file.mime }));
  // The clean copy gets a neutral name: camera filenames often contain the date.
  const dot = originalName.lastIndexOf('.');
  const name = clean ? `photo-clean.${json.file.extension}` : `${dot > 0 ? originalName.slice(0, dot) : originalName}-edited.${json.file.extension}`;

  const checks = [];
  if (clean) {
    checks.push(json.remaining.length
      ? `${count(json.remaining.length, 'field')} could not be removed. They are listed below.`
      : 'Read back after cleaning: no camera, date, location or author fields found.');
    if (json.structuralCount) checks.push('What remains describes the picture itself, such as its size and compression.');
    checks.push(`Named ${name}, because camera filenames often contain the date.`);
  } else {
    checks.push('Read back after writing: every change you asked for is in the copy.');
    if (json.remainingLocation && !json.gps) checks.push(`${count(json.remainingLocation, 'location field')} still in the copy. Use Clean copy to remove everything.`);
    checks.push('The new values look just like ones a camera writes. That is why metadata is not reliable evidence.');
  }
  if (json.imageDataIdentical === true) checks.push('The picture data is identical to the original.');
  if (json.imageDataIdentical === false) checks.push('Note: the picture data differs from the original.');
  if (json.original.unchanged) checks.push('Your original file was not touched.');

  openReport(false,
    h('h3', {}, clean ? 'Clean copy ready' : 'Edited copy ready'),
    h('ul', {}, checks.map((c) => h('li', {}, c))),
    h('div', { class: 'actions' },
      h('a', { class: 'btn primary', href: state.downloadUrl, download: name, id: 'download' }, `Download ${clean ? 'clean' : 'edited'} copy, ${size(json.file.bytes)}`),
      h('button', { type: 'button', class: 'btn', onclick: () => { closeReport(); say('Copy discarded'); $('#file-name').focus(); } }, 'Discard copy')),
    clean && json.remaining.length ? h('ul', { class: 'out' }, json.remaining.map((r) => h('li', {}, `${r.label} (${r.group}): ${r.value}`))) : null,
    json.notes.length ? h('ul', { class: 'warnings' }, json.notes.map((n) => h('li', {}, `ExifTool: ${n}`))) : null,
    h('details', { open: !clean }, h('summary', {}, `${count(json.changes.length, 'field')} different from the original`),
      h('div', { class: 'diff', tabIndex: 0, role: 'region', 'aria-label': 'Differences' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Field'), h('th', { scope: 'col' }, 'Original'), h('th', { scope: 'col' }, 'Copy'))),
        h('tbody', {}, json.changes.map((c) => h('tr', {}, h('td', {}, c.label), h('td', {}, c.before ?? 'not present'), h('td', { class: c.change === 'removed' ? 'out' : '' }, c.after ?? 'removed'))))))),
    h('p', { class: 'quiet' }, 'SHA-256 of the copy: ', h('code', {}, json.copy.sha256)));
}

// ---- wiring --------------------------------------------------------------------------------------
$('#file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) open(f); });
$('#cancel').addEventListener('click', clearResults);
$('#clear').addEventListener('click', clearResults);
$('#edit').addEventListener('click', () => { setEditing(true); $('#edit-help').scrollIntoView({ block: 'start' }); say('Editing a copy'); });
$('#discard').addEventListener('click', () => { inflight?.abort(); setEditing(false); say('Changes discarded'); $('#edit').focus(); });
$('#export').addEventListener('click', startEditExport);
$('#clean').addEventListener('click', () => {
  const { orientation, colorProfile } = state.data.clean;
  $('#opt-orientation').hidden = !orientation;
  $('#opt-color').hidden = !colorProfile;
  $('#clean-options').hidden = !orientation && !colorProfile;
  $('#keep-orientation').checked = false;
  $('#keep-color').checked = false;
  $('#clean-dialog').returnValue = '';
  $('#clean-dialog').showModal();
});
$('#clean-dialog').addEventListener('close', () => {
  if ($('#clean-dialog').returnValue !== 'go' || !state.file) return;
  exportCopy({ mode: 'clean', keepOrientation: $('#keep-orientation').checked, keepColorProfile: $('#keep-color').checked }, $('#clean'));
});

$('#file').addEventListener('click', warmUp);
let depth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); depth += 1; warmUp(); document.body.classList.add('dragging'); });
addEventListener('dragleave', () => { depth -= 1; if (depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  depth = 0;
  document.body.classList.remove('dragging');
  const { files } = e.dataTransfer;
  if (state.file) return say('Clear results first, then drop another photo');
  if (files.length === 0) return problem('Links are not fetched', 'Save the photo to your device first, then drop the file here.');
  if (files.length > 1) return problem('One photo at a time', 'Drop a single photo.');
  open(files[0]);
});

// Leaving the page also drops everything, including the browser's back/forward copy.
addEventListener('pagehide', () => { if (state.file) reset(); });

loadConfig().then((c) => {
  config = c;
  $('#max-size').textContent = `${Math.round(c.limits.uploadBytes / 1024 / 1024)} MB`;
  $('.tool-name').textContent = `ExifTool ${c.tool.version}`;
}).catch(() => {});
