// One tiny binary envelope is used in both directions:
//   uint32 BE length of JSON | JSON (UTF-8) | raw file bytes
// It avoids multipart parsing, and so filenames, entirely.

export function encodeFrame(json, bytes = Buffer.alloc(0)) {
  const head = Buffer.from(JSON.stringify(json), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  return Buffer.concat([len, head, bytes]);
}

export function decodeFrame(buffer, maxJsonBytes = Infinity) {
  if (buffer.length < 4) throw new Error('frame too short');
  const n = buffer.readUInt32BE(0);
  if (n > maxJsonBytes || 4 + n > buffer.length) throw new Error('bad frame length');
  return { json: JSON.parse(buffer.toString('utf8', 4, 4 + n)), bytes: buffer.subarray(4 + n) };
}
