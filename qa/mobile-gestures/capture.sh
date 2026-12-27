#!/bin/bash
set -euo pipefail
out="$RUNNER_TEMP/gestures"
base="$(mktemp -d "$RUNNER_TEMP/study.XXXXXXXX")"
mkdir -p "$out"
here="$(cd "$(dirname "$0")" && pwd)"
python3 "$here/prepare.py" template
cd template/apps/mobile/ios
shasum -a 256 "$here/../native-controls/TabStudy.swift" WorkSystem/WorkspaceChrome.swift WorkSystem/AppDelegate.swift WorkSystemUITests/PhoneFlow.swift > "$out/inputs.txt"
device=""
rec=""
stop_recording() {
    if [[ -n "$rec" ]]; then
        kill -INT "$rec" 2>/dev/null || true
        wait "$rec" || true
        rec=""
    fi
}
dispose(){
    stop_recording
    if [[ -n "$device" ]]; then
        xcrun simctl shutdown "$device" || true
        xcrun simctl delete "$device" || true
        device=""
    fi
}
trap dispose EXIT
runtime=$(xcrun simctl list runtimes available -j | python3 -c '
import json,sys
available=[r for r in json.load(sys.stdin)["runtimes"] if ".iOS-" in r["identifier"] and r["isAvailable"]]
print(max(available,key=lambda r: tuple(int(v) for v in r["version"].split(".")))["identifier"])')
xcodebuild -version |tee "$out/version.txt"
echo "$runtime" >> "$out/version.txt"
failed=0
compiled=0
for model in iPhone-16-Pro iPhone-SE-3rd-generation iPhone-13-mini iPhone-16-Pro-Max; do
    device=$(xcrun simctl create "Native Gestures" "com.apple.CoreSimulator.SimDeviceType.$model" "$runtime")
    dest="$out/$model"
    mkdir "$dest"
    xcrun simctl boot "$device"
    options=(-project WorkSystem.xcodeproj -scheme WorkSystem -configuration Debug -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$base/Derived" -parallel-testing-enabled NO)
    if [[ "$compiled" = 0 ]]; then
        xcodebuild "${options[@]}" build-for-testing
        compiled=1
    fi
    xcrun simctl bootstatus "$device"
    xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3 || true
    if [[ "$model" == "iPhone-13-mini" || "$model" == "iPhone-SE-3rd-generation" || "$model" == "iPhone-16-Pro" ]]; then
        xcrun simctl ui "$device" content_size large
        python3 -c 'import time;print(time.time())' > "$dest/recording-start.txt"
        xcrun simctl io "$device" recordVideo "$dest/active.mov" > "$dest/recording.log" 2>&1 &
        rec=$!
    fi
    result="$base/$model.xcresult"
    if ! python3 "$here/theme.py" "$device" "$base/Derived" "$result" 2>&1 |tee "$base/run.log"; then
        failed=1
    fi
    stop_recording
    for report in "$HOME/Library/Logs/DiagnosticReports/Work System"*.ips; do
        if [[ -f "$report" ]];then
            grep -E 'exception|termination|signal|faultingThread|bug_type|lastExceptionBacktrace' "$report" | cut -c1-4000 >"$dest/process-exit.txt" || true
        fi
    done
    grep -E '(^TAB_|^SETTINGS_|error:|^Test Case)' "$base/run.log" > "$dest/readouts.log" || true
    if [[ -d "$result" ]]; then
        xcrun xcresulttool export attachments --path "$result" --output-path "$dest/attachments" || true
    fi
    if docs=$(xcrun simctl get_app_container "$device" app.work-system.studies.touches data); then
        find "$docs/Documents/" -type f \( -name '*-traits.json' -o -name '*-events.json' -o -name '*-transitions.json' \) -exec cp {} "$dest/" \;
    fi
    dispose
    if ! [[ -f "$dest/busy-traits.json" ]]; then
        exit 1
    fi
    if ! python3 - "$dest" <<'PY'
import json, sys
from pathlib import Path
base=Path(sys.argv[1])
for key in ("counts","busy","dark","hide","hideDark","system","F1","F2","F3","F4","F5"):
    info=json.loads((base/(key+"-traits.json")).read_text())
    print(info)
    assert info["reduced"]==key.startswith("F")
    print("Transition samples",key)
    seen=json.loads((base/(key+"-transitions.json")).read_text())
    if key=="system":
        print([(row["layout"],row["selected"],row["dark"]) for row in seen])
        requested={("inline",False),("inline",True),("stacked",False),("stacked",True)}
        measured={(x["layout"],x["dark"]) for x in seen if x["selected"]==1}
        assert requested==measured, (requested-measured)
    if key!="counts":
        for row in seen:
            if row['indicators']!=["dot" if (i!=row["selected"] or not key.startswith("hide")) and i<3 else "" for i in range(5)]:
                print("Unexpected indicators",row)
                raise AssertionError("Unexpected indicator state during a transition")
            if row["badges"]!=["●" if x=="dot" else "" for x in row["indicators"]]:
                print("Transient discrepancy on first frame",row)
PY
    then
        failed=1
        echo "Check the failed ${model} telemetry with its original screenshots."
    fi
done
exit "$failed"
