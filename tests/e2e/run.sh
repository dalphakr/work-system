#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
pnpm --filter @work-system/web --fail-if-no-match run build
exec pnpm exec playwright test --config tests/e2e/playwright.config.ts "$@"
