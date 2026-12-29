#!/bin/bash
# Run from a real checkout. Only the test host can replace the device picker
# and GitHub transport with local fixtures. The application cannot opt in.
set -euo pipefail
cd "$(dirname "$0")/../../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/work-system-pad.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
export PAD_TEST_HOST="$work/host"
export PAD_TEST_OUTPUT="${PAD_TEST_OUTPUT:-$PWD/apps/ipad/test-results}"
unset PAD_SIMULATOR_ID
source apps/ipad/scripts/test-editors.sh "$work"
bash apps/ipad/scripts/prepare-client.sh
bash apps/ipad/test/host/build.sh "$PAD_TEST_HOST"
pnpm exec playwright test --config apps/ipad/playwright.config.ts --project=webkit --grep-invert 'the iPad uses the workspace with no desktop runtime' "$@"
