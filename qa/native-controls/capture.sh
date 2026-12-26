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
  docs="$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents"
  capture() {
    rm -f "$docs/ready" "$docs/advance" "$docs/done"
    xcrun simctl launch "$device" "$bundle" -CollectSamples "$@"
    count=0
    while [ ! -f "$docs/done" ]; do
      if [ -f "$docs/ready" ]; then
        name=$(cat "$docs/ready")
        [[ "$name" =~ ^[A-G][0-9]+-(dark|light)-[0-4]$ ]]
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
    xcrun simctl terminate "$device" "$bundle" || true
  }
  # Secondary samples use the simulator's own text-size preferences. The
  # manifest reports the defaults, controller size and effective UIKit bar.
  xcrun simctl help ui >"$out/ui-options.txt" 2>&1 || true
  if [ "$model" = "iPhone-16-Pro" ] || [ "$model" = "iPhone-SE-3rd-generation" ]; then
    number=0
    for size in accessibility-medium accessibility-large accessibility-extra-large accessibility-extra-extra-large accessibility-extra-extra-extra-large; do
      number=$((number+1))
      if xcrun simctl ui "$device" content_size "$size"; then
        capture "-AXRun$number"
      fi
    done
  fi
  xcrun simctl ui "$device" content_size large || true
  if grep -q reduce_transparency "$out/ui-options.txt" && xcrun simctl ui "$device" reduce_transparency enabled; then
    capture -Reduced
    xcrun simctl ui "$device" reduce_transparency disabled
  fi
  capture
  stop_device
  echo "$model: $(find "$directory" -name '*.png'|wc -l) frames"
  python3 - "$directory" <<'PY'
import json, pathlib, sys, collections
root=pathlib.Path(sys.argv[1])
screens=[json.loads(p.read_text()) for p in sorted(root.glob("*.json"))]
expected={k+str(i) for k,n in [('A',8),('C',15),('D',19),('E',14)] for i in range(1,n+1)}
expected.update('B'+str(i) for i in [*range(14,21),*range(40,46),56,57,*range(88,102)])
got={s['code'] for s in screens}
assert len(screens)==len(got) and len(expected)==85 and expected<=got,expected-got
if 'F1' not in got:
    print("F1-F3 omitted: Reduce Transparency is not available to the simulator UI runner.")
for s in screens:
    assert s['selected']==s['section'] and len(s['items'])==5, s
    assert (root/(s['id']+'.png')).is_file()
    home,dm,activity=s['unreadCounts']
    def digit(n,i):
        if not n or (s["variant"]=="open-clear-busy" and i==s["section"]):return '<none>'
        if n>=10 and s["variant"] in ("count-9","count-9-busy"):return 'dot'
        if n>=10 and s["variant"]=="count-9-plus-busy":return '9+'
        return str(n) if n<=99 else "99+"
    visual=['dot' if home and s['section']!=0 else '<none>',digit(dm,1),digit(activity,2),'<none>','<none>']
    assert s["indicators"]==visual,s
    assert s["badges"]==[chr(0x25cf) if b=='dot' else b for b in visual],s
    if s['code'].startswith('F'):assert s['reduced'],s
    if s['code'].startswith('G'):print(s['code'],s['systemSize'],s['rootSize'],s['sizeCategory'])
    if s['interaction']=='landscape':print(s['id'],s['screen'],s['landscapeError'])
    if 'nil' in s['images'] or 'nil' in s['selectedImages']:
        print('Missing symbol:',s['id'],s['images'],s['selectedImages'])
print("Cases",dict(collections.Counter(s['code'][0] for s in screens)))
PY
done
