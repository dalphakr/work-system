#!/bin/bash
# Build the design team's standalone study and capture real system controls.
set -euo pipefail
cd "$(dirname "$0")"
out=${STUDY_OUTPUT:?}
base=$(mktemp -d "$TMPDIR/Tabs.XXXXXXXX")
app="$base/Study.app"
bundle=app.work-system.studies.controls
mkdir -p "$app" "$out"
cp Info.plist "$app"
plutil -lint "$app/Info.plist"
xcodebuild -version > "$out/version.txt"
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun --sdk iphonesimulator swiftc -swift-version 5 -parse-as-library \
  -sdk "$sdk" -target "$(uname -m)-apple-ios26.0-simulator" -module-cache-path "$base/cache" \
  Study.swift TabStudy.swift -o "$app/Study"
codesign -f -s - "$app"
shasum -a 256 Study.swift TabStudy.swift > "$out/sources.txt"
runtime=$(xcrun simctl list runtimes available -j | python3 -c '
import json,sys
runtimes=[r for r in json.load(sys.stdin)["runtimes"] if ".iOS-" in r["identifier"] and r["isAvailable"]]
print(max(runtimes, key=lambda r: tuple(int(n) for n in r["version"].split(".")))["identifier"])
')
echo "$runtime" >> "$out/version.txt"
device=""
stop_device() {
  if [ -n "$device" ];then
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device" || true
    device=""
  fi
}
trap stop_device EXIT
for model in iPhone-16-Pro iPhone-13-mini iPhone-16-Pro-Max iPhone-SE-3rd-generation;do
  directory="$out/$model"
  mkdir -p "$directory"
  if ! device=$(xcrun simctl create "Controls Study" "com.apple.CoreSimulator.SimDeviceType.$model" "$runtime"); then
    if [ "$model" = "iPhone-SE-3rd-generation" ]; then
      echo "No compatible iPhone SE device on $runtime"
      rmdir "$directory"
      continue
    fi
    exit 1
  fi
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device"
  xcrun simctl install "$device" "$app"
  xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100 --wifiBars 3 || true
  xcrun simctl launch "$device" "$bundle" -CollectSamples
  docs="$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents"
  count=0
  while [ ! -f "$docs/done" ]; do
    if [ -f "$docs/ready" ]; then
      name=$(cat "$docs/ready")
      [[ "$name" =~ ^[0-9]+-(dark|light)-[0-4]$ ]]
      cp "$docs/$name.json" "$directory/"
      xcrun simctl io "$device" screenshot "$directory/$name.png"
      rm "$docs/ready"
      touch "$docs/advance"
      count=0
    else
      if [ "$count" -ge 320 ]; then
        xcrun simctl io "$device" screenshot "$directory/stopped.png"
        echo "Study did not advance on $model"
        exit 1
      fi
      count=$((count+1))
      sleep 0.25
    fi
  done
  stop_device
  echo "$model: $(find "$directory" -name '*.png'|wc -l) frames"
  python3 - "$directory" <<'PY'
import json, pathlib, sys
root=pathlib.Path(sys.argv[1])
screens=[json.loads(p.read_text()) for p in sorted(root.glob("*.json"))]
variants={'dot','dot-small','dot-small-busy','dot-appearance'}
assert {s['variant'] for s in screens}==variants
assert all(sum(s['variant']==v for s in screens)==(39 if v=="dot-small" else 29) for v in variants)
for s in screens:
    assert s['selected']==s['section'], s
    assert len(s['items'])==5, s
    assert (root/(s['id']+'.png')).is_file()
    if s['unread']:
        mark = s['section']!=0
        counts=['24','99+'] if s['variant']=='dot-small-busy' else ['3','5']
        assert s['badges']==[chr(0x25cf) if mark else '<none>', *counts,'<none>','<none>'],s
        assert s['indicators']==['dot' if mark else '<none>', *counts,'<none>','<none>'],s
        if mark: assert s['accessibilityValues'][0]=='Unread channels',s
    else:
        assert s['badges'].count('<none>')==5, s
        assert s['indicators'].count('<none>')==5, s
    if s['interaction']:
        print(s['id'],s['interaction'],s['screen'],s['landscapeError'])
    if 'nil' in s['images'] or 'nil' in s['selectedImages']:
        print('Missing symbol:',s['id'],s['images'],s['selectedImages'])
print('Effective content size categories:',sorted({s['sizeCategory'] for s in screens}))
PY
done
