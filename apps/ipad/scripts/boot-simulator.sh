#!/bin/bash
# Run on the newly created device before starting the disposable server.
set -euo pipefail
device=${PAD_SIMULATOR_ID:?}
[[ "$device" == "$(cat "$PAD_DERIVED/tablet-id")" ]] || exit 1
bundle="$PAD_DERIVED/Build/Products/Debug-iphonesimulator/Work System.app"
test -s "$bundle/dist/index.html"
xcrun simctl bootstatus "$device" -b
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3
# Give CoreSimulator the cold boot budget for the first appearance change.
# Both suites must finish installing the app before XCTest starts it.
xcrun simctl ui "$device" appearance light
xcrun simctl install "$device" "$bundle"
if [[ "$PAD_TEST_SUITE" == conversations ]]; then exit 0; fi

# Use a new, local-only working copy in this simulator. Its remote name
# identifies the repository in the test workspace. Nothing is pushed.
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
