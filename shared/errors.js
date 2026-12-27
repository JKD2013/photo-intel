/** An error that is safe to show to the person using the app. */
export class UserError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.extra } };
  }
}

const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;
export const errors = {
  tooLarge: (max) => new UserError(413, 'too_large', `That file is over the ${mb(max)} limit. Nothing was processed.`),
  unsupported: () => new UserError(415, 'unsupported',
    "That isn't a supported photo. Use JPEG, PNG, WebP, HEIC, AVIF or TIFF. Renaming a file doesn't change its type: the contents are checked."),
  malformed: () => new UserError(422, 'malformed',
    'This file starts like a photo, but ExifTool could not read its structure. It may be damaged or only partly downloaded.'),
  empty: () => new UserError(400, 'empty', 'That file is empty.'),
  badRequest: (message = 'The request was not in the expected format.') => new UserError(400, 'bad_request', message),
  timeout: () => new UserError(422, 'timeout', 'This photo took too long to process, so it was stopped. Its temporary files were deleted.'),
  tooMuch: () => new UserError(422, 'output_limit', 'This photo holds more metadata than the app will process.'),
  busy: () => new UserError(503, 'busy', 'All workers are busy. Try again in a few seconds.'),
};
