#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
swiftc -swift-version 5 -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/pad-swift-cache}" \
  ../../ios/WorkSystemPad/{Loopback,RepositoryDisk,PadSession,PadRegistration,ServerIdentity,PadRepositories,PadCache,DataJournal,PadSockets,PadGateway,GitTransport}.swift \
  WorkspaceHost.swift -o "$1"
