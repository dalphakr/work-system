#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
entry=WorkspaceHost.swift
if [[ "${2:-}" == "--requests" ]]; then entry=RequestTests.swift; fi
swiftc -swift-version 5 -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/pad-swift-cache}" \
  ../../ios/WorkSystemPad/{Loopback,RepositoryDisk,PadSession,PadRegistration,ServerIdentity,PadRepositories,PadCache,DataJournal,PadSockets,PadGateway,GitTransport}.swift \
  "$entry" -o "$1"
