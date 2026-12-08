#!/bin/bash
# Runs once after the dev container is created (as root).
# Links /app -> workspace sources so every edit is live, and installs npm deps.
set -e
WS=/workspace
cd "$WS/src" && npm ci --ignore-scripts --no-audit --no-fund

mkdir -p /app/config
for src in "$WS"/src/*.js "$WS"/src/config-watcher.sh "$WS"/src/public "$WS"/src/protected "$WS"/src/node_modules "$WS"/src/package.json; do
    ln -sfn "$src" "/app/$(basename "$src")"
done
ln -sfn "$WS/VERSION" /app/VERSION
git config --global --add safe.directory "$WS"
echo "Dev container ready. Start the full stack with:  .devcontainer/start.sh"
