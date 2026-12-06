#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(dirname -- "${BASH_SOURCE[0]}")/.."

node --check "$PROJECT_ROOT/app.js"
node --check "$PROJECT_ROOT/sw.js"
node --test "$PROJECT_ROOT/app.test.js"
