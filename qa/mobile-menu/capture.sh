#!/bin/bash
set -euo pipefail
out="$RUNNER_TEMP/menu-screens"
base="$(mktemp -d "$RUNNER_TEMP/menu.XXXXXXXX")"
mkdir -p "$out"
here="$(cd "$(dirname "$0")" && pwd)"
python3 "$here/prepare.py" design template
cd template/apps/mobile/ios
shasum -a256 WorkSystem/WorkspaceChrome.swift WorkSystem/AppDelegate.swift WorkSystemUITests/PhoneFlow.swift > "$out/inputs.txt"
runtime=$(xcrun simctl list runtimes available -j | python3 -c '
import json,sys
r=[r for r in json.load(sys.stdin)["runtimes"] if ".iOS-" in r["identifier"] and r["isAvailable"]]
print(max(r,key=lambda r: tuple(int(i) for i in r["version"].split(".")))["identifier"])')
device=$(xcrun simctl create "Menu study" "com.apple.CoreSimulator.SimDeviceType.$STUDY_DEVICE" "$runtime")
trap 'xcrun simctl shutdown "$device" || true; xcrun simctl delete "$device" || true' EXIT
xcodebuild -version > "$out/version.txt"
printf '%s\n' "$runtime" "$STUDY_DEVICE" >> "$out/version.txt"
xcrun simctl boot "$device"
xcodebuild -project WorkSystem.xcodeproj -scheme WorkSystem -configuration Debug -destination "platform=iOS Simulator,id=$device" \
    -derivedDataPath "$base/Derived" -parallel-testing-enabled NO build-for-testing
xcrun simctl bootstatus "$device"
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3 || true
result="$base/menu.xcresult"
failed=0
if ! python3 "$here/appearance.py" "$device" "$base/Derived" "$result" 2>&1 |tee "$base/test.log"; then
    failed=1
fi
grep -E '(^MENU_|^SETTINGS_|error:|^Test Case)' "$base/test.log" > "$out/readouts.log" || true
xcrun xcresulttool export attachments --path "$result" --output-path "$out/attachments" || true
if docs=$(xcrun simctl get_app_container "$device" app.work-system.studies.menu data); then
    find "$docs/Documents" -type f -name '*-menu.json' -exec cp {} "$out/" \;
fi
python3 - "$out" <<'PY'
from pathlib import Path
import json,sys
d=Path(sys.argv[1])
seen={}
for f in d.glob('*-menu.json'):
    row=json.loads(f.read_text())
    name=row['step']
    print(name,row['systemSize'],row['body'],row['dark'],row['width'],row['height'])
    assert row['dark']==('-dark' in name)
    seen[name.split('-')[0]]=row['body']
print(seen)
assert sorted(f.name[:-10] for f in d.glob('*-menu.json'))==sorted(["access-long-light","access-name-dark","access-name-dark-wide","access-name-light","access-name-light-wide","larger-long-light","larger-name-dark","larger-name-light","maximum-both-light","maximum-long-dark","maximum-long-dark-wide","maximum-long-light","maximum-long-light-wide","maximum-name-dark","maximum-name-dark-wide","maximum-name-light","maximum-name-light-wide","maximum-previous-light","standard-long-light","standard-name-dark","standard-name-light"])
assert all({"standard":17,"larger":23,"access":33,"maximum":53}[key]==v for key,v in seen.items())
PY
exit "$failed"
