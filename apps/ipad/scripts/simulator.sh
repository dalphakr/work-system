#!/bin/bash
# This job needs the iOS SDK, a fresh simulator and a disposable workspace.
set -eo pipefail
cd "$(dirname "$0")/../../.."
export PAD_TEST_SUITE="${PAD_TEST_SUITE:-all}"
case "$PAD_TEST_SUITE" in
  all|project|conversations) ;;
  *) echo "Unknown iPad test suite" >&2; exit 2 ;;
esac
base=$(mktemp -d "$TMPDIR/WorkSystemPad.XXXXXXXX")
export PAD_DERIVED="$base/Derived" PAD_RESULTS="$base/Tablet.xcresult"
evidence=${PAD_ARTIFACTS:-"$base/evidence"}
mkdir -p "$evidence"
device=""
finish() {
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
# Build the clients while the simulator is off. The iPad runtime, the
# TypeScript build and the device compiler otherwise contend for memory.
source apps/ipad/scripts/test-editors.sh "$base"
bash apps/ipad/scripts/prepare-client.sh
common=(-project apps/ipad/ios/WorkSystemPad.xcodeproj -scheme WorkSystemPad -derivedDataPath "$PAD_DERIVED" WORK_SYSTEM_IPAD_PREBUILT=1)
if [[ "$PAD_TEST_SUITE" != conversations ]]; then
  xcodebuild "${common[@]}" -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
  release="$PAD_DERIVED/Build/Products/Release-iphoneos/Work System.app"
  test -s "$release/dist/index.html"
  test -s "$release/dist/Legal/notices.txt"
  ditto -c -k --keepParent "$release" "$evidence/Work-System-iPad-Device-Unsigned.zip"
fi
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
xcodebuild "${common[@]}" -configuration Debug -destination "platform=iOS Simulator,id=$device" build-for-testing
bundle="$PAD_DERIVED/Build/Products/Debug-iphonesimulator/Work System.app"
test -s "$bundle/dist/index.html"
test -s "$bundle/dist/Legal/notices.txt"
ditto -c -k --keepParent "$bundle" "$evidence/Work-System-iPad-Simulator.zip"

# Run the first iPadOS boot and install before Playwright, PostgreSQL
# and the workspace are resident. Keep first launch and login in XCTest.
printf '%s\n' "$device" > "$PAD_DERIVED/tablet-id"
python3 - <<'PY'
import subprocess
subprocess.run(["bash", "apps/ipad/scripts/boot-simulator.sh"], check=True, timeout=600)
PY
unset WORK_SYSTEM_ALERT_SIMULATOR
if [[ "$GITHUB_ACTIONS" == true && "$PAD_TEST_SUITE" == conversations ]]; then
  export WORK_SYSTEM_ALERT_SIMULATOR="$device"
fi
pnpm exec playwright test --config apps/ipad/playwright.config.ts simulator.spec.ts --project=chromium
if [[ "$PAD_TEST_SUITE" == conversations ]]; then exit 0; fi

# An app update can change the simulator's data container path.
data=$(xcrun simctl get_app_container "$device" app.work-system.ipad data)
project="$data/Documents/Campaign"
test "$(git -C "$project" rev-list --count HEAD)" = 2
test "$(git -C "$project" diff --name-only HEAD^ HEAD)" = README.md
test "$(git -C "$project" rev-parse HEAD^)" = "$(git -C "$project" rev-parse origin/main)"
committed=$(git -C "$project" show HEAD:README.md)
grep -Fq "Delivery in June" <<< "$committed"
grep -Fiq "updated" "$project/README.md"
grep -Fq "Working on it" "$project/draft.md"
test "$(git -C "$project" diff --name-only HEAD)" = "$(printf 'README.md\ndraft.md')"
git -C "$project" fsck --no-dangling
echo "The selected commit, the second local edit and the unstaged draft are present in Files."
