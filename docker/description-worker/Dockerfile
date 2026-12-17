# syntax=docker/dockerfile:1.7

FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update \
&& apt-get install -y --no-install-recommends curl zstd ca-certificates \
&& rm -rf /var/lib/apt/lists/* \
&& npm install -g pnpm@12.26.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
	pnpm install --prod --frozen-lockfile --store-dir /pnpm/store

COPY . .
COPY docker/description-worker/entrypoint.sh /usr/local/bin/description-worker-entrypoint
RUN chmod +x /usr/local/bin/description-worker-entrypoint

CMD ["description-worker-entrypoint"]
