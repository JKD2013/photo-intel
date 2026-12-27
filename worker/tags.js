// Knowledge about tags: which section a tag belongs in, which can be edited,
// and which are part of the image itself rather than information about it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EXIFTOOL, ROOT } from '../shared/config.js';

const db = JSON.parse(readFileSync(path.join(ROOT, 'vendor', 'tagdb.json'), 'utf8'));
if (db.version !== EXIFTOOL.version) throw new Error('Tag database is out of date. Run: npm run setup');

const EDITABLE_FAMILIES = new Set(['EXIF', 'XMP', 'IPTC', 'MakerNotes', 'PNG', 'Photoshop', 'JFIF']);

// ExifTool lets these pseudo-tags be "written" to rename, link or read files.
const NEVER = /^(FileName|Directory|HardLink|SymLink|TestName|Geotag|Geotime|Geosync|Geolocate|File.*Date|FilePermissions|FileUserID|FileGroupID|MDItem.*|XAttr.*|All)$/i;

// Needed to decode the picture. Never edited, and expected to survive a strip.
const STRUCTURAL = new Set(`SubfileType OldSubfileType ImageWidth ImageHeight ImageLength BitsPerSample Compression
PhotometricInterpretation FillOrder StripOffsets SamplesPerPixel RowsPerStrip StripByteCounts XResolution YResolution
PlanarConfiguration ResolutionUnit Predictor ColorMap TileWidth TileLength TileOffsets TileByteCounts ExtraSamples
SampleFormat JPEGTables YCbCrCoefficients YCbCrSubSampling YCbCrPositioning ReferenceBlackWhite WhitePoint
PrimaryChromaticities TransferFunction T4Options T6Options InkSet NumberofInks MinSampleValue MaxSampleValue
SMinSampleValue SMaxSampleValue PageNumber HalftoneHints ExifVersion FlashpixVersion ComponentsConfiguration
ThumbnailOffset ThumbnailLength PreviewImageStart PreviewImageLength OtherImageStart OtherImageLength
ExifImageWidth ExifImageHeight InteropIndex InteropVersion JFIFVersion`.split(/\s+/));

const PNG_STRUCTURE = new Set(`ImageWidth ImageHeight BitDepth ColorType Compression Filter Interlace BackgroundColor Gamma
WhitePointX WhitePointY RedX RedY GreenX GreenY BlueX BlueY Palette Transparency SRGBRendering SignificantBits
PixelsPerUnitX PixelsPerUnitY PixelUnits AnimationFrames AnimationPlays ColorPrimaries TransferCharacteristics
MatrixCoefficients VideoFullRangeFlag PaletteHistogram`.split(/\s+/));

/** Describes the container or pixels, not the photographer, place, time or camera. */
export function isStructural({ g0, g1, tag, section }) {
  if (g0 === 'File') return tag !== 'Comment';
  if (g0 === 'Composite' || g0 === 'JFIF' || g1 === 'Adobe') return true;
  if (g0 === 'PNG') return PNG_STRUCTURE.has(tag);
  if (g0 === 'RIFF' || g0 === 'QuickTime') return section !== 'timestamps' && section !== 'location';
  return g0 === 'EXIF' && STRUCTURAL.has(tag);
}

const writableEXIF = Object.assign({}, ...Object.entries(db.groups).filter(([k]) => k.startsWith('EXIF:')).map(([, v]) => v));

export function capability(row) {
  const { g0, g1, tag } = row;
  if (NEVER.test(tag)) return { editable: false, removable: false };
  if (g0 === 'File' && tag === 'Comment') return { editable: true, removable: true };
  if (!EDITABLE_FAMILIES.has(g0) || isStructural(row)) return { editable: false, removable: false };
  const code = db.groups[`${g0}:${g1}`]?.[tag] ?? (g0 === 'EXIF' ? writableEXIF[tag] : undefined);
  if (!code) return { editable: false, removable: false };
  return { editable: !row.binary, removable: code !== 'wp' };
}

export const choicesFor = (row) => (row.g0 === 'EXIF' ? db.choices[row.tag] : undefined);

