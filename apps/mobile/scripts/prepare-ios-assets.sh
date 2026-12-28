#!/bin/bash
# A direct Xcode build starts before the JavaScript workspace has been set up.
set -euo pipefail
cd "$SRCROOT/../../.."
assets_ready() {
  local root=apps/mobile/dist
  [[ -s "$root/index.html" && -s "$root/commands.json" && -s "$root/notices.txt" &&
     -d "$root/assets" && -d "$root/pdf/wasm" ]]
}
if assets_ready; then exit 0; fi

# Xcode launched from Finder does not inherit a login shell's PATH.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null; then
  echo "error: Build the mobile client with pnpm --filter @work-system/mobile build before opening Xcode." >&2
  exit 1
fi

manager=$(node -p 'require("./package.json").packageManager')
[[ "$manager" =~ ^pnpm@[0-9]+\.[0-9]+\.[0-9]+$ ]]
run_pnpm() {
  if command -v pnpm >/dev/null; then
    pnpm "$@"
  else
    npm exec --yes --package="$manager" -- pnpm "$@"
  fi
}

# Only bootstrap an empty checkout. Never replace a developer's existing install.
if [[ ! -d node_modules && ! -d apps/mobile/node_modules ]]; then
  run_pnpm --filter '@work-system/mobile...' install --frozen-lockfile --ignore-scripts
fi
run_pnpm --filter @work-system/mobile run build
assets_ready
