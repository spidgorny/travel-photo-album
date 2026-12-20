# syntax=docker/dockerfile:1.7

# Build stage
FROM node:24-bookworm-slim AS builder

WORKDIR /app
ENV NODE_ENV=development

RUN npm install -g pnpm@12.26.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
	pnpm install --frozen-lockfile --store-dir /pnpm/store

COPY . .

# Type checking and linting (dev-only)
RUN pnpm run typecheck && pnpm run lint

# Build Next.js application
ENV NODE_ENV=production
RUN pnpm run build

# Runtime stage
FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=512"

# Install dumb-init for proper signal handling and pnpm
RUN apt-get update \
&& apt-get install -y --no-install-recommends dumb-init \
&& rm -rf /var/lib/apt/lists/* \
&& npm install -g pnpm@12.26.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
	pnpm install --prod --frozen-lockfile --store-dir /pnpm/store

COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/config.json ./config.json
COPY --from=builder /app/README.md ./README.md
COPY --from=builder /app/docs/data-flow.svg ./docs/data-flow.svg
COPY --from=builder /app/next.config.ts ./next.config.ts

# Run as non-root user
RUN groupadd --gid 1001 nodejs && useradd --uid 1001 --gid 1001 --shell /usr/sbin/nologin nextjs \
&& mkdir -p /app/upload-staging && chown -R nextjs:nodejs /app/upload-staging
USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
	CMD node -e "const req = require('http').get('http://127.0.0.1:3000/api/health', (r) => { r.resume(); process.exit(r.statusCode === 200 ? 0 : 1); }); req.on('error', () => process.exit(1));" || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["pnpm", "start"]