const DEVICE = /^(Make|Model|Software|HostComputer|FirmwareVersion|CanonFirmwareVersion|CanonModelID|.*SerialNumber.*|SerialInfo|UniqueCameraModel|LocalizedCameraModel|CameraID|CameraType|CameraModelID|OwnerName|CameraOwnerName|ImageUniqueID|Lens|LensID|LensInfo|LensMake|LensModel|LensType|LensSpec|LensFocalLength|LensFirmware.*|LensMount.*|LensFormat|LensProfileName|MinFocalLength|MaxFocalLength|MaxApertureValue|MaxApertureAt.*)$/;
const CAPTURE = /^(ExposureTime|FNumber|ISO|ISOSpeed|PhotographicSensitivity|RecommendedExposureIndex|SensitivityType|StandardOutputSensitivity|ExposureProgram|ExposureMode|ExposureCompensation|ExposureIndex|ShutterSpeedValue|ApertureValue|BrightnessValue|MeteringMode|LightSource|Flash|FlashEnergy|FlashExposureComp|FlashMode|FlashSetting|FocalLength|FocalLengthIn35mmFormat|FocusMode|FocusDistance|FocusDistanceRange|SubjectDistance|SubjectDistanceRange|SubjectArea|WhiteBalance|DigitalZoomRatio|SceneCaptureType|SceneType|GainControl|Contrast|Saturation|Sharpness|CustomRendered|SensingMethod|Orientation|ColorSpace|DriveMode|ShootingMode|EasyMode|SelfTimer|Quality|ImageQuality|ImageStabilization|VibrationReduction|SpectralSensitivity|Aperture|ShutterSpeed|FocalLength35efl|ScaleFactor35efl|CircleOfConfusion|HyperfocalDistance|DOF|FOV|LightValue|LivePhotoVideoIndex|HDRImageType|RunTimeSincePowerUp|AccelerationVector)$/;
const PLACE = /^(GPS(?!Time|Date)|City$|State$|Province|Province-State$|Country|Sub-location$|Location|Region$|Landmark|Latitude|Longitude)/;

export function sectionFor({ g0, g2, tag }) {
  if (g0 === 'ICC_Profile' || g0 === 'File') return 'other';
  if (g2 === 'Location' || PLACE.test(tag)) return 'location';
  if (g2 === 'Time') return 'timestamps';
  if (DEVICE.test(tag)) return 'device';
  if (CAPTURE.test(tag)) return 'capture';
  return 'other';
}

/** Fields that may be created when the photo doesn't have them yet. */
export const ADDABLE = [
  { group: 'IFD0', tag: 'Make', label: 'Make', section: 'device' },
  { group: 'IFD0', tag: 'Model', label: 'Camera Model Name', section: 'device' },
  { group: 'ExifIFD', tag: 'LensModel', label: 'Lens Model', section: 'device' },
  { group: 'IFD0', tag: 'Software', label: 'Software', section: 'device' },
  { group: 'ExifIFD', tag: 'ExposureTime', label: 'Exposure Time', section: 'capture', hint: '1/250' },
  { group: 'ExifIFD', tag: 'FNumber', label: 'F Number', section: 'capture', hint: '2.8' },
  { group: 'ExifIFD', tag: 'ISO', label: 'ISO', section: 'capture', hint: '100' },
  { group: 'ExifIFD', tag: 'FocalLength', label: 'Focal Length', section: 'capture', hint: '35 mm' },
  { group: 'ExifIFD', tag: 'DateTimeOriginal', label: 'Date/Time Original', section: 'timestamps', hint: 'YYYY:MM:DD HH:MM:SS' },
  { group: 'ExifIFD', tag: 'CreateDate', label: 'Create Date', section: 'timestamps', hint: 'YYYY:MM:DD HH:MM:SS' },
  { group: 'IFD0', tag: 'ModifyDate', label: 'Modify Date', section: 'timestamps', hint: 'YYYY:MM:DD HH:MM:SS' },
  { group: 'ExifIFD', tag: 'OffsetTimeOriginal', label: 'Offset Time Original', section: 'timestamps', hint: '+01:00' },
  { group: 'IFD0', tag: 'ImageDescription', label: 'Image Description', section: 'other' },
  { group: 'IFD0', tag: 'Artist', label: 'Artist', section: 'other' },
  { group: 'IFD0', tag: 'Copyright', label: 'Copyright', section: 'other' },
];
export const isAddable = (group, tag) => ADDABLE.some((a) => a.group === group && a.tag === tag);
