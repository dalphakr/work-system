#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-loopback.XXXXXX")
trap 'rm -f "$work/loopback-tests" "$work/request-tests"; rmdir "$work"' EXIT
cache="${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/ws-loopback-modules}"
swiftc -swift-version 5 -strict-concurrency=complete -warnings-as-errors -module-cache-path "$cache" \
    ../../ios/WorkSystemPad/Loopback.swift LoopbackTests.swift -o "$work/loopback-tests"
"$work/loopback-tests"
bash ../host/build.sh "$work/request-tests" --requests
"$work/request-tests"
