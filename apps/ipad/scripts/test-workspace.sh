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
if [[ -z "${WORK_SYSTEM_REFERENCE_PACKAGES:-}" ]]; then
  # Build from the current commit without changing the developer's catalog.
  git clone --no-checkout --local --quiet -- "$PWD" "$work/reference"
  git -C "$work/reference" update-ref --no-deref HEAD "$(git rev-parse HEAD)"
  pnpm --filter @work-system/server exec tsx "$PWD/ops/package-included-plugins.mjs" "$work/reference" "$(command -v pnpm)"
  export WORK_SYSTEM_REFERENCE_PACKAGES="$work/reference/apps/server/dist/included-plugins"
fi
test -s "$WORK_SYSTEM_REFERENCE_PACKAGES/index.json"
bash apps/ipad/scripts/prepare-client.sh
bash apps/ipad/test/host/build.sh "$PAD_TEST_HOST"
pnpm exec playwright test --config apps/ipad/playwright.config.ts --project=webkit --grep-invert 'the iPad uses the workspace with no desktop runtime' "$@"
