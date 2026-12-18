#!/bin/sh
# Stage the full bundle before switching the directory served by the running API.
set -eu
cd "${1:-/srv/web}"
bundle="${2:-/opt/tiscord-web}"
test -s "$bundle/index.html"
slot=a
if [ "$(readlink current || true)" = a ]; then slot=b; fi
rm -rf "$slot"
cp -R "$bundle" "$slot"
test -s "$slot/index.html"
ln -sfn "$slot" next
mv -Tf next current 2>/dev/null || { rm -f next; ln -sfn "$slot" current; }
