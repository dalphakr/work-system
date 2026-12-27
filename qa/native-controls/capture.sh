#!/bin/bash
# Build tab bar study v11 and capture real system controls in the simulator.
# Design study only. Nothing here is linked into Work System.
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
        [[ "$name" =~ ^[A-L][0-9]+-(dark|light)-[0-4]$ ]]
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
  # G. The simulator's own text size, on a current and on the smallest screen.
  # The report records the system size, the controller size and the size the bar resolved.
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
  # F. Reduce Transparency, where the simulator UI runner offers it.
  if grep -q reduce_transparency "$out/ui-options.txt" && xcrun simctl ui "$device" reduce_transparency enabled; then
    capture -Reduced
    xcrun simctl ui "$device" reduce_transparency disabled
  fi
  # K1 to K6. Increase Contrast as a real system setting, in portrait.
  contrast=0
  if grep -q increase_contrast "$out/ui-options.txt" && xcrun simctl ui "$device" increase_contrast enabled; then
    contrast=1
    capture -Contrast
    xcrun simctl ui "$device" increase_contrast disabled
  fi
  # A to L. The main run ends in landscape.
  capture
  # K7 and K8. Increase Contrast in landscape, after the main run so no portrait frame follows a rotation.
  if [ "$contrast" = 1 ] && xcrun simctl ui "$device" increase_contrast enabled; then
    capture -ContrastLandscape
    xcrun simctl ui "$device" increase_contrast disabled
  fi
  stop_device
  echo "$model: $(find "$directory" -name '*.png'|wc -l) frames"
  python3 - "$directory" <<'PY'
import collections, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
screens = [json.loads(p.read_text()) for p in sorted(root.glob("*.json"))]
DOT, MORE = chr(0x25cf), "9+"
TABS = ["Home", "DMs", "Activity", "Files", "Data"]
SETS = {"read": [0, 0, 0], "few": [1, 3, 5], "one": [1, 1, 1], "nine": [1, 9, 9], "ten": [1, 10, 10],
        "mixed-low": [1, 9, 12], "mixed-high": [1, 12, 3], "busy": [1, 24, 128], "edge": [1, 99, 100],
        "no-channels": [0, 2, 0], "dm-only": [0, 5, 0]}
VARIANTS = {"dots", "dots-glass", "dots-norebuild", "dots-hide-open", "digits", "count-9"}
# The lists of these two keep UIKit's default scroll edge effect. Every other variant draws the hard one.
GLASS = {"dots-glass", "count-9"}
PLANNED = {"main": 110, "reduced": 5, "contrast": 6, "contrast-landscape": 2,
           "ax1": 3, "ax2": 3, "ax3": 3, "ax4": 3, "ax5": 8}
SIZES = {"ax1": "AccessibilityM", "ax2": "AccessibilityL", "ax3": "AccessibilityXL",
         "ax4": "AccessibilityXXL", "ax5": "AccessibilityXXXL"}
main = {k + str(i) for k, n in [("A", 8), ("B", 25), ("C", 22), ("D", 9), ("E", 8), ("H", 18), ("L", 20)] for i in range(1, n + 1)}
got = {s["code"] for s in screens}
assert len(screens) == len(got), "A code was captured twice"
assert len(main) == 110 and main <= got, sorted(main - got)
runs = collections.defaultdict(list)
for s in screens:
    runs[s["run"]].append(s)
for name, frames in sorted(runs.items()):
    # Every frame the run planned is present, so a run that stopped early cannot pass.
    assert {f["planned"] for f in frames} == {PLANNED[name]}, (name, sorted({f["planned"] for f in frames}))
    assert sorted(f["index"] for f in frames) == list(range(PLANNED[name])), (name, len(frames))
if "reduced" not in runs:
    print("F1-F5 omitted: Reduce Transparency is not available to the simulator UI runner.")
if "contrast" not in runs:
    print("K1-K6 omitted: Increase Contrast is not available to the simulator UI runner.")
elif "contrast-landscape" not in runs:
    print("K7-K8 omitted: Increase Contrast could not be enabled again after the main run.")
if not any(name.startswith("ax") for name in runs):
    print("G omitted: the text size runs are captured on iPhone 16 Pro and iPhone SE only.")

