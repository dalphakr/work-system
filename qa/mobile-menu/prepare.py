"""Assemble a disposable UI test bundle isolated from all product screens and sessions."""
from pathlib import Path
from hashlib import sha256
import shutil
import sys

study=Path(sys.argv[1])/"qa/native-controls/TabStudy.swift"
expected="f6ef01b7bd7d358420e69552ae1baf30d955b7adc2f1916f8eb86a34245af427"
assert sha256(study.read_bytes()).hexdigest()==expected
mobile=Path(sys.argv[2])/"apps/mobile"
assert mobile.is_dir() and not (mobile/"dist").exists()
src=Path(__file__).resolve().parent
ios=mobile/"ios"
code=study.read_text()
# Apply a designer-supplied standalone study, if specified.
if (src/"MenuSource.swift").exists():
    code=(src/"MenuSource.swift").read_text()
for file in (ios/"WorkSystem").glob("*.swift"):
    file.write_text("// Native menu study only.\n")
(ios/"WorkSystem/WorkspaceChrome.swift").write_text(code)
shutil.copyfile(src/"MenuHarness.swift",ios/"WorkSystem/AppDelegate.swift")
shutil.copyfile(src/"MenuTests.swift",ios/"WorkSystemUITests/PhoneFlow.swift")
pbx=ios/"WorkSystem.xcodeproj"/"project.pbxproj"
pbx.write_text(pbx.read_text().replace("app.work-system.mobile","app.work-system.studies.menu").replace(
    "IPHONEOS_DEPLOYMENT_TARGET = 16.4;", "IPHONEOS_DEPLOYMENT_TARGET = 26.0;"))
(mobile/"dist").mkdir()
(mobile/"dist"/"readme.txt").write_text("Only the native design study is present.\n")
