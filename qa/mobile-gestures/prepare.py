"""Make a temporary test bundle. No production UI sources are compiled."""
from pathlib import Path
from hashlib import sha256
import sys
import shutil

root = Path(sys.argv[1]).resolve()
source = Path(__file__).resolve().parent
study = source.parent / "native-controls" / "TabStudy.swift"
assert sha256(study.read_bytes()).hexdigest() == "cde4cb8682ef5cf08dd223834bbbafa90227f70c92063683f3484b98aa6553e2"
mobile = root / "apps/mobile"
if (mobile / "dist").exists():
    raise RuntimeError("Prepare only in a separate sparse template checkout")
ios = mobile / "ios"
for file in (ios / "WorkSystem").glob("*.swift"):
    file.write_text("// Simulator controls test only.\n")
# Exercise the designer's own selection delegate with no modifications.
assert "super.tabBar(" not in study.read_text()
shutil.copyfile(study,ios/"WorkSystem/WorkspaceChrome.swift")
shutil.copyfile(source/"TouchHarness.swift",ios/"WorkSystem/AppDelegate.swift")
shutil.copyfile(source/"TouchTests.swift",ios/"WorkSystemUITests/PhoneFlow.swift")
pbx = ios / "WorkSystem.xcodeproj" / "project.pbxproj"
contents = pbx.read_text().replace("app.work-system.mobile","app.work-system.studies.touches").replace(
    "IPHONEOS_DEPLOYMENT_TARGET = 16.4;", "IPHONEOS_DEPLOYMENT_TARGET = 26.0;")
pbx.write_text(contents)
(mobile/"dist").mkdir()
(mobile/"dist"/"readme.txt").write_text("Only the UIKit tab bar design is present.\n")
