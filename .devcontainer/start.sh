#!/bin/bash
# Starts Postfix + Web UI (auto-reload) + config watcher in the foreground.
# Web UI: http://localhost:8080  (password: $WEBUI_PASSWORD, default "devpassword")
# Version shown in the Web UI: "<VERSION>-dev". To test with a custom value put
# APP_VERSION=... in .devcontainer/version.local (git-ignored; see version.local.example).
APP_GIT_COMMIT=$(git -C /workspace rev-parse --short HEAD 2>/dev/null || true)
export APP_GIT_COMMIT
if [[ -f /workspace/.devcontainer/version.local ]]; then
    custom=$(sed -n 's/^APP_VERSION=//p' /workspace/.devcontainer/version.local | head -1 | tr -d "\"' \r")
    [[ -n "$custom" ]] && export APP_VERSION="$custom"
fi
export SUPERVISORD_CONF=/workspace/.devcontainer/supervisord.dev.conf
exec /workspace/entrypoint.sh
