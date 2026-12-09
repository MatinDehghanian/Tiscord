FROM node:22-bookworm-slim AS ui
WORKDIR /ui
COPY apps/ui/package.json apps/ui/package-lock.json ./
RUN npm ci
COPY apps/ui ./
RUN npm run build

FROM rust:1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY apps/desktop/src-tauri/Cargo.toml ./apps/desktop/src-tauri/Cargo.toml
# the desktop crate is a workspace member; the server image only needs its manifest to exist
RUN mkdir -p apps/desktop/src-tauri/src && echo "fn main(){}" > apps/desktop/src-tauri/src/main.rs && echo "" > apps/desktop/src-tauri/src/lib.rs && echo "fn main(){}" > apps/desktop/src-tauri/build.rs
RUN cargo build --release -p tiscord-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/tiscord-server /usr/local/bin/tiscord-server
COPY --from=ui /ui/dist /srv/web
ENV TISCORD_WEB_DIR=/srv/web
EXPOSE 8080
CMD ["tiscord-server"]