def spoken(count, one, many):
    if not count:
        return "<none>"
    if count > 99:
        return "More than 99 " + many
    return "1 " + one if count == 1 else str(count) + " " + many

def item_span(s):
    # N-06. Left edge of Home to right edge of Data, from the controls the study found inside the bar.
    found = {}
    for entry in s.get("itemFrames", []):
        parts = entry.split()
        label, numbers = " ".join(parts[:-4]), [float(v) for v in parts[-4:]]
        if label in TABS and label not in found:
            found[label] = numbers
    if len(found) != len(TABS):
        return None
    return round(max(x + w for x, _, w, _ in found.values()) - min(x for x, _, _, _ in found.values()), 1)

spans = collections.defaultdict(list)
for s in screens:
    variant, opened = s["variant"], s["selected"]
    assert variant in VARIANTS, s
    assert opened == s["section"] and s["items"] == TABS, s
    assert (root / (s["id"] + ".png")).is_file(), s["id"]
    if s["countSet"]:
        assert s["unreadCounts"] == SETS[s["countSet"]], s
    home, dm, activity = s["unreadCounts"]
    control = variant == "count-9"

    def mark(count, tab):
        if not count:
            return "<none>"
        if control:
            # v8 count-9: Home's dot hides while Home is open, a digit for 1 to 9, the dot from 10.
            if tab == 0:
                return "<none>" if opened == 0 else "dot"
            return "dot" if count >= 10 else str(count)
        # dots: one dot whatever the count and whatever the selection. dots-hide-open hides it on the open tab.
        if tab == opened and variant == "dots-hide-open":
            return "<none>"
        # digits: Home keeps the dot. DMs and Activity show 1 to 9, then 9+.
        if variant == "digits" and tab > 0:
            return MORE if count >= 10 else str(count)
        return "dot"

    visual = [mark(home, 0), mark(dm, 1), mark(activity, 2), "<none>", "<none>"]
    assert s["indicators"] == visual, s
    assert s["expected"] == visual, s
    assert s["badges"] == [DOT if m == "dot" else m for m in visual], s
    edge = "default" if variant in GLASS else "hard"
    assert s["edge"] == edge and s["expectedEdge"] == edge, s
    assert (s["markStyle"] == "items") == (variant in {"digits", "count-9"}), s
    # The spoken value keeps the number while the mark is hidden. v8's Home had none while Home was open.
    voice = ["Unread channels" if home and not (control and opened == 0) else "<none>",
             spoken(dm, "unread message", "unread messages"),
             spoken(activity, "unread notification", "unread notifications"), "<none>", "<none>"]
    assert s["spokenValues"] == voice, s
    if s["run"] == "reduced":
        assert s["reduced"], s
    if s["run"].startswith("contrast"):
        assert s["systemContrast"], s
    if s["run"] in SIZES:
        state = "" if s["systemSize"].endswith(SIZES[s["run"]]) else "WARNING: not the requested system size"
        print(s["code"], s["systemSize"], s["rootSize"], s["sizeCategory"], state)
    if s["interaction"].startswith("landscape"):
        state = "" if s["layout"] == "inline" and not s["landscapeError"] else "WARNING: not a landscape frame"
        span = item_span(s)
        print(s["id"], s["screen"], s["layout"], s["interaction"], "items", span, "rebuilds", s.get("appearanceRebuilds"), s["landscapeError"], state)
        if span is not None and s["requestedSize"].endswith("L") and not s["bold"] and s["run"] == "main":
            spans[span].append(s["code"] + " " + variant)
    elif s["layout"] != "stacked":
        print("WARNING: portrait frame in the inline layout", s["id"], s["screen"])
    if s["behind"]:
        print(s["id"], "text behind the marks:", "rests there" if s["behindNatural"] == "yes" else "held past the list's end", "offset", round(s["offset"], 1))
    if "nil" in s["images"] or "nil" in s["selectedImages"]:
        print("Missing symbol:", s["id"], s["images"], s["selectedImages"])
# N-06. One line per width the five items took in landscape at the default text size. One width means no frame kept
# the wider layout of a bar that turned from portrait.
for span, codes in sorted(spans.items()):
    print("Landscape items over", span, "pt:", ", ".join(sorted(codes)))
print("Cases", dict(sorted(collections.Counter(s["code"][0] for s in screens).items())))
PY
done
