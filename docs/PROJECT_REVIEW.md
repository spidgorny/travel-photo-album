# Project review — travel-photo-album

Date: 2026-12-16
Baseline: `f64dc90` (dependencies updated, config loader fixed). `yarn typecheck`, `yarn lint` (1 pre-existing warning) and `yarn build` are green; `next start` smoke-tested.

## Verdict

The **library layer** largely delivers the stated goals. The **product** does not: the home UI is unreachable, the Docker deployment can't boot its workers, and the HTTP surface has a verified arbitrary-file-read hole. It's an engine with the dashboard disconnected and the doors unlocked.

| Goal | State |
| --- | --- |
| Index files on disk | ✅ scan + lazy paths work; listing cache never refreshes (see below) |
| Extract metadata | ✅ EXIF/GPS/dims/colour/pHash/city; directory-blob storage doesn't scale or protect concurrent writes |
| LLM object detection | ⚠️ one-sentence caption via Ollama, no structured objects, no timeout, failures silently swallowed |
| Thumbnails in Kvrocks | ✅ with disk `thumbPath` fallback; KV/disk/queue all optional and degrade gracefully |
| Quick UI for images/folders | ❌ `app/page.tsx` is a stub and every link points at it |

What already works well: queue jobs use `attempts: 3` with backoff and `jobId` dedupe, and the worker skips already-done steps; Typesense indexing deletes per-section documents before re-importing, so deletions are handled (hourly); `/api/dates` paginates and can serve from Kvrocks without touching the NAS; `scripts/health-check.ts` covers the whole service graph.

## Critical: security

**Unauthenticated arbitrary file read — confirmed live, not theoretical.** Against a production build:

```
GET /api/photo/volumes-photo-new/..%2F..%2F..%2F..%2F..%2F..%2Fetc%2Fpasswd
→ 200, 9350 bytes, contents of /etc/passwd
```

`joinSectionPath()` (`lib/media/files.ts:16`) does `path.posix.join()` with no containment check, and Next decodes `%2F` inside catch-all segments. The same primitive reaches `/api/thumb` (sharp/ffmpeg on host files, writes outside `thumbPath`), `/api/meta` (reads, and its **PATCH writes** `meta.json` anywhere), `/api/files` and `/api/folder-info` (directory listing).

Fix pattern: resolve, then reject unless `path.relative(root, resolved)` is non-empty, does not start with `..`, and is not absolute; reject dot-segments and hidden segments; allowlist media extensions.

Everything else in that blast radius, in order:

1. **No auth anywhere.** No `middleware.ts`, no NextAuth handler, `next-auth` unused, `lib/api/auth-check.ts` only imported by dead code. `PATCH /api/meta/[...path]` (`app/api/meta/[...path]/route.ts:130`) lets any caller rewrite descriptions, unbounded length, no CSRF/origin check, and it does not reindex Typesense.
2. **Unauthenticated GETs do expensive work.** `/api/thumb` generates thumbnails synchronously *and enqueues LLM jobs*; `/api/meta` runs sharp/EXIF/pHash; `variant=w999999` is unvalidated and becomes part of the KV key, so it is a free KV-growth + CPU amplification primitive. That is a DoS/cost vector on a NAS box.
3. **Leaks.** `jsonError()` returns full stack traces everywhere (`lib/api/api-route.ts:64`); `/api/photo` errors include the section config and resolved path; `/api/files` and `/api/filesByDate` successes return every configured host path; `/api/queue-info` and `/api/storage-info` return Redis/Kvrocks connection URLs (passwords included in real deployments); `app/queues/page.tsx` serializes all section paths into a client component. `lib/config/config.ts:28-37` still carries a hardcoded Lambda token.
4. **Private media cached as `public`** with `Expires: +30 days` on day listings, and an unquoted ETag in `/api/files`. Reverse proxies/CDNs may store intimate photos and GPS data; edits stay stale for a month.
5. **`.env` is baked into images.** `.dockerignore` does not exclude `.env`/`.env.local`, and `docker/description-worker/Dockerfile` does `COPY . .`.

## Critical: it doesn't run

