#!/bin/bash
# This job needs the iOS SDK, a fresh simulator and a disposable workspace.
set -eo pipefail
cd "$(dirname "$0")/../../.."
base=$(mktemp -d "$TMPDIR/WorkSystemPad.XXXXXXXX")
export PAD_DERIVED="$base/Derived" PAD_RESULTS="$base/Tablet.xcresult"
evidence=${PAD_ARTIFACTS:-"$base/evidence"}
mkdir -p "$evidence"
device=""
finish() {
  if [[ -n "${boot:-}" && -f "$boot" ]]; then grep -E '^Tablet ' "$boot" || true; fi
  if [[ -d "$PAD_RESULTS" ]]; then
    xcrun xcresulttool export attachments --path "$PAD_RESULTS" --output-path "$evidence/attachments" || true
  fi
  if [[ -n "$device" ]]; then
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
tablet=$(xcrun simctl list devicetypes -j |python3 -c '
import json,sys
options=[r for r in json.load(sys.stdin)["devicetypes"] if "iPad Pro 11" in r["name"]]
print(options[-1]["identifier"])
')
device=$(xcrun simctl create "Work System iPad QA" "$tablet" "$runtime")
export PAD_SIMULATOR_ID="$device"
xcrun simctl boot "$device"
bash apps/ipad/scripts/prepare-client.sh
common=(-project apps/ipad/ios/WorkSystemPad.xcodeproj -scheme WorkSystemPad -derivedDataPath "$PAD_DERIVED" WORK_SYSTEM_IPAD_PREBUILT=1)
xcodebuild "${common[@]}" -configuration Debug -destination "platform=iOS Simulator,id=$device" build-for-testing
bundle="$PAD_DERIVED/Build/Products/Debug-iphonesimulator/Work System.app"
test -s "$bundle/dist/index.html"
test -s "$bundle/dist/Legal/notices.txt"
ditto -c -k --keepParent "$bundle" "$evidence/Work-System-iPad-Simulator.zip"
xcrun simctl bootstatus "$device"
xcrun simctl install "$device" "$bundle"
container=$(xcrun simctl get_app_container "$device" app.work-system.ipad data)
boot="$container/Library/Caches/WorkSystemBoot.txt"
xcrun simctl launch "$device" app.work-system.ipad
for attempt in {1..30}; do
  if [[ -f "$boot" ]] && grep -qE '^Tablet (DOM|setup failed|navigation error|navigation status)' "$boot"; then break; fi
  sleep 1
done
if [[ -f "$boot" ]]; then grep -E '^Tablet ' "$boot" || true; fi
xcrun simctl terminate "$device" app.work-system.ipad || true
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3
pnpm exec playwright test --config apps/ipad/playwright.config.ts simulator.spec.ts --project=chromium
