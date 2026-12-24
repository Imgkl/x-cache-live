# syntax=docker/dockerfile:1
# X-Cache Live: Node 24 + Hono + better-sqlite3. Released for amd64 and arm64 by .github/workflows/release.yaml.
FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json ./web/
RUN npm ci && npm --prefix web ci
COPY . .
RUN npm --prefix web run build && npm run build:server && npm prune --omit=dev \
 && node -e "require('better-sqlite3')(':memory:').prepare('select 1').get(); require('sharp')" \
 && echo "native modules OK for $(uname -m)"

FROM node:24-bookworm-slim
# the release tag, shown by /api/health and to MCP clients
ARG VERSION=dev
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data APP_VERSION=$VERSION
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
COPY config ./config
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=60s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
