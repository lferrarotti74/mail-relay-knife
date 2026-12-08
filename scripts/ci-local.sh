#!/bin/bash
# Runs the same checks as .github/workflows/ci.yml on your machine. Nothing leaves it.
#   scripts/ci-local.sh            all checks
#   SKIP_DOCKER=1 scripts/ci-local.sh   skip the image build + smoke test
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
failed=0
step() { echo; echo "=================== $*"; }
run() { "$@" || { echo "!! FAILED: $*"; failed=1; }; }

# Work on a clean copy of src/ (no node_modules): same as CI, and it never touches the
# working tree (whose node_modules may be root-owned when created by the dev container).
WORK=$(mktemp -d)
# shellcheck disable=SC2317,SC2329  # invoked via trap
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT
mkdir -p "$WORK/src"
tar -C src --exclude=node_modules -cf - . | tar -C "$WORK/src" -xf -
cp VERSION "$WORK/VERSION"   # tests check that the version files agree
cp -r env "$WORK/env"
cp sonar-project.properties "$WORK/"

step "Unit/integration tests (node --test)"
run npm --prefix "$WORK/src" ci --ignore-scripts --no-audit --no-fund --silent
run npm --prefix "$WORK/src" test --silent

step "Dependency audit (production)"
run npm --prefix "$WORK/src" audit --omit=dev --registry=https://registry.npmjs.org

step "ShellCheck"
if command -v shellcheck >/dev/null; then
    run shellcheck entrypoint.sh src/config-watcher.sh test_relay.sh scripts/*.sh .devcontainer/*.sh
else
    echo "shellcheck not installed - skipped"
fi

if [[ "${SKIP_DOCKER:-0}" != "1" ]]; then
    step "Docker build + smoke test"
    run scripts/smoke-test.sh
fi

echo
if [[ "$failed" = 0 ]]; then
    echo "ALL CHECKS PASSED"
else
    echo "SOME CHECKS FAILED"
    exit 1
fi
