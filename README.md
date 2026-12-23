# Travel Photo Album

A self-hosted photo and video browser for large travel archives, built with Next.js App Router and backed by lazy thumbnail generation, metadata extraction, geolocation enrichment, perceptual hashing, and full-library search.

It is designed for real folders on disk rather than an imported asset database: point a collection at an existing media root, browse by folder and day, open photos or videos in a rich lightbox, inspect EXIF and derived metadata, and backfill missing data incrementally with queue workers.

When the app is running, this documentation is also available at `/readme`.

## Contents

- [Why this project exists](#why-this-project-exists)
- [Highlights](#highlights)
- [Screenshot placeholders](#screenshot-placeholders)
- [Architecture at a glance](#architecture-at-a-glance)
- [Feature tour](#feature-tour)
- [Getting started](#getting-started)
- [Optional services with Docker](#optional-services-with-docker)
- [Core workflows](#core-workflows)
- [Validation](#validation)
- [Repository layout](#repository-layout)
- [Operational notes](#operational-notes)
- [Troubleshooting](#troubleshooting)
- [Roadmap ideas](#roadmap-ideas)

## Why this project exists

Travel archives tend to sprawl across years, cameras, phones, exported albums, drones, and NAS shares. This app gives that archive a usable interface without forcing a one-time ingestion step:

- **Browse by collection, folder, and day**
- **Generate thumbnails and metadata on demand**
- **Open photos and videos in a single viewer**
- **Inspect EXIF plus derived metadata in a sidebar**
- **Search by generated descriptions and detected cities**
- **Queue heavy work into background workers instead of blocking page loads**

## Highlights

| Capability | What it does |
| --- | --- |
| Collection browser | Uses `config.json` as the source of truth for mounted travel collections. |
| Folder + day navigation | Recursively browses folders, groups media by day, and opens each day as a gallery. |
| Fast previews | Serves thumbnails from `thumbPath` or Kvrocks and upgrades to larger media in the lightbox. |
| Mixed media support | Handles both photos and videos in the gallery and single-item viewer. |
| Rich metadata | Shows EXIF, computed dimensions, description, dominant color, GPS, city, and pHash. |
| Search | Search infrastructure is prepared for a Typesense-backed description and location index across collections. |
| Background processing | Uses BullMQ workers for thumbnail, metadata, and description jobs. |
| Operational scripts | Includes warmup, queue scan, geolocation backfill, pHash backfill, search indexing, a KV thumbnail benchmark script, and a separate Python face indexer. |

## Screenshot placeholders

Drop final screenshots into `docs/screenshots/` and replace the placeholder notes below with real images.

| Placeholder path | What to capture |
| --- | --- |
| `docs/screenshots/01-home-overview.png` | Main home screen with collection picker, current path, folder tree, and day timeline. |
| `docs/screenshots/02-folder-navigation.png` | Recursive folder navigation expanded several levels deep. |
| `docs/screenshots/03-day-gallery.png` | Single day gallery with grouped similar shots and pHash badges. |
| `docs/screenshots/04-lightbox-photo.png` | Large photo lightbox showing the immediate thumbnail preview before the full-size asset loads. |
| `docs/screenshots/05-lightbox-video.png` | Video playback in the lightbox with poster frame and controls. |
| `docs/screenshots/06-metadata-sidebar.png` | EXIF sidebar with description, dominant color, city, GPS, dimensions, and raw metadata details. |
| `docs/screenshots/07-search-results.png` | Search results page showing grouped matching days and preview grids. |
| `docs/screenshots/08-queue-status.png` | Queue progress widget during thumbnail and metadata processing. |
| `docs/screenshots/09-error-details.png` | Detailed fetch failure state with request URL, status, and retry button. |

## Architecture at a glance

![Media processing and search workflow](docs/data-flow.svg)

### Frontend

- `app/page.tsx` loads normalized collection config on the server.
- `app/_components/` contains the client UI: header, folder tree, timeline, day gallery, lightbox, metadata sidebars, and queue widget.
- `app/search/page.tsx` exposes cross-library search for descriptions and city names.

### API routes

Route handlers in `app/api/**` are thin adapters over the filesystem and metadata helpers:

- `/api/files` lists folders and files for navigation
- `/api/dates` groups visible files by day and returns location summaries
- `/api/filesByDate` returns media for a single day
- `/api/photo` streams original assets
- `/api/thumb` serves or generates thumbnails
- `/api/meta` returns normalized metadata plus the raw stored metadata entry
- `/api/random` returns a random image plus its properties and absolute `thumbnailUrl`, `imageUrl`, and `metaUrl` links (optional `?section=<name|id>`; CORS-enabled for LAN consumers)
- `/api/sections` lists configured collection names/IDs; `/api/media` returns cursor-paginated timeline items (`section`, `cursor`, `limit`, optional `from`/`to`); `/api/media/bounds` returns earliest/latest dates, monthly buckets, and undated count; `/api/media/days` returns paginated day summaries with item counts and cover thumbnails
- `/api/uploads/init`, `/api/uploads/[uploadId]` (GET/PUT chunk/DELETE), and `/api/uploads/[uploadId]/complete` implement resumable chunked photo uploads into `<year>/<year>-<month>/<original-filename>`; optional `UPLOAD_TOKEN` (sent as `X-Upload-Token`) protects mutating endpoints
- `/api/info`, `/api/folder-info`, and `/api/queue-info` power sidebars and ops widgets

### Storage model

- **Original media** stays on your existing filesystem or NAS
- **Collection definitions** live in `config.json`
- **Thumbnail blobs / directory metadata** live in `thumbPath` folders or Kvrocks
- **BullMQ queue state** lives in Redis and is persisted locally in `./redis`
- **Search engine** runs in Typesense over HTTP on port `8108` when Docker services are enabled

The storage overview compares entry counts with cached file listings across
collections. These listings may be incomplete or stale, and storage aliases or
thumbnail variants can make a ratio exceed 100%.

### Workers

- `scripts/media-worker.ts` handles thumbnails, EXIF, and metadata persistence
- `scripts/description-worker.ts` handles image description generation on a separate queue

## Feature tour

### 1. Browse by trip, folder, and day

Collections come from `config.json`. Each section is exposed by its array index, so collection order matters. The UI lets you:

- choose a collection from the header
- open nested folders from the left sidebar
- browse media grouped by date
- jump straight into a day-level gallery

### 2. Open a media-aware lightbox

The shared lightbox supports:

- photo viewing with thumbnail-first progressive loading
- video playback with poster frames and controls
- previous/next navigation
- footer editing flows such as description updates
- an EXIF button that opens the metadata sidebar

### 3. Inspect rich metadata

Metadata is not limited to raw EXIF. The sidebar surfaces:

- stored EXIF payload
- computed width and height
- dominant color
- generated or stored description
- GPS coordinates
- reverse-geocoded city / locality
- perceptual hash (`pHash`)

### 4. Search across the archive

The search page groups matches by day and folder so you can find:

- places based on city names derived from GPS
- moments based on generated image descriptions
- visually inspect matching days before opening them

### 5. Group similar photos

Within a day, similar images can be grouped using perceptual hashes so burst shots or near-duplicates do not dominate the timeline.

Set `MAX_PHASH_DISTANCE` in `.env` to an integer from 0 to 64 (default `28`); lower values require greater similarity. Photos are grouped transitively, so members of a group can differ by more than the threshold. Restart the Next.js server after changing `.env` (and recreate the Next.js container if using Docker). An `.env.local` value overrides `.env` for local Next.js.

When a folder contains only undated photos, the gallery instead provides a filename jump bar. Shared filename prefixes are skipped when needed to make the links useful, and similar-photo groups stay within each filename section.

## Getting started

### Prerequisites

- Node.js 24 and pnpm 12
- access to the media folders referenced by `config.json`
- optional: Docker Desktop for Typesense, Kvrocks, Redis, and worker containers
- optional: `ffmpeg` for video thumbnail generation workflows

#### Security / deployment posture

This app has **no authentication** and is intended for **trusted LAN or VPN
use only**. Docker Compose binds published ports (Next.js, Typesense, Kvrocks,
Redis, Ollama, SigLIP) to `0.0.0.0` by default so other machines on the LAN can
reach them. Set `LAN_BIND_ADDRESS=127.0.0.1` to restrict published ports to a
local reverse proxy/VPN instead. Never expose these ports to the public
internet; if the exposure model changes, put authentication in front of the app
first.

### 1. Install dependencies

```bash
pnpm install --frozen-lockfile
```

### 2. Configure collections

Edit `config.json` to point at your media roots.
For a locally running Next.js server, reload the page after editing the file to
see updated collections. The Docker Next.js image contains the config from its
build, so rebuild the image after changing it.

Example:

```json
{
  "sections": [
    {
      "name": "P:/Photos",
      "dockerPath": "/media/nas/photo/Photos",
      "linuxPath": "/media/nas/photo/Photos",
      "macPath": "/Volumes/photo/Photos",
      "winPath": "P:/Photos",
      "thumbPath": "./data/synology-photos"
    }
  ]
}
```

Notes:

- `dockerPath`, `macPath`, `linuxPath`, and `winPath` are normalized by `lib/config/config.ts`
- on Linux inside Docker, `dockerPath` is preferred; on native Linux, `linuxPath` is used
- `thumbPath` is optional; without it, thumbnails and metadata can be stored in Kvrocks
- `from` and `till` can limit the visible root-range within a collection

### 3. Configure environment variables

```bash
cp .env.example .env
```

Important defaults from `.env.example`:

- `REDIS_URL` and `THUMB_KV_URL` target Kvrocks on port `6666`
- `BULLMQ_REDIS_URL` and `THUMB_QUEUE_URL` target the local Compose Redis port `6399`
- `TYPESENSE_PROTOCOL`, `TYPESENSE_HOST`, `TYPESENSE_PORT`, `TYPESENSE_API_KEY`, and `TYPESENSE_COLLECTION` define the default search endpoint for the app
- `*_TYPESENSE_*` overrides point Docker workers and the indexer at the internal `typesense` service on the compose network
- `TYPESENSE_HEALTH_TIMEOUT_SECONDS` controls how long the Docker indexer waits for Typesense to become ready
- `BULLMQ_WORKER_LOCK_DURATION_MS` controls how long the media worker keeps a BullMQ job lock before renewal; increase it for very slow thumbnail or metadata jobs
- `DESCRIPTION_WORKER_LOCK_DURATION_MS` controls how long the description worker keeps a BullMQ job lock before renewal; increase it for slow Ollama caption jobs
- `DESCRIPTION_QUEUE_URL` controls the dedicated description queue
- `OLLAMA_BASE_URL` and `OLLAMA_MODEL` control auto-generated descriptions
- `DESCRIPTION_WORKER_OLLAMA_BASE_URL` defaults the Docker description worker to `http://host.docker.internal:11434` so it can use Ollama running on the host
- `DESCRIPTION_WORKER_EMBEDDED_OLLAMA=1` re-enables the fallback Ollama daemon inside the `description-worker` container if you need it
- `MEDIA_ROOT_HOST_PATH` maps your host media path into Docker worker containers
- `STEFAN_PHOTOS_HOST_PATH` maps the additional StefanPhotos collection (default `/Volumes/stefan/StefanPhotos` on macOS, `/mnt/stefan/StefanPhotos` on the server) into containers at `STEFAN_PHOTOS_CONTAINER_PATH` (default `/media/stefan/StefanPhotos`)

### 4. Start the app

The `dev` script starts and waits for the required local Docker services (`typesense`,
`kvrocks`, and `redis`). It reuses the configured Ollama server if reachable, or starts
the local Docker Ollama service when the default local server is unavailable. Next.js
and the description worker run together; the worker waits without consuming jobs if
Ollama or the configured model is unavailable. Models are not downloaded automatically.
Docker's Ollama runs on CPU on macOS; host Ollama can use Metal acceleration.

```bash
npm run dev
```

Then open <http://localhost:3000>.

## Optional workers with Docker

The required local services are started automatically by `npm run dev`. To also run the
media worker and search indexer, start them with:

```bash
docker compose up -d typesense kvrocks redis media-worker search-indexer
```

The **Processes** footer shows scan activity, the search indexer, connected media
and description workers, and bounded job logs. Open `/queues/folder-scan` for scan history,
progress and logs, and `/queues` for live queue/pipeline load. These are Redis-backed process logs, not Docker container logs;
jobs started before upgrading and restarting the workers may have no logs.

Use **Scan** beside a folder or the collection root to recursively discover and
enqueue its media. The media worker must be running; `npm run dev` does not start it.
Identical queued or running scans are reused.
A rescan skips files with stored thumbnails, metadata, perceptual hashes and,
when description processing is configured, descriptions. Missing results are
queued without forcing existing results to be regenerated. The description worker
must also be running for image descriptions.
A completed scan means discovery and enqueueing finished, not that downstream media
and description jobs finished. Scans get up to three attempts with backoff.
Inaccessible subfolders are skipped and reported in scan progress and logs; an
inaccessible selected scan root still fails the scan.
Completed and failed scan jobs are retained up to
100 each, with up to 100 log lines per job. CLI scan and search-process records
are bounded and expire after seven days; stale heartbeats are reported unavailable.
Scans never perform orphan deletion, and preserve an existing root listing if the
root unexpectedly appears empty.

The development server defaults to `redis://127.0.0.1:6399` when neither
`THUMB_QUEUE_URL` nor `BULLMQ_REDIS_URL` is set. Other local processes must set
one of these variables; containers use `redis://redis:6379`.
Both the web server and the media worker must be able to access the configured
collection path in their respective environments.

What each service does:

- `typesense`: HTTP search engine for indexed descriptions and locations, persisted in the named `typesense_data` volume
- `kvrocks`: folder cache and thumbnail/blob metadata storage
- `redis`: BullMQ queue backend, persisted in `./redis`
- `media-worker`: background thumbnails, metadata, EXIF, and recursive folder scans
- `description-worker`: automatic image descriptions using Ollama on a separate queue
- `search-indexer`: runs `npm run index:search` on a loop (hourly by default) and is pre-wired with `TYPESENSE_*` settings on the compose network

Useful watch commands during development:

```bash
docker compose watch kvrocks
docker compose watch media-worker
docker compose watch description-worker
docker compose watch search-indexer
```

By default the Docker `description-worker` talks to **host Ollama** via `host.docker.internal`, which lets macOS use Metal/GPU acceleration outside Docker. The image still contains the fallback embedded Ollama path; set `DESCRIPTION_WORKER_EMBEDDED_OLLAMA=1` if you want the container to start its own Ollama daemon instead.

## Core workflows

### Warm an entire collection

Recursively scan one collection and enqueue work for all nested folders:

```bash
pnpm warmup:thumbs 5
pnpm warmup:thumbs "P:/Photos"
pnpm benchmark:thumbs --width 100 --delay-ms 100
```

### Face indexing and person-name search

Face detection runs in its own optional queue (`face-jobs`) and worker so its CPU, memory, and NAS reads are tunable independently from media, captions, and visual vectors. The media worker enqueues image files after metadata/thumbnails are available; face jobs can also be backfilled for existing archives.

Start the Dockerized faces profile (the Python image contains the pinned InsightFace/ONNX dependencies and a model cache volume):

```bash
docker compose --profile faces up -d face-worker
docker compose --profile faces run --rm face-indexer pnpm queue:faces --section "collection-name" --limit 100
```

Defaults are intentionally conservative (`FACE_WORKER_CONCURRENCY=1`). The first start downloads the InsightFace `buffalo_l` model pack into the `face_model_cache` volume; nothing is bundled into the image or app. Override settings in `.env`: `FACE_MODEL`, `FACE_PROVIDERS`, `FACE_MATCH_THRESHOLD`, `FACE_SOURCE_MODE` (`original` by default, or `thumbnail` to read stored thumbnails instead of NAS originals when tiny-face recall is acceptable), `FACE_WORKER_CONCURRENCY`, `FACE_PEOPLE_FILE`, and `FACE_PEOPLE_HOST_PATH` (bind-mounted read-only).

Optionally create a people file with reference images for identity matching. Mount it read-only into the face worker:

```json
{
  "people": [
    {
      "id": "alice",
      "name": "Alice",
      "referenceImages": [
        "/absolute/path/to/alice-1.jpg",
        "/absolute/path/to/alice-2.jpg"
      ]
    }
  ]
}
```

Without a people file, faces are still detected and stored without names; person-name search requires matching reference images.

Local development and backfill entry points:

```bash
uv sync
uv run python scripts/index-faces.py --section 4 --people-file ./people.json   # maintenance script (auto-parallel workers)
uv run python scripts/index-faces.py --section 4 --workers 2 --ort-threads 4   # explicit worker/thread split
pnpm queue:faces --section 4 --limit 100                                      # resumable queue backfill
pnpm queue:faces --force                                                      # re-analyze all sections
pnpm worker:faces                                                             # run the queue worker directly
```

`pnpm queue:faces` skips files that already have face metadata in Kvrocks (unless `--force` is passed), so it is resumable. The queue worker persists face metadata in Kvrocks **before** updating the Typesense text entry's `person_names`, then retries Typesense projection updates without rerunning InsightFace. Full `pnpm index:search` rebuilds also merge face records. The standalone Python script remains available as a maintenance entry point; prefer the queue path for normal operation so Typesense stays synchronized immediately. Standalone mode now loads only the InsightFace detection/recognition models, pipelines existence checks, and processes images in parallel (`--workers`, auto by default; override with `FACE_INDEX_WORKERS` and `--ort-threads`/`FACE_ORT_THREADS`). The queue worker keeps its Python processes warm so the model is loaded once per process.

Face jobs build a people directory and unknown-face clusters in Kvrocks (`FACE_CLUSTER_THRESHOLD`, default `0.45`). Open `/people` to browse known people and unknown face groups, click through to all photos for a person, and name/rename an identity. The people grid is paginated and supports ticking checkboxes on multiple faces or named people and merging the selection into one person (optionally assigning a name), which combines their photos, faces and aliases. Face boxes are shown in the photo lightbox with links to each person. After changing models or upgrading from older face records, rebuild the directory from stored face embeddings without rerunning detection:

```bash
pnpm faces:rebuild-people
```

Face embeddings are stored only in local Kvrocks and are read back/logged without the raw embedding arrays. Keep the deployment LAN-only, back up/encrypt Kvrocks appropriately, and never expose service ports publicly. To clear and rebuild face metadata (after backing up Kvrocks):

```bash
redis-cli -p 6666 --scan --pattern 'travel-photo-album:thumb:v1:face-*' | xargs -r redis-cli -p 6666 del
pnpm queue:faces --force --limit 100
```

**Model weights and licensing:** the InsightFace Python package and its pretrained model packs have separate licenses. Verify that the selected model license permits your intended use before downloading or redistributing weights; the library license alone does not cover the model.

### Deploy to the server with Ansible

`deploy.sh` runs `ansible/deploy.yml` against the host defined in
`ansible/inventory.yml` (default alias `server` / `slawa@192.168.1.210`):

```bash
./deploy.sh
```

The playbook:
1. Pushes the current local `main` branch to `origin` (fails if tracked files are dirty).
2. SSHs to the server and pulls `~/dev/travel-photo-album` with fast-forward merge.
   Any tracked local server changes are backed up to
   `~/deploy-backups/travel-photo-album-<timestamp>.patch` and stashed first.
3. Rebuilds and recreates the Compose services, auto-detecting currently running
   optional profiles (`visual`, `faces`, `ollama`) as well as the core services.
4. Waits for containers, checks `http://127.0.0.1:4567/api/health`, then verifies
   core services (`kvrocks`, `redis`, `queues`, `typesense`) are healthy in
   `/api/health/services`.

Useful overrides: `./deploy.sh -e deploy_branch=main`,
`./deploy.sh -e push_changes=false`, `./deploy.sh -e deploy_reset=true`
(match `origin/main` exactly on the server), or `-e allow_dirty=true`.

### Android client

A native Kotlin + Jetpack Compose client lives in `android/`. It browses a selected collection as a paged timeline, shows earliest/latest date bounds and month filters, opens a swipeable zoom viewer, and uploads photos with resumable WorkManager uploads. See `android/README.md` for build/install instructions.

### Queue a full collection scan

```bash
pnpm queue:scan 5
docker compose run --rm media-worker pnpm queue:scan 5
```

### Run the workers directly

```bash
pnpm worker:media
pnpm worker:description
pnpm worker:visual
pnpm worker:faces
```

### Quick queue view in the terminal

For a lightweight interactive view of the same queues shown on `/queues`:

```bash
pnpm queues:tui
docker compose exec media-worker pnpm queues:tui
pnpm queues:tui --once --no-color
```

The TUI shows every stage's busy/load bar, workers×concurrency, active/waiting/delayed/failed/completed counts, finished/min throughput, average success time, and currently active files. Press `q` to quit, `r` to refresh immediately, or `p` to pause auto-refresh.

### Backfill geolocation from stored GPS

```bash
pnpm index:geolocation
pnpm index:geolocation --force
```

This scans stored metadata in Kvrocks and fills in reverse-geocoded city information where possible.
Previously indexed photos without GPS metadata need their original volumes mounted
and a forced media scan (`pnpm queue:scan <collection> --force`) before this
backfill can derive cities. Not every photo contains GPS coordinates.

### Migrate Kvrocks metadata to v2

V2 stores each file's metadata separately with a per-directory index and is the default for new installations. Disk `thumbPath` metadata is unchanged. On an existing v1 installation, explicitly set `KV_METADATA_VERSION=1` in every process until migration and coordinated cutover are complete; do not allow v1 and v2 writers to run together.

1. Stop **all** app servers, media/description workers, indexers, and metadata scripts that could write metadata. Keep Kvrocks running and take a verified consistent backup.
2. Run `pnpm migrate:metadata-v2` for a dry run. Resolve inaccessible collections, conflicting legacy aliases, and unmapped keys before proceeding.
3. Run `pnpm migrate:metadata-v2 --apply --writers-stopped`. This retains v1 keys, does not overwrite existing v2 files, and can be rerun. Use `--section <name>` to migrate one collection, but complete all collections before switching versions.
4. Set `KV_METADATA_VERSION=2` in the environment of **every** app and worker process, including any `.env.local` overrides. Restart local processes and recreate Docker containers to apply the environment.

Do not run older writers after switching: they write v1 while v2 readers prefer v2. V1 keys are retained for recovery, but switching back to v1 after new v2 writes requires reconciliation or a backup; it is not an automatic rollback. In v2 mode, geolocation indexing scans v2 records, so migrate legacy entries first.

When collections are offline, `pnpm migrate:metadata-v2 --registry-only` previews migration using stored file-path registries without reading the originals. Add `--apply --writers-stopped` to migrate the directories it can identify. Unmapped v1 keys remain untouched and v2 reads fall back to them when the relevant directory is accessed. This is a partial migration: v2-only scans and coverage reports can omit unmapped entries. Re-run the full migration when the collection paths are accessible; do not treat the migration as complete while keys remain unmapped.

Disk-backed `meta.json` updates use a per-directory `meta.json.lock` directory.
If a writer crashes, a later update can time out on its abandoned lock. Stop
all writers and verify none is using that directory before manually removing
the lock directory; do not remove an active writer's lock.

Media path checks reject escaping symlinks before filesystem access, but a
concurrent process able to replace paths between the check and open can still
race the check. Keep media roots writable only by trusted local processes.

### Copy Kvrocks data to a server instance

To seed a server Kvrocks from the local one, copy thumbnail blobs and KV
metadata with the ingestion script (binary-safe `DUMP`/`RESTORE`, TTLs
preserved, dry-run unless `--apply`):

```bash
# Preview how many keys would be copied / skipped
pnpm ingest:kvrocks --target redis://<server-host>:6666

# Copy (existing target keys are skipped; safe to re-run to resume)
pnpm ingest:kvrocks --target redis://<server-host>:6666 --apply

# Replace existing keys, or copy the whole source database
pnpm ingest:kvrocks --target redis://<server-host>:6666 --apply --overwrite
pnpm ingest:kvrocks --target redis://<server-host>:6666 --apply --all
```

The source defaults to `THUMB_KV_URL`/`REDIS_URL`; `--prefix` defaults to
`THUMB_KV_PREFIX`. Stop local writers first if you need a consistent snapshot,
and point the server processes at the server Kvrocks (`THUMB_KV_URL`) after
the copy.

### Backfill missing perceptual hashes from stored thumbnails

```bash
pnpm index:phash 5
pnpm index:phash "P:/Photos" --force
```

This script:

- scans the collection directory tree to discover files
- reads existing stored thumbnails only
- computes missing pHashes from those thumbnails
- writes the resulting hash back into stored metadata

The media worker also hashes an existing thumbnail when only the pHash is
missing, without rereading the original. This preserves the worker's existing
thumbnail-based hash; hashes calculated from originals can differ after
thumbnail resizing and compression.

### Build the search index

```bash
pnpm index:search
pnpm index:search --section 5
pnpm index:search --section "P:/Photos"
```

To rebuild automatically in Docker, run the `search-indexer` service. It executes `pnpm index:search`
on a loop, waits for Typesense health first, and receives `TYPESENSE_*` connection settings over the
compose network.

The `/queues` dashboard can request a rebuild from the running `search-indexer`.
Requests are deduplicated and progress appears in the process list. A request
waiting for a running rebuild is handled afterward; failed requests are retained
for the service to retry after restart.

Rebuilds require Redis and Kvrocks. They check metadata availability before
replacing the index, but replacement is not atomic: search may be incomplete
during a rebuild, and an import failure can leave it incomplete. Concurrent
metadata edits may require another rebuild. Avoid running older indexers that do
not use the rebuild lock. Stop all indexers and verify none is running before
manually removing an abandoned `<THUMB_QUEUE_PREFIX>:search-rebuild:lock` key
from BullMQ Redis after a crash (the default prefix is `travel-photo-album`).
Normal shutdown waits for an active rebuild to finish.

The application indexes and searches metadata using Typesense.

Set `SEARCH_INDEX_INTERVAL_SECONDS` in `.env` to change the schedule. The default is `3600`
seconds (once per hour).

### Experimental SigLIP 2 visual search

Visual search is separate from captions, people and locations. It uses
`google/siglip2-base-patch16-224` image and text embeddings. **Kvrocks is the
source of truth** for each SigLIP vector, model identity, source fingerprint,
section, relative file path and date. Typesense contains a disposable kNN
projection used only to rank queries; visual result metadata is resolved back
from Kvrocks. Typesense can be recreated without reading original media or
rerunning SigLIP. Nothing is downloaded by the application: place
the complete model and processor files in a local directory first, then set
`SIGLIP_MODEL_HOST_PATH` and `SIGLIP_MODEL_REVISION` in `.env`. Use the exact
checkpoint revision as the latter. The directory must contain actual files,
not cache symlinks pointing outside the mounted directory. The service fingerprints the local model
and processor files, so changing them creates a different vector collection.
Old collections are retained and require manual administration.

Start the optional CPU inference service and run the independent indexer:

```bash
docker compose --profile visual up -d siglip
docker compose --profile visual run --rm visual-indexer pnpm index:visual --section "collection-name" --limit 200
```

The default limit is 200 discovered media files, not a random sample. Choose
sections deliberately for a representative evaluation. Use `--all` instead of
`--limit` only when ready to process a whole section. The indexer reads stored
Kvrocks or disk thumbnails, not original image pixels, and reports missing
thumbnails. Disk thumbnail paths must also be mounted into the indexer container
if they are outside the configured media bind. Videos use the default thumbnail
frame. The thumbnail size and coverage depend on previously generated variants.

Each generated vector is written to Kvrocks **before** Typesense is updated. If
Typesense is deleted/corrupted or a sync fails, restore the search projection
from Kvrocks without reopening media or re-running inference:

```bash
pnpm visual:rebuild
```

This recreates the active model's Typesense vector collection, then imports all
stored vectors from Kvrocks. It temporarily makes visual search unavailable
while the collection is rebuilt. For old installations that already have
vectors in Typesense but not yet in Kvrocks, do a one-time migration **before**
rebuilding or deleting that old collection:

```bash
pnpm visual:migrate-to-kvrocks                 # dry-run and count
pnpm visual:migrate-to-kvrocks --apply          # copy vectors into Kvrocks
pnpm visual:rebuild                             # recreate Typesense from Kvrocks
```

The migration reads Typesense only as a one-time legacy source. Afterward,
normal reads and writes use Kvrocks as canonical storage; Typesense is only a
search/ranking index. Back up Kvrocks before migration.

Use the **Visual similarity** switch on `/search`; the existing caption search
remains the default. Visual results group the top 250 retrieved thumbnails by
folder and day, ordered by the best match; their counts are only within that
retrieved set. Preview images are matches, while **Open full day** opens the
unfiltered day. Search requires the same model files and revision as indexing.
The model, CPU performance and search quality have not been benchmarked here.
For a comparison, use the same representative sample and manually judged
queries for both modes; record precision/recall at 10, latency, throughput,
memory, missing thumbnails and index size.

## Validation

Use these commands to validate changes:

```bash
docker compose config --quiet
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

`pnpm lint` runs `eslint .`; CI runs the same checks and the Node test suite.
Integration tests require `redis-server` on `PATH`.

## Repository layout

```text
app/
  api/                 Next.js route handlers
  _components/         Colocated client UI
  search/              Search results page
lib/
  config/config.ts     Platform-aware collection configuration
  media/files.ts       Filesystem helpers and date extraction
  media/file-meta.ts    Metadata, GPS, and pHash helpers
  media/thumb-store.ts Thumbnail/blob storage access
  search/search-index.ts Typesense indexing helpers
scripts/
  warmup-thumbnails.ts
  enqueue-collection-scan.ts
  media-worker.ts
  description-worker.ts
  index-geolocation.ts
  index-phash.ts
  index-search.ts
data/                  Generated local artifacts
kvrocks/               Local Kvrocks persistence
redis/                 Local Redis persistence
```

## Operational notes

- API paths use collection names; numeric section indices remain accepted for compatibility
- `lib/media/files.ts#getFileDate()` extracts `YYYYMMDD` from filenames before falling back to filesystem timestamps
- API payload shapes are intentionally stable because the client expects fields such as `{ files }`, `{ dates }`, and `COMPUTED.Width`
- `data/` is ignored and safe for generated local artifacts
- Redis automatically reloads `dump.rdb` from `./redis` on startup
- Typesense persists its search data in the named Docker volume `typesense_data`

## Troubleshooting

### Thumbnails or metadata are missing

- confirm the collection path in `config.json`
- verify Kvrocks and Redis connectivity if you use queue-backed storage
- run `pnpm warmup:thumbs <collection>`
- ensure `media-worker` is running for queued jobs

### Search returns no results

- make sure descriptions or city metadata exist
- run `pnpm index:search`
- verify the app or worker can reach `http://127.0.0.1:8108` locally, or `http://typesense:8108` from Docker services
- if using generated descriptions, ensure the description worker and Ollama are configured

### pHash is missing

- make sure thumbnails already exist
- run `pnpm index:phash <collection-id-or-name>`

### Docker storage keeps disappearing

- Redis is bind-mounted to `./redis`
- Kvrocks is bind-mounted to `./kvrocks`
- Typesense search data lives in the named `typesense_data` volume

## Roadmap ideas

- screenshot gallery in the README once assets are captured
- richer map-based browsing
- batch metadata editing
- smarter duplicate review workflows

## License

Add your preferred license here.
