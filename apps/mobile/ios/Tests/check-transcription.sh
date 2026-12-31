#!/bin/bash
# macOS host checks. Neither test opens a device or asks for permission.
set -euo pipefail
cd "$(dirname "$0")/.."
node --test Tests/RoomBridgeTests.mjs
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-room.XXXXXXXX")
trap 'rm -f "$work/audio" "$work/bridge" "$work/vault"; rmdir "$work"' EXIT
flags=(-swift-version 5 -j 1 -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/ws-phone-swift}")
swiftc "${flags[@]}" WorkSystem/RoomVault.swift Tests/RoomVaultTests.swift -o "$work/vault"
"$work/vault"
swiftc "${flags[@]}" WorkSystem/RoomAudio.swift Tests/RoomAudioTests.swift -o "$work/audio"
"$work/audio"
swiftc "${flags[@]}" WorkSystem/{RoomAudio,RoomTranscription,RoomVault}.swift \
    ../../desktop/src-tauri/native/WorkSystemSpeech.swift Tests/RoomBridgeTests.swift -o "$work/bridge"
"$work/bridge" "$@"
