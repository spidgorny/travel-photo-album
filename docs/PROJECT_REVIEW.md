# Project review — travel-photo-album

Date: 2026-12-16
Baseline: `f64dc90` (dependencies updated, config loader fixed). `yarn typecheck`, `yarn lint` (1 pre-existing warning) and `yarn build` are green; `next start` smoke-tested.

## Verdict

This project is a **private, local-only application** and is not intended to be hosted or exposed to untrusted users. Authentication is therefore not a requirement, local Docker use of `.env` is acceptable, and CDN caching is outside the deployment model. The **library layer** largely delivers the stated goals. The previously reported home-page and runtime startup defects have been fixed in source; the local production build and HTTP smoke checks pass. Docker image builds remain unverified because Docker cannot trust the TLS certificates used for package downloads in this environment. Path traversal is verified and should be fixed as defense in depth, especially before exposing the app beyond its trusted local user.

| Goal | State |
| --- | --- |
| Index files on disk | ✅ scan + lazy paths work; listing cache never refreshes (see below) |
| Extract metadata | ✅ EXIF/GPS/dims/colour/pHash/city; directory-blob storage doesn't scale or protect concurrent writes |
| LLM object detection | ⚠️ one-sentence caption via Ollama, no structured objects, no timeout, failures silently swallowed |
| Thumbnails in Kvrocks | ✅ with disk `thumbPath` fallback; KV/disk/queue all optional and degrade gracefully |
| Quick UI for images/folders | ❌ `app/page.tsx` is a stub and every link points at it |

What already works well: queue jobs use `attempts: 3` with backoff and `jobId` dedupe, and the worker skips already-done steps; Typesense indexing deletes per-section documents before re-importing, so deletions are handled (hourly); `/api/dates` paginates and can serve from Kvrocks without touching the NAS; `scripts/health-check.ts` covers the whole service graph.

## Security: local trust boundary

**Arbitrary file read/write through path traversal — confirmed, but impact depends on exposure.** Against a production build:

```
GET /api/photo/volumes-photo-new/..%2F..%2F..%2F..%2F..%2F..%2Fetc%2Fpasswd
→ 200, 9350 bytes, contents of /etc/passwd
```

`joinSectionPath()` (`lib/media/files.ts:16`) does `path.posix.join()` with no containment check, and Next decodes `%2F` inside catch-all segments. The same primitive reaches `/api/thumb` (sharp/ffmpeg on host files, writes outside `thumbPath`), `/api/meta` (reads, and its **PATCH writes** `meta.json` anywhere), `/api/files` and `/api/folder-info` (directory listing). With the app confined to a trusted local user, missing authentication is an accepted deployment choice; traversal remains a correctness and defense-in-depth issue because it can access files outside the configured media roots.

Fix pattern: resolve, then reject unless `path.relative(root, resolved)` is non-empty, does not start with `..`, and is not absolute; reject dot-segments and hidden segments; allowlist media extensions. Reassess the trust boundary before any LAN, public, or multi-user exposure.

Other findings, interpreted for the local-only deployment:

1. **No authentication is intentional** for the private local deployment. The metadata `PATCH` endpoint (`app/api/meta/[...path]/route.ts:130`) is consequently available to the local user; CSRF/origin protection is not a deployment requirement. Add access controls if the app becomes reachable by untrusted clients.
2. **Expensive endpoints and unvalidated variants** (`/api/thumb`, `/api/meta`, `variant=w999999`) can consume local resources or grow KV state. This is not a remote DoS concern while access remains trusted and local, but input validation and bounded work remain useful reliability safeguards.
3. **Diagnostic responses expose local paths and service URLs.** `jsonError()` returns stack traces (`lib/api/api-route.ts:64`); several API responses include configured paths or connection URLs, and `app/queues/page.tsx` serializes section paths to a client component. Treat these as local diagnostics, not a blocker under the current trust model. Review the hardcoded Lambda token in `lib/config/config.ts:28-37` separately if it is a live credential.
4. **Cache headers are not designed for a CDN.** Day listings use `public` caching with `Expires: +30 days`, and `/api/files` has an unquoted ETag. Since this app will not be hosted behind a CDN, CDN exposure of private media is not a deployment risk; stale browser/proxy cache behavior may still affect local edits.
5. **`.env` is included by the Docker build context.** `.dockerignore` does not exclude `.env`/`.env.local`, and `docker/description-worker/Dockerfile` does `COPY . .`. This is acceptable for the stated local-only Docker workflow; keep it in mind if images are ever published or shared outside the trusted machine.

## Critical: it doesn't run — fixes implemented

- **`tsx` is a runtime dependency.** Worker and index scripts run through it, and production Docker installs include it so the media worker, description worker, and search indexer can start.
- **The Next.js runtime image includes `config.json`.** The Docker build copies the config into the runtime working directory, where `lib/config/config.ts` can read it.
- **The Docker healthcheck endpoint exists.** `GET /api/health` returns an `ok` status from the Node runtime.
- **The home page mounts `PhotoAlbumShell` again.** The `section` and `folder` query parameters select the active collection and folder, so navigation links resolve to the album UI.
- **Docker image verification is blocked locally.** Alpine package-index requests and Corepack's Yarn download fail TLS certificate verification in the current Docker build environment.

