# Copilot instructions

- Use pnpm: `pnpm dev` starts required Docker services and the Next.js app.
- Verify with `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.
  Integration tests require `redis-server` on `PATH`.
- This is a Next.js App Router application. Read the relevant guide in
  `node_modules/next/dist/docs/` before changing Next.js code.
- Read section configuration through `lib/config/config.ts`. Section names are
  the primary API identifiers; numeric indexes remain supported.
- Use the path helpers in `lib/media/files.ts`; preserve API response shapes.
- Metadata uses the v2 Kvrocks DAO by default, or directory files for sections
  with `thumbPath`. Never run v1 and v2 metadata writers together.
- CLI scripts load `lib/system/load-env.ts` first. Media and description work
  is queue-backed; don't import media into a separate asset database.
- `lib/legacy/` contains unused adapters whose dependencies are not installed.
