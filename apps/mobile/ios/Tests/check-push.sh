#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-phone-push.XXXXXXXX")
trap 'rm -f "$work/push-tests"; rmdir "$work"' EXIT
swiftc -frontend -parse WorkSystem/*.swift WorkSystemUITests/*.swift
plutil -lint WorkSystem.xcodeproj/project.pbxproj WorkSystem/*.entitlements
python3 -B - <<'PY'
import json
from pathlib import Path
import plistlib
import subprocess

project = json.loads(subprocess.check_output([
    "plutil", "-convert", "json", "-o", "-", "WorkSystem.xcodeproj/project.pbxproj"
]))
objects = project["objects"]
root = objects[project["rootObject"]]
target_id, = [ref for ref in root["targets"] if objects[ref]["name"] == "WorkSystem"]
target = objects[target_id]
capabilities = root["attributes"]["TargetAttributes"][target_id]["SystemCapabilities"]
assert str(capabilities["com.apple.Push"]["enabled"]) == "1"
sources, = [objects[ref] for ref in target["buildPhases"] if objects[ref]["isa"] == "PBXSourcesBuildPhase"]
compiled = [objects[objects[ref]["fileRef"]]["path"] for ref in sources["files"]]
expected = [p.name for p in Path("WorkSystem").glob("*.swift")]
expected.append("../../../desktop/src-tauri/native/WorkSystemSpeech.swift")
assert sorted(compiled) == sorted(expected)
assert all((Path("WorkSystem") / name).is_file() for name in compiled)
for ref in objects[root["buildConfigurationList"]]["buildConfigurations"]:
    config = objects[ref]
    debug = "DEBUG" in config["buildSettings"].get("SWIFT_ACTIVE_COMPILATION_CONDITIONS", "").split()
    assert debug == (config["name"] == "Debug")
environments = {}
for ref in objects[target["buildConfigurationList"]]["buildConfigurations"]:
    config = objects[ref]
    plist = Path(config["buildSettings"]["CODE_SIGN_ENTITLEMENTS"])
    environments[config["name"]] = plistlib.loads(plist.read_bytes())["aps-environment"]
assert environments == {"Debug": "development", "Release": "production"}
PY

for version in 5 6; do
    flags=()
    if [[ "$version" = 5 ]]; then flags+=(-D DEBUG); fi
    swiftc -swift-version "$version" -j 1 -strict-concurrency=complete -warnings-as-errors \
        -module-cache-path "${SWIFT_MODULECACHE_PATH:-${TMPDIR:-/tmp}/ws-phone-swift}" \
        ${flags[@]+"${flags[@]}"} WorkSystem/{WorkspaceSession,ApplePush,PhonePush,PushWire}.swift \
        Tests/PhonePushTests.swift -o "$work/push-tests"
    "$work/push-tests"
done
