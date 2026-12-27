# PHOTO INTEL

Read, edit and strip photo metadata with the official [ExifTool](https://exiftool.org/), pinned and sandboxed.

## Run it

With Docker:

```bash
docker compose up --build
```

Or directly on Linux (Node 22+, Perl, curl and bubblewrap):

```bash
npm ci && npm run setup && npm start
```

Then open http://127.0.0.1:8080. On macOS and Windows use Docker, because the direct sandbox needs Linux namespaces. For public use, put it behind a reverse proxy that provides HTTPS.

`npm test` runs the integration tests against real processes. `npm run test:e2e` drives the app in Chromium and needs Playwright.

## How a photo is handled

```
browser ──photo + instructions──▶ web ──unix socket──▶ worker ──▶ sandboxed ExifTool
  keeps the only lasting copy      never writes          one private directory per job,
                                   it to disk            deleted before the reply
```

- **Nothing is stored between requests.** There are no accounts, sessions, upload IDs or file URLs. The browser sends the photo again when you export, so one person's file cannot be addressed by another.
- **Filenames never leave the browser.**
- **Clear results** cancels running work and drops the photo, results and export from the page. A cancelled job is killed and its directory deleted. The worker also sweeps leftovers from a crash at start-up and every minute.
- **The map** is loaded by the browser from OpenStreetMap and receives only tile coordinates. OpenStreetMap can therefore see the area shown and the viewer's IP address. For heavy traffic use another provider (`MAP_TILE_URL`, `MAP_ATTRIBUTION`): the public tile server is for light use.

## ExifTool integration notes

Pinned: **13.68**, checked against CPAN's SHA-256 (`exiftool.lock.json`). When this was built, 13.71 was newer but marked as a development release. 13.68 is the current production release and fixes CVE-2026-151084. The worker refuses to start with any other version.

| Decision | Why |
|---|---|
| `-config ""` as the first argument | Otherwise ExifTool runs Perl from a `.ExifTool_config` file |
| Never `-struct`, `-tagsFromFile`, `-ee`, `-if`, `-p` or `-stay_open` | Each has executed code, or could, through CVEs or by design |
| Separate argv entries, no shell, file after `--` | Values and names cannot become options |
| Edits only to tags found in that same file, or on a short add list | ExifTool has "tags" that rename, link or read files (`FileName`, `SymLink`, `Geotag`) |
| `-api structformat=jsonq` | Keeps long serial numbers and values like `14.0` exact in JSON |
| `--System:all` | Those dates and permissions describe the server's temporary copy, not the photo |
| Extra deletions for TIFF | `-all=` alone leaves make, model, software, dates and GeoTIFF position in a TIFF |
| Every export is read again before it is offered | The report states what is in the file, not what was requested |

To upgrade, change `exiftool.lock.json` and run `npm run setup && npm test`.

## Limits

| Setting | Default |
|---|---|
| `MAX_UPLOAD_MB` | 30 |
| `READ_TIMEOUT_MS`, `WRITE_TIMEOUT_MS` | 10000, 20000 |
| `MAX_JOBS`, `MAX_QUEUE` | 3, 12 |
| `REQUESTS_PER_MINUTE` per address | 60 |
| Per ExifTool run | 20 s CPU, 1 GB memory, 4 MB output, 64 open files |

Accepted: JPEG, PNG, WebP, HEIC/HEIF, AVIF and TIFF, judged by content. Camera RAW is refused because stripping it can make it unreadable.

## Known limits

- Some maker-note fields can be edited but not removed one at a time. A clean copy removes the whole block.
- Cleaning removes metadata, not visible details or invisible watermarks in the picture itself.
- `PHOTO_INTEL_SANDBOX=container` relies on the container for isolation. Only use it with the settings in `compose.yaml`.
