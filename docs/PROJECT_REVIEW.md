# Project review — travel-photo-album

Date: 2026-12-16
Baseline: `f64dc90` (dependencies updated, config loader fixed). `yarn typecheck`, `yarn lint` (1 pre-existing warning) and `yarn build` are green; `next start` smoke-tested.

## Verdict

This project is a **private, local-only application** and is not intended to be hosted or exposed to untrusted users. Authentication is therefore not a requirement, local Docker use of `.env` is acceptable, and CDN caching is outside the deployment model. The previously reported home-page and runtime startup defects have been fixed. Path validation and symlink checks provide defense in depth, subject to the check/open race described below.

| Goal | State |
| --- | --- |
| Index files on disk | ✅ scan + lazy paths work; explicit scans refresh listings |
| Extract metadata | ✅ EXIF/GPS/dims/colour/pHash/city; v2 per-file Kvrocks storage and serialized disk writes |
| LLM object detection | ⚠️ one-sentence caption via Ollama, not structured objects |
| Thumbnails in Kvrocks | ✅ with disk `thumbPath` fallback; KV/disk/queue all optional and degrade gracefully |
| Quick UI for images/folders | ✅ `app/page.tsx` mounts the album shell |

What already works well: queue jobs use `attempts: 3` with backoff and `jobId` dedupe, and the worker skips already-done steps; Typesense indexing deletes per-section documents before re-importing, so deletions are handled (hourly); `/api/dates` paginates and can serve from Kvrocks without touching the NAS; `scripts/health-check.ts` covers the whole service graph.

## Security: local trust boundary

**Arbitrary file read/write through path traversal — confirmed, but impact depends on exposure.** Against a production build:

```
GET /api/photo/volumes-photo-new/..%2F..%2F..%2F..%2F..%2F..%2Fetc%2Fpasswd
→ 200, 9350 bytes, contents of /etc/passwd
```

Routes validate decoded segments before cache access, and filesystem accesses check symlinks against the configured root. Root-only paths remain valid for collection scans. These checks are not race-free: a process able to replace a path between validation and opening it could bypass them. Keep media roots writable only by trusted local processes, and reassess the trust boundary before any broader exposure.

Other findings, interpreted for the local-only deployment:

1. **No authentication is intentional** for the private local deployment. The metadata `PATCH` endpoint (`app/api/meta/[...path]/route.ts:130`) is consequently available to the local user; CSRF/origin protection is not a deployment requirement. Add access controls if the app becomes reachable by untrusted clients.
2. **Expensive endpoints and unvalidated variants** (`/api/thumb`, `/api/meta`, `variant=w999999`) can consume local resources or grow KV state. This is not a remote DoS concern while access remains trusted and local, but input validation and bounded work remain useful reliability safeguards.
3. **Diagnostic responses expose local paths and service URLs.** `jsonError()` returns stack traces (`lib/api/api-route.ts:64`); several API responses include configured paths or connection URLs, and `app/queues/page.tsx` serializes section paths to a client component. Treat these as local diagnostics, not a blocker under the current trust model. Unused Lambda endpoints and their hardcoded token were removed; the token remains in Git history.
4. **Cache headers are not designed for a CDN.** Day listings use `public` caching with `Expires: +30 days`, and `/api/files` has an unquoted ETag. Since this app will not be hosted behind a CDN, CDN exposure of private media is not a deployment risk; stale browser/proxy cache behavior may still affect local edits.
5. **`.env` is included by the Docker build context.** `.dockerignore` does not exclude `.env`/`.env.local`, and `docker/description-worker/Dockerfile` does `COPY . .`. This is acceptable for the stated local-only Docker workflow; keep it in mind if images are ever published or shared outside the trusted machine.

## Critical: it doesn't run — fixes implemented

- **`tsx` is a runtime dependency.** Worker and index scripts run through it, and production Docker installs include it so the media worker, description worker, and search indexer can start.
- **The Next.js runtime image includes `config.json`.** The Docker build copies the config into the runtime working directory, where `lib/config/config.ts` can read it.
- **The Docker healthcheck endpoint exists.** `GET /api/health` returns an `ok` status from the Node runtime.
- **The home page mounts `PhotoAlbumShell` again.** The `section` and `folder` query parameters select the active collection and folder, so navigation links resolve to the album UI.
- **Docker image verification is blocked locally.** Alpine package-index requests and Corepack's Yarn download fail TLS certificate verification in the current Docker build environment.