## High: data integrity and scale

- **Kvrocks folder listings have no TTL.** This is acceptable for the mostly read-only source archive; expiration is not needed just to keep stable entries fresh. Recursive folder scans provide an explicit refresh and reject an unexpectedly empty root when it has a cached listing. They do not delete orphan blobs or metadata. Separate remaining concerns are that keys are `section.name + path`, so duplicate names or `:` in a name collide across sections, and only `ctime` round-trips (mtime-derived dates shift).
- **Directory-blob metadata is a race.** `writeStoredMetaForFile()` reads the folder's whole `meta.json`/KV blob, mutates one key, rewrites it — with worker concurrency 2. Two jobs in the same folder silently lose updates, and indexing *n* files in a folder costs O(n²) full-blob writes.
- **Occasional source deletions need conservative reconciliation.** Stale thumbnail and metadata entries can remain in Kvrocks after a file is removed. Add a per-section cleanup only after a complete successful scan confirms the source is absent; first verify the configured NAS root is mounted, exists, and is readable. If a root is unavailable, enumeration fails, or the result is suspiciously empty, skip deletion for that section. Never interpret a failed scan as an empty library or flush/expire the whole Kvrocks database. Typesense reindexing already prunes documents per section.
- **Search silently returns empty** when `TYPESENSE_*` is unset or the index is missing (`searchIndexedLibrary` returns `[]`), while the day-filter path has a local metadata fallback. No error, no hint, capped at 200 groups with no pagination.
- **Ollama has no timeout** (`lib/media/image-description.ts:71`): a hung request occupies a concurrency slot indefinitely; failures are swallowed, so a transient outage leaves descriptions blank until the next full scan re-queues them.

## Medium: hygiene

- 30 files opt out with `@ts-nocheck`; `lib/mysql/`, `lib/pdf/`, most of `lib/utils/` and `lib/api/` are dead ports whose dependencies aren't installed.
- 134 `console.log` calls (including debug noise like `console.log("reading", …)` and `console.log({iFrom})`); no structured logging, no error reporting.
- Unused dependencies: `next-auth`, `globby`, `react-focus-on`. `app/test/meta` hardcodes a NAS path in production.
- No tests, no CI. README contradicts reality (npm vs yarn, `lib/config.ts` paths that moved, "SQLite-backed search"), and `.github/copilot-instructions.md` claims lint is broken.
- `docker compose` sets `NODE_ENV: development` for the Next service while running `next start`.

## Sprint plan

### Sprint 1 — stop the bleeding (days, not weeks)

- [ ] Path containment guard in `joinSectionPath` + reject dot/hidden segments; route tests for `..`, `%2F`, absolute paths. This is defense in depth for the local deployment and a prerequisite to broader exposure.
- [ ] No authentication work is needed for the private, local-only deployment. Revisit access control and PATCH origin protections only if the trust boundary changes.
- [ ] Consider reducing stack/path/connection details in API responses and moving any live Lambda credential to env; these are not current local-deployment blockers.
- [x] Restore `app/page.tsx` to mount `PhotoAlbumShell` with the `section` and `folder` query parameters.
- [x] Fix the runtime: install `tsx` as a production dependency, copy `config.json` into the Next image, and add the `/api/health` route used by the Docker healthcheck.

### Sprint 2 — truth in the index (1–2 weeks)

- [ ] Folder cache: keep long-lived entries for the mostly read-only archive; key on section *path* and store mtime. Use an explicit refresh when needed rather than TTL-based invalidation.
- [ ] Replace directory-blob metadata with per-file keys (`meta:v1:<section>:<path>`) plus a directory index; migrate with a script in the style of `migrate-thumb-keys.ts`.
- [ ] Safe orphan cleanup: reconcile per section after a complete successful scan of an accessible NAS root, deleting only entries confirmed absent. Abort cleanup on mount/access/enumeration errors or suspiciously empty results; never expire or flush the whole Kvrocks database.
- [ ] Ollama: `AbortSignal.timeout`, surface failures to the queue so retries act, cap description length, reindex Typesense after PATCH.
- [ ] Search: fail loudly when Typesense is unconfigured, paginate results, add a "rebuild index" action to the queues dashboard.

### Sprint 3 — make it maintainable

- [ ] Add `node:test` unit tests for path joining, date parsing, key building and meta merge; wire typecheck + lint + test + build into GitHub Actions (`.github/workflows` is empty).
- [ ] Delete or quarantine `lib/{mysql,pdf}` and the legacy `lib/api`/`lib/utils` files into `lib/legacy/` with a README note.
- [ ] Replace `console.log` with a small logger; have `/api/health` report KV/Redis/Typesense/config section reachability.
- [ ] Reconcile README and delete `.github/copilot-instructions.md` (or point it at `AGENTS.md`).

Suggested first PR: the traversal guard, the home page and the runtime fix are small, independent, and together turn this from "cannot run, unsafe" into "runnable and safe enough to test on the LAN".
