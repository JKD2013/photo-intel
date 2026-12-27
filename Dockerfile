# One image, two roles (see compose.yaml): the public web tier and the
# isolated worker. Runs as an unprivileged user in both.
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends perl curl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json exiftool.lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY scripts ./scripts
RUN npm run setup && find vendor/exiftool -mindepth 1 -maxdepth 1 ! -name exiftool ! -name lib -exec rm -rf {} +

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends perl util-linux && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/vendor ./vendor
COPY package.json exiftool.lock.json ./
COPY shared ./shared
COPY worker ./worker
COPY web ./web
COPY public ./public
RUN mkdir /run/photo-intel && chown node:node /run/photo-intel
USER node
ENV NODE_ENV=production PHOTO_INTEL_SOCKET=/run/photo-intel/worker.sock
CMD ["node", "web/server.js"]
