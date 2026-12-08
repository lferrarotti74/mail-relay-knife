#!/bin/bash
# Set the project version everywhere it is stored: VERSION (source of truth),
# env/version.env, sonar-project.properties, src/package.json and src/package-lock.json. Does not commit or tag.
#   scripts/bump-version.sh 0.2.0
set -euo pipefail
cd "$(dirname "$0")/.." || exit 1

new="${1:-}"
if ! [[ "$new" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
    echo "Usage: $0 MAJOR.MINOR.PATCH[-prerelease]   (e.g. 0.2.0 or 1.0.0-rc.1)" >&2
    exit 1
fi
command -v npm >/dev/null || { echo "npm is required (run this inside the Dev Container)" >&2; exit 1; }

old=$(tr -d '[:space:]' < VERSION)
printf '%s\n' "$new" > VERSION
# Read by the build workflow to tag the image
sed -i "s/^APP_VERSION=.*/APP_VERSION=$new/" env/version.env
sed -i "s/^sonar\.projectVersion=.*/sonar.projectVersion=$new/" sonar-project.properties
# --no-git-tag-version: only edit package.json + package-lock.json; tagging is a manual release step
(cd src && npm version "$new" --no-git-tag-version --allow-same-version >/dev/null)

echo "Version: $old -> $new"
echo "Next: review 'git diff', commit (chore: release v$new) and tag with: git tag -a v$new -m \"Release v$new\""