## High: data integrity and scale

- **Folder listings:** no TTL is needed for the mostly read-only archive; explicit scans refresh them. New keys encode the section name and folder as a tuple, duplicate section names are rejected, and legacy keys are read only when unambiguous. Scans store both ctime and mtime; existing cached entries need a rescan to acquire missing timestamps.
- **Metadata concurrency:** Kvrocks uses v2 per-file compare-and-set updates, and disk-backed directory metadata uses a cross-process lock and atomic rename. Writers must all use the same metadata version. A crash can leave a disk lock requiring manual recovery after all writers stop; search indexing is not transactional with metadata updates and may need a rebuild after concurrent changes.
- **Occasional source deletions need conservative reconciliation.** Stale thumbnail and metadata entries can remain in Kvrocks after a file is removed. New and rewritten thumbnail records now atomically record their section, file path and variants in separate registries, but existing hashed keys cannot be reversed and are not automatically backfilled. Cleanup is not implemented: deletion must also account for legacy fallback, metadata/face/search registries, concurrent writers, and mount state. Add a dry-run-first per-section cleanup only after a complete successful scan confirms the source is absent; first verify the configured NAS root is mounted, exists, and is readable. If a root is unavailable, enumeration fails, or the result is suspiciously empty, skip deletion for that section. Never interpret a failed scan as an empty library or flush/expire the whole Kvrocks database. Typesense reindexing already prunes documents per section.
- **Search:** missing configuration or collections now produce an actionable message, and grouped results are paginated across sections. The day-filter path retains its local metadata fallback.
- **Ollama:** caption requests time out after ten minutes, and generation failures propagate to BullMQ for retries.

## Medium: hygiene

- Numerous files opt out with `@ts-nocheck`; unused API, utility, MySQL and PDF modules are quarantined in `lib/legacy/`.
- Application and worker operational logs use structured events; interactive CLI reports remain human-readable.
- Unused dependencies: `next-auth`, `globby`, `react-focus-on`. `app/test/meta` hardcodes a NAS path in production.
- Node tests and a GitHub Actions workflow cover typecheck, lint, test, and build. README and `.github/copilot-instructions.md` have been reconciled with current commands.
- `docker compose` sets `NODE_ENV: development` for the Next service while running `next start`.

## Sprint plan

### Sprint 1 — stop the bleeding (days, not weeks)

- [x] Path containment: validate decoded routes and reject escaping symlinks, subject to the check/open race noted above.
- [x] No authentication work is needed for the private, local-only deployment. Revisit access control and PATCH origin protections only if the trust boundary changes.
- [x] Remove the unused Lambda endpoints and hardcoded token.
- [x] Restore `app/page.tsx` to mount `PhotoAlbumShell`; album routes select the section and folder.
- [x] Fix the runtime: install `tsx` as a production dependency, copy `config.json` into the Next image, and add the `/api/health` route used by the Docker healthcheck.

### Sprint 2 — truth in the index (1–2 weeks)

- [x] Folder cache: keep long-lived entries, disambiguate section/folder keys and store both timestamps. Use explicit refresh rather than TTL-based invalidation.
- [x] Migrate Kvrocks metadata to the v2 per-file DAO with `yarn migrate:metadata-v2`, then configure writers to use v2. Disk `thumbPath` metadata remains directory-based.
- [ ] Safe orphan cleanup: reconcile per section after a complete successful scan of an accessible NAS root, deleting only entries confirmed absent. Abort cleanup on mount/access/enumeration errors or suspiciously empty results; never expire or flush the whole Kvrocks database.
- [ ] Ollama: requests time out and failures reach queue retries; consider a description length cap and verify Typesense reindexing after PATCH separately.
- [x] Search: missing configuration and indexes are reported, results are paginated, and the queues dashboard can request a rebuild from the indexer. Rebuilds are not atomic; see the README for failure and lock recovery details.

### Sprint 3 — make it maintainable

