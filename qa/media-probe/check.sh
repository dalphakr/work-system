#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
name=app.work-system.studies.metadata
target="$RUNNER_TEMP/MediaCheck.app"
mkdir -p "$target"
out="$RUNNER_TEMP/metadata"
mkdir -p "$out"
python3 - "$target" <<'PY'
import pathlib,sys,plistlib,wave
root=pathlib.Path(sys.argv[1])
with wave.open(str(root/'silence.wav'),'wb') as f:
    f.setparams((1,2,16000,0,'NONE','not compressed'))
    f.writeframes(bytes(16000*2*7))
(root/'Info.plist').write_bytes(plistlib.dumps(dict(
    CFBundleIdentifier='app.work-system.studies.metadata', CFBundleName='MediaCheck',
    CFBundleVersion='1',CFBundleShortVersionString='1.0', CFBundlePackageType='APPL',
    CFBundleExecutable='MediaCheck',CFBundleSupportedPlatforms=['iPhoneSimulator'],
    UILaunchScreen={}, UIDeviceFamily=[1],
    UIApplicationSceneManifest=dict(UIApplicationSupportsMultipleScenes=False),
    MinimumOSVersion='18.0', LSRequiresIPhoneOS=True,
)))
PY
mkdir -p "$target/dist"
echo '<!doctype html><meta name="viewport" content="width=device-width"><body></body>' > "$target/dist/index.html"
cp passive.js "$target"
afconvert -f m4af -d aac "$target/silence.wav" "$target/silence.m4a"
afconvert -f flac -d flac "$target/silence.wav" "$target/silence.flac"
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun --sdk iphonesimulator swiftc -parse-as-library -target "$(uname -m)-apple-ios18.0-simulator" \
    -swift-version 5 -warnings-as-errors -sdk "$sdk" -o "$target/MediaCheck" Probe.swift ../../original/apps/mobile/ios/WorkSystem/LocalAssets.swift
codesign --force --sign - "$target"
runtime=$(xcrun simctl list runtimes available -j|python3 -c '
import json,sys
runtimes=[r for r in json.load(sys.stdin)["runtimes"] if ".iOS-" in r["identifier"] and r["isAvailable"]]
print(max(runtimes,key=lambda r:tuple(map(int,r["version"].split("."))))["identifier"])')
phone=$(xcrun simctl create "Passive audio metadata" com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro "$runtime")
cleanup() {
    xcrun simctl shutdown "$phone" || true
    xcrun simctl delete "$phone" || true
}
trap cleanup EXIT
xcrun simctl boot "$phone"
xcrun simctl bootstatus "$phone"
xcrun simctl install "$phone" "$target"
xcrun simctl launch "$phone" "$name"
data=$(xcrun simctl get_app_container "$phone" "$name" data)
for _ in {1..95}; do
    if test -f "$data/Documents/failure.txt";then cat "$data/Documents/failure.txt";exit 1;fi
    if test -s "$data/Documents/observations.json";then break;fi
    if test -f "$data/Documents/step.txt";then cp "$data/Documents/step.txt" "$out";fi
    if [ -e "$out/step.txt" ]; then cat "$out/step.txt";echo;fi
    sleep 2
done
cp "$data/Documents/observations.json" "$out"
python3 - "$out/observations.json" <<'PY'
import sys, json
rows=json.load(open(sys.argv[1]))
for row in rows:
    print(row)
    if row['kind']=='webkit':
        for rec in row['result'].values(): assert rec['play']==0 and rec['paused']
long=next(row for row in rows if row['kind']=='webkit' and row['format']=='wav')['result']['large']
assert abs(long['length']-(104857600-44)/16000)<0.01
assert sum(row['kind']=='webkit' for row in rows)==3
PY
