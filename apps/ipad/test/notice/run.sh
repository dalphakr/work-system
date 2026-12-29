#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-notice.XXXXXX")
trap 'rm -f "$work/notice-tests"; rmdir "$work"' EXIT
swiftc -swift-version 5 -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/pad-swift-cache}" \
  ../../ios/WorkSystemPad/{BackgroundNotices,Loopback,RepositoryDisk,PadSession,PadRegistration,ServerIdentity,PadRepositories,PadCache,DataJournal,PadSockets,PadGateway,GitTransport}.swift \
  NoticeTests.swift -o "$work/notice-tests"
"$work/notice-tests"
