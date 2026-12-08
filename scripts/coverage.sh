#!/bin/bash
# Run the tests with coverage and write coverage/lcov.info (paths relative to the repository root,
# as SonarQube Cloud expects). Needs the dependencies installed: npm ci --prefix src
set -euo pipefail
cd "$(dirname "$0")/.." || exit 1
mkdir -p coverage
node --test --experimental-test-coverage \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=lcov --test-reporter-destination=coverage/lcov.info \
    src/test/*.test.js
