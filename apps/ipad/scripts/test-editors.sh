#!/bin/bash
# Source from the repository root. Both installed and WebKit tests must use
# the editor packages built from this exact revision.
if [[ -z "${WORK_SYSTEM_REFERENCE_PACKAGES:-}" ]]; then
  # Build from the current commit without changing the developer's catalog.
  git clone --no-checkout --local --quiet -- "$PWD" "$1/reference"
  git -C "$1/reference" update-ref --no-deref HEAD "$(git rev-parse HEAD)"
  pnpm --filter @work-system/server exec tsx "$PWD/ops/package-included-plugins.mjs" "$1/reference" "$(command -v pnpm)"
  export WORK_SYSTEM_REFERENCE_PACKAGES="$1/reference/apps/server/dist/included-plugins"
fi
test -s "$WORK_SYSTEM_REFERENCE_PACKAGES/index.json"
