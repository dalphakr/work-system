#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-ipad-disk.XXXXXX")
trap 'rm -rf "$work"' EXIT
cache="${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/ws-ipad-disk-modules}"
swiftc -swift-version 5 -strict-concurrency=complete -warnings-as-errors -module-cache-path "$cache" \
    ../../ios/WorkSystemPad/RepositoryDisk.swift RepositoryDiskTests.swift -o "$work/disk-tests"
cd "$work"
# The Git fixture has no remote, credentials, hooks, or access to inherited Git settings.
env -i PATH="$PATH" HOME="$work" TMPDIR="$work/" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    GIT_TERMINAL_PROMPT=0 "$work/disk-tests"
