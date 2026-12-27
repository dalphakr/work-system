#!/bin/bash
set -euo pipefail
out="$RUNNER_TEMP/chat-menu-screens"
base="$(mktemp -d "$RUNNER_TEMP/menu.XXXXXXXX")"
mkdir -p "$out"
here="$(cd "$(dirname "$0")" && pwd)"
python3 "$here/prepare.py" template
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
if docs=$(xcrun simctl get_app_container "$device" app.work-system.studies.chatmenu data); then
    find "$docs/Documents" -type f -name '*-menu.json' -exec cp {} "$out/" \;
fi
python3 - "$out" <<'PY'
import json, sys
from pathlib import Path
d=Path(sys.argv[1])
records={}
for path in sorted(d.glob("*-menu.json")):
    row=json.loads(path.read_text())
    name=row["step"]
    records[name]=row
    print(name,row["body"],row["dark"],row["width"],row["height"])
assert records and (d/"attachments/manifest.json").is_file()
PY
exit "$failed"
