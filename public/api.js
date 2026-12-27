// Talks to the server using the envelope described in shared/frame.js.
// The filename is deliberately never sent.
// static/api.js has the same exports and does the work inside the browser instead.
export const words = {
  done: 'Done. Server copy deleted.',
  exported: 'Copy ready. Server files deleted.',
  cleared: 'Cleared. Nothing left here or on the server.',
  refused: 'It was not uploaded.',
};
export const loadConfig = () => fetch('./api/config').then((r) => r.json());
export const warmUp = () => {};
export const release = () => {};

export class ApiError extends Error {
  constructor(body) { super(body.message); Object.assign(this, body); }
}

export async function send(path, instructions, file, signal) {
  const head = new TextEncoder().encode(JSON.stringify(instructions));
  const len = new DataView(new ArrayBuffer(4));
  len.setUint32(0, head.length);

  let res; let buf;
  try {
    res = await fetch(`./api/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.photo-intel' },
      body: new Blob([len.buffer, head, file]),
      signal,
      credentials: 'omit',
      cache: 'no-store',
    });
    buf = await res.arrayBuffer();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError({ code: 'network', message: 'The connection to the server was lost. Check it and try again.' });
  }

  let json; let bytes;
  try {
    if (res.headers.get('content-type')?.startsWith('application/json')) json = JSON.parse(new TextDecoder().decode(buf));
    else {
      const n = new DataView(buf).getUint32(0);
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
      bytes = new Uint8Array(buf, 4 + n);
    }
  } catch {
    throw new ApiError({ code: 'server', message: 'The server sent an answer this page could not read. Try again.' });
  }
  if (!res.ok || json.error) throw new ApiError(json.error ?? { code: 'server', message: 'The server could not process this photo.' });
  return { json, bytes };
}
