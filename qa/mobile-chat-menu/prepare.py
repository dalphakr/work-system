"""Assemble a disposable UI test bundle isolated from all product screens and sessions."""
from pathlib import Path
from hashlib import sha256
import shutil
import sys

mobile=Path(sys.argv[1])/"apps/mobile"
assert mobile.is_dir() and not (mobile/"dist").exists()
src=Path(__file__).resolve().parent
ios=mobile/"ios"
program=src/"MenuSource.swift"
assert sha256(program.read_bytes()).hexdigest()==(src/"study.sha256").read_text().strip()
code=program.read_text()
for file in (ios/"WorkSystem").glob("*.swift"):
    file.write_text("// Native menu study only.\n")
(ios/"WorkSystem/WorkspaceChrome.swift").write_text(code)
shutil.copyfile(src/"MenuHarness.swift",ios/"WorkSystem/AppDelegate.swift")
shutil.copyfile(src/"MenuTests.swift",ios/"WorkSystemUITests/PhoneFlow.swift")
pbx=ios/"WorkSystem.xcodeproj"/"project.pbxproj"
pbx.write_text(pbx.read_text().replace("app.work-system.mobile","app.work-system.studies.chatmenu").replace(
    "IPHONEOS_DEPLOYMENT_TARGET = 16.4;", "IPHONEOS_DEPLOYMENT_TARGET = 26.0;"))
(mobile/"dist").mkdir()
(mobile/"dist"/"readme.txt").write_text("Only the native design study is present.\n")
