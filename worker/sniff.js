// First gate: decide by content, never by filename or declared MIME type.
// ExifTool's own FileType is checked afterwards against ACCEPTED_TYPES.

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis']);

export function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp' && HEIF_BRANDS.has(ascii(8, 12))) return ascii(8, 11) === 'avi' ? 'avif' : 'heic';
  if (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*') return 'tif';
  return null;
}

// Camera RAW files share TIFF's signature; ExifTool reports them as NEF, DNG,
// CR2 and so on, and they are refused because stripping can make them unreadable.
export const ACCEPTED_TYPES = new Map([
  ['JPEG', 'image/jpeg'], ['PNG', 'image/png'], ['APNG', 'image/apng'],
  ['WEBP', 'image/webp'], ['Extended WEBP', 'image/webp'],
  ['HEIC', 'image/heic'], ['HEICS', 'image/heic-sequence'], ['HEIF', 'image/heif'], ['HEIFS', 'image/heif-sequence'],
  ['AVIF', 'image/avif'], ['TIFF', 'image/tiff'],
]);
