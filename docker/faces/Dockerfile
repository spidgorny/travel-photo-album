# syntax=docker/dockerfile:1.7

FROM node:24-bookworm-slim AS node
FROM ghcr.io/astral-sh/uv:0.11.31 AS uv

FROM python:3.11-slim

WORKDIR /app
ENV PYTHONUNBUFFERED=1
ENV INSIGHTFACE_HOME=/home/nodejs/.insightface
ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV FACE_PYTHON_BIN=/app/.venv/bin/python
ENV PATH="/app/.venv/bin:$PATH"

COPY --from=uv /uv /uvx /bin/

# InsightFace / ONNX Runtime need OpenGL/GLib when opencv-python is pulled in.
RUN apt-get update \
&& apt-get install -y --no-install-recommends dumb-init libgl1 libglib2.0-0 libgomp1 ca-certificates \
&& rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
&& ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
&& npm install -g pnpm@12.26.0

COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,id=uv-cache,target=/root/.cache/uv,sharing=locked \
	uv sync --frozen --no-dev --no-install-project

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
	pnpm install --prod --frozen-lockfile --store-dir /pnpm/store

COPY lib ./lib
COPY scripts ./scripts
COPY config.json ./config.json

# Run as non-root. The model cache volume must be writable by this user.
RUN groupadd --gid 1001 nodejs \
&& useradd --uid 1001 --gid 1001 --shell /usr/sbin/nologin --create-home nodejs \
&& mkdir -p /home/nodejs/.insightface /app/data \
&& chown -R nodejs:nodejs /home/nodejs /app/data
USER nodejs

ENTRYPOINT ["dumb-init", "--"]
CMD ["pnpm", "run", "worker:faces"]
