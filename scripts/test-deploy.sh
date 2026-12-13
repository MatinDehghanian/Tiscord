#!/usr/bin/env bash
# Exercise installer routing without a Docker daemon, a network connection or root.
set -euo pipefail
cd "$(dirname "$0")/.."
export TISCORD_YES=1
unset GHCR_MIRROR TISCORD_IMAGE TISCORD_WEB_IMAGE
source <(sed '/^main "\$@"/d' install.sh)
trap - ERR
DEPLOY=$(mktemp -d)
trap 'rm -f "$DEPLOY/.env" "$DEPLOY/calls"; rmdir "$DEPLOY"' EXIT

# Test the command users actually run, without installing it or contacting GitHub.
(
  TISCORD_DIR="$DEPLOY"
  mkdir "$DEPLOY/deploy"
  render_cli > "$DEPLOY/tiscord"
  bash -n "$DEPLOY/tiscord"
  git() { echo main; }
  curl() { echo 'echo "$TISCORD_BRANCH/$TISCORD_UPDATE"'; }
  export -f git curl
  [[ $(bash "$DEPLOY/tiscord" update) == main/all ]]
  for scope in both server web all; do
    [[ $(bash "$DEPLOY/tiscord" update "$scope") == "main/$scope" ]]
  done
  rm "$DEPLOY/tiscord"
  rmdir "$DEPLOY/deploy"
)

TISCORD_BRANCH=main
TISCORD_BUILD_LOCAL=0
FRESH=0
printf 'TISCORD_IMAGE=mirror.example/ghcr.io/matindehghanian/tiscord:dev\n' > "$DEPLOY/.env"
configure_images
[[ $(env_get TISCORD_IMAGE) == mirror.example/ghcr.io/matindehghanian/tiscord:main ]]
[[ $(env_get TISCORD_WEB_IMAGE) == mirror.example/ghcr.io/matindehghanian/tiscord-web:main ]]

docker() {
  echo "$*" >> "$DEPLOY/calls"
  [[ "$*" != "compose pull web" ]]
}
curl() {
  if [ "${CHECK_HEALTH:-0}" = 1 ]; then echo "check API" >> "$DEPLOY/calls"; fi
  return 0
}
TISCORD_UPDATE=web
(update_component)
[[ $(cat "$DEPLOY/calls") == $'compose pull web\ncompose build web\ncompose run --rm --no-deps web' ]]

: > "$DEPLOY/calls"
TISCORD_UPDATE=server
(update_component)
[[ $(cat "$DEPLOY/calls") == $'compose pull tiscord\ncompose up -d --no-build --no-deps tiscord' ]]

: > "$DEPLOY/calls"
TISCORD_UPDATE=both
(CHECK_HEALTH=1; update_component)
[[ $(head -n2 "$DEPLOY/calls" | sort) == $'compose pull tiscord\ncompose pull web' ]]
[[ $(tail -n+3 "$DEPLOY/calls") == $'compose build web\ncompose up -d --no-build --no-deps tiscord\ncheck API\ncompose run --rm --no-deps web' ]]

: > "$DEPLOY/calls"
if (curl() { return 1; }; sleep() { :; }; update_component) >/dev/null 2>&1; then exit 1; fi
if grep -q 'compose run' "$DEPLOY/calls"; then exit 1; fi

: > "$DEPLOY/calls"
(TISCORD_BUILD_LOCAL=1; update_component)
[[ $(cat "$DEPLOY/calls") == $'compose build tiscord\ncompose build web\ncompose up -d --no-build --no-deps tiscord\ncompose run --rm --no-deps web' ]]

: > "$DEPLOY/calls"
TISCORD_MODE=http
TISCORD_PORT=8080
(start_stack)
[[ $(grep 'compose build' "$DEPLOY/calls") == 'compose build web' ]]

unset TISCORD_IMAGE TISCORD_WEB_IMAGE
printf 'TISCORD_IMAGE=registry.example/private/api:stable\nTISCORD_WEB_IMAGE=ghcr.io/matindehghanian/tiscord-web:0.3.8\n' > "$DEPLOY/.env"
configure_images
[[ $TISCORD_IMAGE == registry.example/private/api:stable ]]
[[ $TISCORD_WEB_IMAGE == ghcr.io/matindehghanian/tiscord-web:0.3.8 ]]
: > "$DEPLOY/calls"
if (update_component) 2>/dev/null; then exit 1; fi
if grep -Eq 'compose (up|run|build)' "$DEPLOY/calls"; then exit 1; fi
echo "Deployment routing passed"

# Two consecutive publishes and a failed one must leave a complete, readable bundle.
mkdir "$DEPLOY/bundle" "$DEPLOY/web"
publish() { sh apps/ui/publish-web.sh "$DEPLOY/web" "$DEPLOY/bundle"; }
echo first > "$DEPLOY/bundle/index.html"
publish
[[ $(cat "$DEPLOY/web/current/index.html") == first ]]
echo second > "$DEPLOY/bundle/index.html"
publish
[[ $(cat "$DEPLOY/web/current/index.html") == second ]]
: > "$DEPLOY/bundle/index.html"
if publish; then exit 1; fi
[[ $(cat "$DEPLOY/web/current/index.html") == second ]]
echo third > "$DEPLOY/bundle/index.html"
publish
[[ $(cat "$DEPLOY/web/current/index.html") == third ]]
rm "$DEPLOY/web/current" "$DEPLOY/web/"{a,b}/index.html "$DEPLOY/bundle/index.html"
rmdir "$DEPLOY/web/"{a,b} "$DEPLOY/web" "$DEPLOY/bundle"
echo "Web bundle switch passed"
