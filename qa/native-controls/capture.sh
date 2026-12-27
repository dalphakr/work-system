#!/bin/bash
# Build tab bar revision r1 and capture real UIKit frames in the simulator.
# r1 keeps study v11's app, protocol and shell loop. It captures 32 main frames and 2 Increase Contrast landscape
# frames per phone. Design study only. Nothing here is linked into Work System.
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
shasum -a 256 Study.swift TabStudy.swift Info.plist capture.sh > "$out/sources.txt"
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
        [[ "$name" =~ ^[A-Z][0-9]+-(dark|light)-[0-4]$ ]]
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
  xcrun simctl help ui >"$out/ui-options.txt" 2>&1 || true
  xcrun simctl ui "$device" content_size large || true
  # P and Q. The main run ends in landscape.
  capture
  # K7 and K8. Increase Contrast in landscape, after the main run so no portrait frame follows a rotation.
  if grep -q increase_contrast "$out/ui-options.txt" && xcrun simctl ui "$device" increase_contrast enabled; then
    capture -ContrastLandscape
    xcrun simctl ui "$device" increase_contrast disabled
  fi
  stop_device
  echo "$model: $(find "$directory" -name '*.png'|wc -l) frames"
  python3 - "$directory" <<'PY'
import collections, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
screens = [json.loads(p.read_text()) for p in sorted(root.glob("*.json"))]
DOT = chr(0x25cf)
TABS = ["Home", "DMs", "Activity", "Files", "Data"]
VARIANTS = {"rev", "rev-small", "rev-high"}
PLANNED = {"main": 32, "contrast-landscape": 2}
main = {"P" + str(i) for i in range(1, 15)} | {"Q" + str(i) for i in range(1, 19)}
got = {s["code"] for s in screens}
assert len(screens) == len(got), "A code was captured twice"
assert main <= got, sorted(main - got)
runs = collections.defaultdict(list)
for s in screens:
    runs[s["run"]].append(s)
for name, frames in sorted(runs.items()):
    assert {f["planned"] for f in frames} == {PLANNED[name]}, (name, sorted({f["planned"] for f in frames}))
    assert sorted(f["index"] for f in frames) == list(range(PLANNED[name])), (name, len(frames))
if "contrast-landscape" not in runs:
    print("K7-K8 omitted: Increase Contrast is not available to the simulator UI runner.")

def item_span(s):
    found = {}
    for entry in s.get("itemFrames", []):
        parts = entry.split()
        label, numbers = " ".join(parts[:-4]), [float(v) for v in parts[-4:]]
        if label in TABS and label not in found:
            found[label] = numbers
    if len(found) != len(TABS):
        return None
    return round(max(x + w for x, _, w, _ in found.values()) - min(x for x, _, _, _ in found.values()), 1)

for s in sorted(screens, key=lambda s: (s["code"][0], int(s["code"][1:]))):
    assert s["variant"] in VARIANTS, s["id"]
    assert s["selected"] == s["section"] and s["items"] == TABS, s["id"]
    home, dm, activity = s["unreadCounts"]
    visual = ["dot" if home else "<none>", "dot" if dm else "<none>", "dot" if activity else "<none>", "<none>", "<none>"]
    assert s["indicators"] == visual and s["expected"] == visual, s["id"]
    assert s["badges"] == [DOT if m == "dot" else m for m in visual], s["id"]
    assert s["edge"] == "page" and s["expectedEdge"] == "page", s["id"]
    landscape = s["interaction"].startswith("landscape") or s["code"].startswith(("Q", "K"))
    state = ""
    if landscape and (s["layout"] != "inline" or s["landscapeError"]):
        state = "WARNING: not a landscape frame"
    if not landscape and s["layout"] != "stacked":
        state = "WARNING: portrait frame in the inline layout"
    print(s["id"], s["variant"], s["layout"], "dms", s["dmsStyle"], "dot", s["markStyle"],
          "images", s["images"][1], s["selectedImages"][1], "span", item_span(s) if landscape else "-",
          "rebuilds", s.get("appearanceRebuilds"), "behind" if s["behind"] else "", s["landscapeError"], state)
print("Cases", dict(sorted(collections.Counter(s["code"][0] for s in screens).items())))
PY
done

