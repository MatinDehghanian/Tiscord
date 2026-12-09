FROM rust:1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY apps ./apps
RUN cargo build --release -p tiscord-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/tiscord-server /usr/local/bin/tiscord-server
COPY apps/web /srv/web
ENV TISCORD_WEB_DIR=/srv/web
EXPOSE 8080
CMD ["tiscord-server"]
