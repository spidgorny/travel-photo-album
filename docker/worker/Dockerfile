# syntax=docker/dockerfile:1.7

FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=512"

# Install runtime dependencies and pnpm
RUN apt-get update \
&& apt-get install -y --no-install-recommends dumb-init ffmpeg \
&& rm -rf /var/lib/apt/lists/* \
&& npm install -g pnpm@12.26.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
	pnpm install --prod --frozen-lockfile --store-dir /pnpm/store

COPY lib ./lib
COPY scripts ./scripts
COPY config.json ./config.json

# Run as non-root user
RUN groupadd --gid 1001 nodejs && useradd --uid 1001 --gid 1001 --shell /usr/sbin/nologin nodejs
USER nodejs

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD node -e "const c = require('redis').createClient({url: process.env.REDIS_URL || 'redis://localhost:6379'}); c.connect().then(() => c.ping()).then(() => c.disconnect()).catch(() => process.exit(1))" || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["pnpm", "run", "worker:media"]
