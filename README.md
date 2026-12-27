# PHOTO INTEL

Read, edit and strip photo metadata with the official [ExifTool](https://exiftool.org/), pinned and sandboxed.

There are two versions. They share the same pages and the same photo code, and the tests check that they produce identical results.

| | Browser-only | Server |
|---|---|---|
| Where ExifTool runs | In the visitor's browser, as WebAssembly | In an isolated worker on your server |
| The photo | Never leaves the device | Is sent to your server and deleted before the reply |
| Hosting | Any static host, such as GitHub Pages | Docker or a Linux machine |
| First visit | Loads about 10 MB | Loads almost nothing |

## Browser-only version

Published at https://jkd2013.github.io/photo-intel/ by `.github/workflows/pages.yml` on every push to `main`. To switch it on, open the repository's Settings, then Pages, and set Source to "GitHub Actions".

```bash
npm ci && npm run setup && npm run build:static
```

builds it into `dist/`. It loads the same pinned ExifTool into [zeroperl](https://github.com/6over3/zeroperl-ts), with a new interpreter and in-memory file system for every run. The worker thread that handles photos gives up its network access before it sees one. Clearing, cancelling or running past the time limit ends that thread. A static host cannot send security headers, so the content policy is in the page itself and the page cannot forbid being framed.

## Server version

With Docker:

```bash
docker compose up --build
```

Or directly on Linux (Node 22+, Perl, curl and bubblewrap):

```bash
npm ci && npm run setup && npm start
```

Then open http://127.0.0.1:8080. On macOS and Windows use Docker, because the direct sandbox needs Linux namespaces. For public use, put it behind a reverse proxy that provides HTTPS.

`npm test` runs the integration tests against real processes. `npm run test:e2e` drives both versions in Chromium and needs Playwright. `node test/e2e.mjs https://…` checks a published browser-only copy.

## How the server handles a photo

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

The browser-only version follows the same rules, except that the browser's own WebAssembly sandbox replaces the server's.

To upgrade, change `exiftool.lock.json` and run `npm run setup && npm test`.

## Server limits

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
