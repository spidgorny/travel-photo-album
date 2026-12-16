# AGENTS.md

Self-hosted photo/video browser over existing folders on disk: Next.js 16 (App Router, Turbopack) + BullMQ workers + Kvrocks/Redis/Typesense services. Single package, no monorepo.

## Project goal

Index every media file under the collections listed in `config.json`, enrich it, and serve a fast browsing UI — no import/ingest step, files stay where they are:

1. **Discover** — recursive scan per section (`scripts/warmup-thumbnails.ts`, `scripts/enqueue-collection-scan.ts`) or lazily on first API hit.
2. **Thumbnail** — `sharp`/`ffmpeg` in `lib/media/thumb-store.ts`, written to Kvrocks (`THUMB_KV_*`, preferred) or `section.thumbPath` on disk.
3. **Metadata** — EXIF/GPS/dimensions/dominant colour/pHash in `lib/media/file-meta.ts` + `lib/media/media-worker.ts`; reverse-geocoded city via `scripts/index-geolocation.ts`.
4. **LLM enrichment** — Ollama vision captions mention scene, location cues and notable objects (`lib/media/image-description.ts`, own queue via `yarn worker:description`); face identities come from the Python pipeline. There is no bounding-box object detector — "objects" means caption text.
5. **Search** — descriptions + cities + person names are indexed into Typesense (`lib/search/search-index.ts`, `yarn index:search`).
6. **UI** — folder tree + day gallery + lightbox over these results (`app/_components/`).

Anything that speeds up browsing or enrichment for large archives is in scope; anything requiring a one-time ingestion into an asset database is not.

## Commands

- `yarn` is the package manager (Dockerfiles use `yarn install --frozen-lockfile`). `package-lock.json` is a stale npm leftover — don't run `npm install` or update it; yarn even prints a warning about it.
- `yarn dev` starts and waits for Docker services `typesense`, `kvrocks`, and `redis`; `yarn build` / `yarn start` run the production build and server.
- Verify changes with `yarn typecheck && yarn lint && yarn build` (in that order; `lint` is `eslint .`, Next 16 dropped `next lint`).
- No test runner exists. `test/` holds ad-hoc debug scripts and a `.http` file, not a suite. Nothing in CI gates a change — `.github/` only contains `copilot-instructions.md`.
- `scripts/*.ts` run through `tsx`, declared as a runtime dependency because worker Docker images install production dependencies only.
- `yarn health-check` probes Kvrocks, Redis, Typesense, media mounts and every `config.json` section path; use it first when infra-dependent features look broken.
- Formatting: Prettier with `useTabs: true`. There is no format script; run `yarn prettier --write <paths>`.

## Dependency traps

- `typescript` is pinned to 6.x on purpose: `typescript-eslint` (via `eslint-config-next`) hard-errors on TS 7 and takes `yarn lint` down with it.
- `react-photo-gallery` is required by `app/_components/gallery-one-day.tsx` despite a commit claiming it was unused. `@jsdevtools/readdir-enhanced` is imported by `lib/media/files.ts` and must stay a direct dependency (it is only a transitive dep of `recursive-readdir`, so it is not reliably hoisted). Check imports before pruning `dependencies`.
- `lib/config/config.ts` provides `getConfig()` to read the current `config.json` at request time; CLI scripts using its default export keep a startup snapshot. It resolves, in order: `lib/config/../../config.json`, `lib/config/../config.json`, `process.cwd()/config.json` (the last one is the Docker runtime). The Next Docker image includes the build-time file.
- bullmq 6 removed `"paused"` from `JobType` but the Redis key still exists; `lib/system/queue-info.ts` casts deliberately. Keep the cast.
- Turbopack traces dynamic `fs` paths and will warn (and bloat the output) — the config loader opts out with a `turbopackIgnore` comment. Do the same for intentional runtime-only file reads.

## Layout and entrypoints

- `app/api/**/route.ts` are thin adapters; real logic lives in `lib/media/*` (files, metadata, thumb store, queues). Shared route helpers: `lib/api/api-route.ts` (section lookup, error payloads); the client fetcher lives in `lib/api/http.ts`.
- API URLs are keyed by **section name**, e.g. `/api/dates/<section.name>/<folder>`; `getSectionById()` also accepts a numeric index for backwards compatibility.
- `lib/config/config.ts` is the only place that should read `config.json`. It resolves `dockerPath` on Linux-in-Docker, `macPath` on macOS, else linux/win paths into `section.path`.
- Use `joinSectionPath()` (posix join + Windows UNC remap) and `getFileDate()` (filename `YYYYMMDD` first, then mtime) from `lib/media/files.ts` instead of hand-rolling paths or dates.
- Thumbnails and metadata are lazy and queue-backed: `/api/thumb` and `/api/meta` generate on first hit and enqueue BullMQ jobs; `yarn worker:media` and `yarn worker:description` drain them.
- `scripts/*.ts` must start with `import "../lib/system/load-env.ts";` — that loads `.env` then `.env.local` (overriding). Next loads env itself, so route/components code does not need it.
- Python face-indexing is a separate pipeline: `uv sync`, then `uv run python scripts/index-faces.py --section <n> --people-file ./people.json`. It writes to Kvrocks; the app only reads `personNames`.
- Docker services (`docker compose up -d typesense kvrocks redis media-worker description-worker search-indexer`): Kvrocks `:6666` for thumbnails/cache, Redis `:6379` for BullMQ, Typesense `:8108` for search. Media is mounted via `MEDIA_ROOT_HOST_PATH`.

## Known state (verify before trusting)

- `app/page.tsx` is a stub ("Welcome to the Home Page"). The real UI, `app/_components/photo-album-shell.tsx`, is currently mounted nowhere — don't assume the home route renders the album.
- `lib/mysql/`, `lib/pdf/`, `lib/api/{api,auth-check,general-api-endpoint}.ts` and most of `lib/utils/` are legacy `@ts-nocheck` imports whose deps are not installed. They are effectively dead; don't wire them up or "fix" their types.
- API payload shapes are a contract the client reads directly (`{ files }`, `{ dates }`, `COMPUTED.Width`, `COMPUTED.Height`). Change producer and consumer together.
- `next-env.d.ts` is generated by Next; `next dev` and `next build` rewrite it (route-types import flips between `.next/dev/types` and `.next/types`). Don't hand-edit or treat that churn as a meaningful diff.
- `.github/copilot-instructions.md` overlaps with this file but is stale in places (it claims lint/eslint config is broken). Trust the commands above.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
