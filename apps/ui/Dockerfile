FROM node:22-bookworm-slim AS build
WORKDIR /ui
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
COPY sonora-wasm/sonora.wasm ./sonora-wasm/sonora.wasm
RUN npm run build

FROM debian:bookworm-slim
COPY --from=build /ui/dist /opt/tiscord-web
COPY publish-web.sh /usr/local/bin/publish-web
ENTRYPOINT ["sh", "/usr/local/bin/publish-web"]
