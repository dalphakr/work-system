#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-notice.XXXXXX")
trap 'rm -f "$work/notice-tests"; rmdir "$work"' EXIT
if [[ "${1:-}" == "--debug" ]]; then set -- -D DEBUG; else set --; fi
swiftc -swift-version 5 -warnings-as-errors "$@" -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/pad-swift-cache}" \
  ../../ios/WorkSystemPad/{PadController,BackgroundNotices,RemoteNotices,Loopback,RepositoryDisk,PadSession,PadRegistration,ServerIdentity,PadRepositories,PadCache,DataJournal,PadSockets,PadGateway,GitTransport}.swift \
  ../../../mobile/ios/WorkSystem/{RoomAudio,RoomTranscription,RoomVault}.swift \
  ../../../desktop/src-tauri/native/WorkSystemSpeech.swift \
  NoticeTests.swift RemoteNoticeTests.swift DocumentTests.swift -o "$work/notice-tests"
"$work/notice-tests"
