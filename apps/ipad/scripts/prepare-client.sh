#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
if [ "${WORK_SYSTEM_IPAD_PREBUILT:-0}" = "1" ]; then
  test -s apps/ipad/dist/index.html
  exit 0
fi
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
pad_pnpm() {
  if command -v pnpm >/dev/null; then pnpm "$@"
  else
    local manager
    manager=$(node -p "require('./package.json').packageManager")
    npm exec --yes --package="$manager" -- pnpm "$@"
  fi
}
if [[ ! -d node_modules && ! -d apps/web/node_modules ]]; then
  pad_pnpm --filter '@work-system/web...' install --ignore-scripts --frozen-lockfile
fi
web() { pad_pnpm --filter @work-system/web exec vite build --mode ipad "$@"; }
web --config vite.embed.config.mjs
web --config vite.document-preview.config.mjs
web --outDir ../ipad/dist --emptyOutDir
mkdir -p apps/ipad/dist/Legal
cp LICENSE NOTICE THIRD_PARTY_NOTICES.md apps/ipad/dist/Legal/
cp licenses/npm/notices.txt apps/ipad/dist/Legal/
test -s apps/ipad/dist/index.html
