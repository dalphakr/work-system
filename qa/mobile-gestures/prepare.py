"""Make a temporary test bundle. No production UI sources are compiled."""
from pathlib import Path
from hashlib import sha256
import sys
import shutil

root = Path(sys.argv[1]).resolve()
source = Path(__file__).resolve().parent
study = source.parent / "native-controls" / "TabStudy.swift"
assert sha256(study.read_bytes()).hexdigest() == "aebfcd5880165e3a8895faea35e162e84ab4396eebe6c3a8d6317298b97c9c9f"
mobile = root / "apps/mobile"
if (mobile / "dist").exists():
    raise RuntimeError("Prepare only in a separate sparse template checkout")
ios = mobile / "ios"
for file in (ios / "WorkSystem").glob("*.swift"):
    file.write_text("// Simulator controls test only.\n")
# Keep all drawing, badge and size logic. Exercise the original controls
# through the app's UITabBarControllerDelegate selection path.
bar = study.read_text()
start = bar.index("    // A tap may change")
end = bar.index("    /// Changes the unread",start)
body = bar[start:end]
assert "super.tabBar(tabBar, didSelect: item)" in body
bar = (bar[:start] + bar[end:]).replace(
    "private func applyBadges()", "func applyBadges()")
(ios/"WorkSystem/WorkspaceChrome.swift").write_text(bar)
shutil.copyfile(source/"TouchHarness.swift",ios/"WorkSystem/AppDelegate.swift")
shutil.copyfile(source/"TouchTests.swift",ios/"WorkSystemUITests/PhoneFlow.swift")
pbx = ios / "WorkSystem.xcodeproj" / "project.pbxproj"
contents = pbx.read_text().replace("app.work-system.mobile","app.work-system.studies.touches").replace(
    "IPHONEOS_DEPLOYMENT_TARGET = 16.4;", "IPHONEOS_DEPLOYMENT_TARGET = 26.0;")
pbx.write_text(contents)
(mobile/"dist").mkdir()
(mobile/"dist"/"readme.txt").write_text("Only the UIKit tab bar design is present.\n")
