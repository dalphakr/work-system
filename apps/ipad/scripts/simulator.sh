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
xcrun simctl bootstatus "$device" -b
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3
test_installed_app() {
  pnpm exec playwright test --config apps/ipad/playwright.config.ts simulator.spec.ts --project=chromium
}
if [[ "$PAD_TEST_SUITE" == conversations ]]; then
  test_installed_app
  exit 0
fi

# Use a new, local-only working copy in this simulator. Its remote name
# identifies the repository in the test workspace. Nothing is pushed.
xcrun simctl install "$device" "$bundle"
data=$(xcrun simctl get_app_container "$device" app.work-system.ipad data)
case "$data" in
  */"$device"/data/Containers/Data/Application/*) ;;
  *) echo "Could not locate the isolated simulator container"; exit 1;;
esac
mkdir -p "$data/Documents"
project="$data/Documents/Campaign"
mkdir "$project"
git -C "$project" init --initial-branch=main
git -C "$project" remote add origin https://github.com/project-flow/fixture.git
printf '# Campaign notes\n\nReview the June budget with the design team.\n\n## Channels\n\n- Search\n- Email\n\n서울 캠페인\n' > "$project/README.md"
printf 'Newly linked\n' > "$project/draft.md"
git -C "$project" add -- README.md draft.md
git -C "$project" -c core.hooksPath=/dev/null -c commit.gpgSign=false -c user.name=Editor -c user.email=editor@example.test commit -m 'docs: start the campaign notes'
git -C "$project" update-ref refs/remotes/origin/main HEAD
printf 'Working on it\n' >> "$project/draft.md"
printf '\nDelivery in June\n' >> "$project/README.md"

test_installed_app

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
