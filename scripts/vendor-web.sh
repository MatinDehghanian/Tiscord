#!/usr/bin/env sh
# Rebuild apps/web/vendor/livekit-client.js (Apache-2.0) from npm. We vendor it so neither the
# browser nor the desktop app (which can inject input) loads code from a CDN at runtime.
set -eu
VERSION="${1:-2}"
TMP="$(mktemp -d)"
cd "$TMP"
npm init -y >/dev/null
npm i "livekit-client@$VERSION" esbuild@0.25 >/dev/null
echo 'export * from "livekit-client";' > entry.js
npx esbuild entry.js --bundle --format=esm --minify --target=es2022 --outfile=livekit-client.js
cp livekit-client.js "$OLDPWD/apps/web/vendor/livekit-client.js"
echo "vendored livekit-client $(npm ls livekit-client --json | grep -m1 '"version"')"
