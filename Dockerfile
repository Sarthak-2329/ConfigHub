FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app
COPY package*.json ./

FROM base AS build
RUN npm ci --no-fund --no-audit
COPY . .
RUN npm run build

FROM node:24-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS production-base
WORKDIR /app

FROM production-base AS dependencies
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && npm cache clean --force

FROM production-base AS runtime
# The deployed server and migration job use Node directly.
RUN apk upgrade --no-cache busybox busybox-binsh ssl_client libssl3 libcrypto3 zlib \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY package.json ./
ENV NODE_ENV=production
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
COPY deploy/init.mjs ./deploy/init.mjs
USER node
EXPOSE 4000
HEALTHCHECK --interval=5s --timeout=4s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:4000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","dist/server/index.js","--serve-web"]