- **`tsx` is declared nowhere** (`yarn why tsx` → no match, zero hits in `yarn.lock`), but every script runs through it. On a clean machine `yarn worker:media`, `yarn index:*`, `yarn warmup:*`, `yarn queue:*`, `yarn health-check` all fail — they only work on the author's machine because of a global Homebrew install. Consequently the `media-worker`, `description-worker` and `search-indexer` containers exit immediately (`tsx: not found`).
- **`nextjs` container can't read config.** The runtime stage copies only `.next`, `public` and `next.config.ts`; compose only syncs `config.json` under `develop.watch`. `config.ts` reads it at import time → every route 500s.
- **`nextjs` HEALTHCHECK calls `/api/health`, which doesn't exist.**
- **Home page is a stub.** Commit `9d677dc` (aider/qwen) replaced the real page with "Welcome to the Home Page"; `PhotoAlbumShell` is now mounted nowhere. `buildHomeHref()` still points everything at `/`, so the folder tree, day links and search results all dead-end.

## High: data integrity and scale

- **Folder listings never expire.** `lib/media/folder-store.ts` writes Kvrocks blobs with no TTL, and `getFilteredFiles()` treats KV as authoritative. Add a photo to a folder, reload: it never appears. `REDIS_FOLDER_CACHE_TTL_SECONDS` only feeds the dead `lib/system/cache.ts`. Keys are `section.name + path`, so duplicate names or `:` in a name collide across sections, and only `ctime` round-trips (mtime-derived dates shift).
- **Directory-blob metadata is a race.** `writeStoredMetaForFile()` reads the folder's whole `meta.json`/KV blob, mutates one key, rewrites it — with worker concurrency 2. Two jobs in the same folder silently lose updates, and indexing *n* files in a folder costs O(n²) full-blob writes.
- **Nothing is ever deleted.** Remove a photo and its thumbnail, metadata and Typesense document linger (the search reindex does prune per section; thumbs/KV do not). No GC or orphan sweep exists.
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

- [ ] Path containment guard in `joinSectionPath` + reject dot/hidden segments; route tests for `..`, `%2F`, absolute paths.
- [ ] Auth in front of everything: NextAuth handler + `middleware.ts` protecting `/api/**` and the shell, or drop the dependency and bind to LAN behind a reverse proxy — but decide which. CSRF/origin check on PATCH.
- [ ] Strip `stack` from production errors; stop returning `section` objects, `connectionUrl`s and host paths; move the Lambda token to env and rotate it.
- [ ] Restore `app/page.tsx` to mount `PhotoAlbumShell` (the original 30-line page is in `git show 9d677dc^:app/page.tsx`) — one commit makes the whole UI work again.
- [ ] Fix the runtime: add `tsx` to devDependencies (or run scripts with `node --experimental-strip-types`), copy/mount `config.json` into the Next image, add a real `/api/health` (reuse `scripts/health-check.ts` logic), add `.env*` to `.dockerignore`.

### Sprint 2 — truth in the index (1–2 weeks)

- [ ] Folder cache: TTL + content-based invalidation, key on section *path*, store mtime, replace the 30-day `Expires` with short `private` caching.
- [ ] Replace directory-blob metadata with per-file keys (`meta:v1:<section>:<path>`) plus a directory index; migrate with a script in the style of `migrate-thumb-keys.ts`.
- [ ] Orphan GC: sweep thumbs/meta/search documents whose source files no longer exist.
- [ ] Ollama: `AbortSignal.timeout`, surface failures to the queue so retries act, cap description length, reindex Typesense after PATCH.
- [ ] Search: fail loudly when Typesense is unconfigured, paginate results, add a "rebuild index" action to the queues dashboard.

### Sprint 3 — make it maintainable

- [ ] Add `node:test` unit tests for path joining, date parsing, key building and meta merge; wire typecheck + lint + test + build into GitHub Actions (`.github/workflows` is empty).
- [ ] Delete or quarantine `lib/{mysql,pdf}` and the legacy `lib/api`/`lib/utils` files into `lib/legacy/` with a README note.
- [ ] Replace `console.log` with a small logger; have `/api/health` report KV/Redis/Typesense/config section reachability.
- [ ] Reconcile README and delete `.github/copilot-instructions.md` (or point it at `AGENTS.md`).

Suggested first PR: the traversal guard, the home page and the runtime fix are small, independent, and together turn this from "cannot run, unsafe" into "runnable and safe enough to test on the LAN".
