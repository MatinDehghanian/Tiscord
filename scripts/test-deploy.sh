#!/usr/bin/env bash
# Exercise installer routing without a Docker daemon, a network connection or root.
set -euo pipefail
cd "$(dirname "$0")/.."
export TISCORD_YES=1
unset GHCR_MIRROR TISCORD_IMAGE TISCORD_WEB_IMAGE TISCORD_ROLE TISCORD_PRIMARY_URL TISCORD_UPDATE LIVEKIT_DOMAIN TISCORD_MODE
unset TISCORD_NODE_NAME TISCORD_NODE_REGION TISCORD_NODE_COUNTRY TISCORD_DOMAIN TISCORD_ADMIN_USER TISCORD_ADMIN_PASS
bash -n install.sh
source <(sed '/^main "\$@"/d' install.sh)
trap - ERR
DEPLOY=$(mktemp -d)
trap 'rm -f "$DEPLOY/.env" "$DEPLOY/calls"; rmdir "$DEPLOY"' EXIT

# Exercise fresh installs and upgrades in an isolated checkout with no system writes.
(
  TISCORD_DIR="$DEPLOY"
  DEPLOY="$TISCORD_DIR/deploy"
  mkdir "$DEPLOY"
  preflight() { echo preflight >> "$DEPLOY/calls"; }
  install_base() { :; }
  ensure_swap() { echo swap >> "$DEPLOY/calls"; }
  install_docker() { :; }
  fetch_code() { :; }
  install_cli() { render_cli > "$DEPLOY/tiscord"; }
  check_ports() { EXTERNAL_PROXY=0; }
  open_firewall() { :; }
  public_ip() { echo 192.0.2.1; }
  resolve_ip() { echo 192.0.2.1; }
  docker() {
    echo "${COMPOSE_FILE:-default} $*" >> "$DEPLOY/calls"
    if [[ "$*" = "compose ps --status running --services" ]]; then echo livekit; fi
  }
  curl() { echo "curl $*" >> "$DEPLOY/calls"; }
  [[ $(main --plan) == *"Hybrid Node (planned)"* ]]
  for role in replica hybrid unknown; do
    if (TISCORD_ROLE=$role; main) >/dev/null 2>&1; then exit 1; fi
  done
  TISCORD_PRIMARY_URL=https://chat.example.com/
  LIVEKIT_DOMAIN=lk.example.com
  for bad in http://chat.example.com https://user@chat.example.com https://chat.example.com/path https://lk.example.com; do
    if (TISCORD_ROLE=edge; TISCORD_PRIMARY_URL=$bad; main) >/dev/null 2>&1; then exit 1; fi
  done
  [[ ! -e "$DEPLOY/calls" && ! -e "$DEPLOY/.env" ]]
  (ask() { echo 4; }; main) > "$DEPLOY/output"
  [[ $(env_get TISCORD_ROLE) = edge && $(env_get LIVEKIT_URL) = wss://lk.example.com ]]
  [[ $(stat -c %a "$DEPLOY/.env") = 600 && $(stat -c %a "$DEPLOY/livekit.generated.yaml") = 600 ]]
  grep -Fq 'https://chat.example.com/api/livekit/webhook' "$DEPLOY/livekit.generated.yaml"
  grep -Fxq 'docker-compose.edge.yml compose pull' "$DEPLOY/calls"
  grep -Fxq 'docker-compose.edge.yml compose up -d --no-build --force-recreate' "$DEPLOY/calls"
  if grep -Eq 'TISCORD_(ADMIN|JWT|IMAGE)|swap|8080|api/node/info|build (web|tiscord)' "$DEPLOY/.env" "$DEPLOY/calls"; then exit 1; fi
  secret="$(env_get LIVEKIT_API_SECRET)"
  [[ -n "$secret" ]]
  bash "$DEPLOY/tiscord" node >> "$DEPLOY/output"
  if grep -Fq "$secret" "$DEPLOY/output"; then exit 1; fi
  export -f docker
  export DEPLOY
  bash "$DEPLOY/tiscord" restart
  grep -Fxq 'docker-compose.edge.yml compose up -d --force-recreate' "$DEPLOY/calls"
  if bash "$DEPLOY/tiscord" backup 2>/dev/null; then exit 1; fi
  if bash "$DEPLOY/tiscord" update web 2>/dev/null; then exit 1; fi
  if (TISCORD_UPDATE=both; main) >/dev/null 2>&1; then exit 1; fi
  if (TISCORD_ROLE=primary; main) >/dev/null 2>&1; then exit 1; fi
  (unset LIVEKIT_DOMAIN TISCORD_PRIMARY_URL; main) >/dev/null
  [[ $(env_get LIVEKIT_API_SECRET) = "$secret" ]]
  rm "$DEPLOY/.env"
  if (main) >/dev/null 2>&1; then exit 1; fi
  if bash "$DEPLOY/tiscord" restart 2>/dev/null; then exit 1; fi
  [[ ! -e "$DEPLOY/.env" ]]
  rm "$DEPLOY/livekit.generated.yaml"
  TISCORD_DOMAIN=chat.example.com
  TISCORD_NODE_COUNTRY=DE
  TISCORD_NODE_REGION=Frankfurt
  TISCORD_NODE_NAME="Germany Server"
  (main) >/dev/null
  [[ $(env_get TISCORD_ROLE) = standalone && $(env_get TISCORD_NODE_NAME) = "Germany Server" ]]
  secret="$(env_get TISCORD_JWT_SECRET)"
  [[ -n "$secret" ]]
  sed -i '/^TISCORD_ROLE=/d' "$DEPLOY/.env"
  if (TISCORD_ROLE=edge; main) >/dev/null 2>&1; then exit 1; fi
  (main) >/dev/null
  [[ $(env_get TISCORD_ROLE) = standalone ]]
  (TISCORD_ROLE=primary; main) >/dev/null
  [[ $(env_get TISCORD_ROLE) = primary && $(env_get TISCORD_JWT_SECRET) = "$secret" ]]
  grep -Fq 'http://127.0.0.1:8080/api/livekit/webhook' "$DEPLOY/livekit.generated.yaml"
  rm "$DEPLOY/"{.env,output,calls,tiscord,livekit.generated.yaml,docker-compose.override.yml}
  rmdir "$DEPLOY"
  echo "Deployment roles passed"
)

# Test the command users actually run, without installing it or contacting GitHub.
(
  TISCORD_DIR="$DEPLOY"
  TISCORD_ROLE=standalone
  mkdir "$DEPLOY/deploy"
  # Simulate an older, shorter tiscord CLI replacing itself via install_cli.
  cat > "$DEPLOY/tiscord" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-help}" in
  update) install_cli "$0" >/dev/null ;;
esac
EOF
  old_inode="$(stat -c %i "$DEPLOY/tiscord")"
  ok() { :; }
  export TISCORD_DIR TISCORD_ROLE
  export -f install_cli render_cli ok die
  bash "$DEPLOY/tiscord" update
  new_inode="$(stat -c %i "$DEPLOY/tiscord")"
  [[ "$old_inode" != "$new_inode" ]]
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
