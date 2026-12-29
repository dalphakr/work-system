#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-ipad-links.XXXXXX")
trap 'rm -f "$work/inbox"; rmdir "$work"' EXIT
swiftc -swift-version 5 -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/ws-pad-modules}" \
  ../../ios/WorkSystemPad/PadRegistration.swift WorkspaceAddressTests.swift -o "$work/inbox"
"$work/inbox"
