#!/bin/bash
# Build both targets and run the iPhone flow against an isolated local server.
set -eo pipefail
cd "$(dirname "$0")/.."
base=$(mktemp -d "$TMPDIR/WorkSystemMobile.XXXXXXXX")
export MOBILE_DERIVED="$base/Derived"
export MOBILE_RESULTS="$base/iPhone.xcresult"
evidence="$base/evidence"
mkdir -p "$evidence"
if [ -n "$MOBILE_ARTIFACTS" ]; then evidence=$MOBILE_ARTIFACTS; mkdir -p "$evidence"; fi
echo "Mobile evidence directory $evidence"
device=""
finish(){
  if [ -d "$MOBILE_RESULTS" ]; then
    xcrun xcresulttool export attachments --path "$MOBILE_RESULTS" --output-path "$evidence/attachments" || true
  fi
  if [ -n "$device" ]; then
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device" || true
  fi
}
trap finish EXIT
xcodebuild -version
runtime=$(xcrun simctl list runtimes available -j | python3 -c '
import json,sys
options=[r for r in json.load(sys.stdin)["runtimes"] if "SimRuntime.iOS-" in r["identifier"] and r["isAvailable"]]
print(max(options, key=lambda r: tuple(int(n) for n in r["version"].split(".")))["identifier"])
')
device=$(xcrun simctl create "Work System QA" com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro "$runtime")
export MOBILE_SIMULATOR_ID="$device"
xcrun simctl boot "$device"
xcodebuild -project ios/WorkSystem.xcodeproj -scheme WorkSystem -configuration Debug \
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$MOBILE_DERIVED" \
  build-for-testing
bundle="$MOBILE_DERIVED/Build/Products/Debug-iphonesimulator/Work System.app"
test -s "$bundle/dist/index.html"
test -s "$bundle/dist/notices.txt"
ditto -c -k --keepParent "$bundle" "$evidence/Work-System-iPhone-Simulator.zip"
xcodebuild -project ios/WorkSystem.xcodeproj -scheme WorkSystem -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$MOBILE_DERIVED" CODE_SIGNING_ALLOWED=NO build
release="$MOBILE_DERIVED/Build/Products/Release-iphoneos/Work System.app"
test -s "$release/dist/index.html"
test -s "$release/dist/notices.txt"
ditto -c -k --keepParent "$release" "$evidence/Work-System-iPhone-Device-Unsigned.zip"
xcrun simctl bootstatus "$device"
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3
xcrun simctl install "$device" "$bundle"
xcrun simctl launch --stdout="$base/launch.log" --stderr="$base/launch.err" "$device" app.work-system.mobile
sleep 18
xcrun simctl io "$device" screenshot "$evidence/launch.png"
grep -E '^(Mobile launch |Mobile page )' "$base"/launch.* || true
xcrun simctl terminate "$device" app.work-system.mobile
unset WORK_SYSTEM_ALERT_SIMULATOR
if [[ "$GITHUB_ACTIONS" == true && "$MOBILE_IPHONE_SUITE" == PhoneFlow ]]; then
  export WORK_SYSTEM_ALERT_SIMULATOR="$device"
fi
pnpm exec playwright test --config playwright.config.ts ios.spec.ts --project=chromium