- [x] Add Node tests and wire typecheck + lint + test + build into GitHub Actions.
- [x] Quarantine unused `lib/api`/`lib/utils` modules alongside MySQL and PDF adapters in `lib/legacy/`.
- [x] Convert application and worker operational logging; keep interactive CLI reports readable.
- [x] Reconcile README and `.github/copilot-instructions.md`.

### Sprint 9 — lowest priority

- [ ] Consider reducing stack/path/connection details in API responses; these are not current local-deployment blockers.

Suggested first PR: the traversal guard, the home page and the runtime fix are small, independent, and together turn this from "cannot run, unsafe" into "runnable and safe enough to test on the LAN".

---

## Addendum — 2026-12-17 review (baseline `8b644ce`, pnpm/Node 24)

The architecture is now aligned with the project goal: folder scans fan out through `media` (thumbnail/EXIF/pHash → Kvrocks) into parallel `description` (Ollama captions) and `visual` (SigLIP 2 vectors) queues, both upserting into Typesense for text and visual search. The home/album UI, bookmarkable lightbox URLs (`?photo=`), `/health` service widgets, and the `/queues` pipeline visualization (per-stage load, `workers×concurrency`, throughput, histograms, media step breakdown) all work. Sprints 1–3 above are largely done; the remaining issues are operational saturation and hardening, not missing features.

Current live bottlenecks (measured):

- **Ollama descriptions are the end-to-end ceiling**: ~6–8 completions/min against a ~37–40k backlog. Media and SigLIP stages finish far faster than captions drain.
- **NAS source reads dominate the media stage** (~86% typical per-job share, ~0.5–3.4 s/file through Docker VirtioFS). Raising media concurrency from 2 to 4 did not help; the fix landed instead was removing a redundant full-resolution dominant-colour extraction (dimension step 1,122 ms → 56 ms) and generating only the requested video frame during warmup (was all 10 frames).
- **SigLIP 2 server is single-threaded** (`HTTPServer`), capping visual throughput regardless of worker count.

Next priorities:

1. **Fix the search-indexer crash loop**: full rebuilds still abort on sections whose metadata lived on the now-disabled disk `thumbPath` (e.g. `p-photos`). Skip sections with no Kvrocks metadata when they have no existing index documents, or migrate those sections explicitly.
2. **Bound `/api/queue-info` cost**: it hydrates up to 1,000 completed + 1,000 failed jobs per queue (×4 queues) per poll with no timeouts — one unreachable queue hangs the dashboard (observed >120 s when the `nextjs` container held a stale host `DESCRIPTION_QUEUE_URL`). Add per-queue timeouts, degrade gracefully, and/or cache the snapshot server-side for a few seconds.
3. **Decide the auth posture**: there is still no middleware/session protection; mutating/expensive endpoints (`PATCH /api/meta`, `POST /api/describe`, `POST /api/visual`, `POST /api/scans`, `POST /api/search-rebuild`) are unauthenticated. Either bind to LAN behind a reverse proxy by policy, or restore NextAuth protection. Also strip stack traces from production error responses.
4. **Scale the caption stage**: faster/quantized vision model, higher Ollama parallelism (`OLLAMA_NUM_PARALLEL`), or newest-first prioritization so fresh scans caption before the 40k backlog.
5. **Run the media worker on the host** (native `/Volumes/photo` access) or add a local SSD cache, to bypass VirtioFS read overhead; re-measure step breakdown afterwards.
6. **Deduplicate visual indexing**: the fingerprint/date/upsert logic exists in three places (`scripts/index-visual.ts`, `lib/media/visual-worker.ts`, `app/api/visual`). Extract one service used by all three, and route on-demand API calls through the queue instead of synchronous work where possible.
7. **Backups**: Kvrocks RSS reached ~2.5 GiB; schedule snapshots and test restore (the new `pnpm ingest:kvrocks` script covers host↔server copies). Also snapshot Typesense after rebuilds — the `photo_search_groups` corruption incident showed derived indexes need recovery drills.
8. **Reduce lock durations / surface stalled jobs**: media 600 s and description 1800 s locks make orphaned “active” jobs linger for 10–30 min after worker restarts, inflating active counts beyond `workers×concurrency`. Shorten locks (workers renew automatically) and/or flag stalled jobs in the UI.
