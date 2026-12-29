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

xcrun simctl bootstatus "$device"
# Exercise a user's existing repository, using only the simulator created above.
xcrun simctl install "$device" "$bundle"
data=$(xcrun simctl get_app_container "$device" app.work-system.ipad data)
test -d "$data"
case "$data" in
  */"$device"/data/Containers/Data/Application/*) ;;
  *) echo "Mismatch between app container and the isolated simulator"; exit 1;;
esac
mkdir -p "$data/Documents"
project="$data/Documents/Campaign"
mkdir "$project"
git -C "$project" init --initial-branch=main
git -C "$project" remote add origin https://github.com/project-flow/fixture.git
printf '# Campaign notes\n\nReview the June budget with the design team.\n\n## Channels\n\n- Search\n- Email\n\n서울 캠페인\n' > "$project/README.md"
printf 'Newly linked\n' > "$project/draft.md"
git -C "$project" add -- README.md draft.md
git -C "$project" -c user.name=Editor -c user.email=editor@example.test commit -m 'docs: start the campaign notes'
git -C "$project" update-ref refs/remotes/origin/main HEAD
printf 'Working on it\n' >> "$project/draft.md"
printf '\nDelivery in June\n' >> "$project/README.md"
git clone --no-checkout --local --quiet -- "$PWD" "$base/reference"
git -C "$base/reference" update-ref --no-deref HEAD "$(git rev-parse HEAD)"
pnpm --filter @work-system/server exec tsx "$PWD/ops/package-included-plugins.mjs" "$base/reference" "$(command -v pnpm)"
export WORK_SYSTEM_REFERENCE_PACKAGES="$base/reference/apps/server/dist/included-plugins"
test -s "$WORK_SYSTEM_REFERENCE_PACKAGES/index.json"
exitcode=0
pnpm exec playwright test --config apps/ipad/playwright.config.ts simulator.spec.ts --project=chromium || exitcode=$?
data=$(xcrun simctl get_app_container "$device" app.work-system.ipad data)
project="$data/Documents/Campaign"
echo "Observed only event types and status codes:"
tail -180 "$data/Library/Caches/QATabletStates.txt" || true
xcrun simctl ui "$device" appearance
test "$(git -C "$project" rev-list --count HEAD)" = 2
test "$(git -C "$project" diff --name-only HEAD^ HEAD)" = README.md
test "$(git -C "$project" diff --name-only HEAD -- draft.md)" = draft.md
git -C "$project" show HEAD:README.md | grep -Fq "Delivery in June"
echo "Selective commit confirmed in Documents. The other edit remains local."
if [ "$exitcode" -ne 0 ]; then exit "$exitcode"; fi
grep -Fiq "updated" "$project/README.md"
echo "The built-in editor wrote the next change to the original file in Documents."
git -C "$project" diff --name-only
git -C "$project" fsck --no-dangling
