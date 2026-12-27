"""Add only a black-box XCTest and an isolated server scenario to a fresh checkout."""
from pathlib import Path
import subprocess, shutil, os
base=Path("apps/mobile")
here=Path(__file__).resolve().parent
flow=base/"ios/WorkSystemUITests/PhoneFlow.swift"
original=flow.read_text()
version=os.environ.get("REPORT_VARIANT","original")
assert version in ("original","revised")
suite=(here/(version+"-iphone.swift")).read_text()
if version=='original':
    assert '            email.tap()' in original
    original=original.replace('            email.tap()', '''            // The current keyboard can disappear one frame after the next
            // form has appeared. A tap then dismisses the old keyboard only.
            let keyboard = app.keyboards.firstMatch
            let fieldAnchor = CGVector(dx: 0.35, dy: 0.5)
            email.coordinate(withNormalizedOffset: fieldAnchor).tap()
            if !keyboard.waitForExistence(timeout: 6) {
                email.coordinate(withNormalizedOffset: fieldAnchor).tap()
            }''',1)
flow.write_text(original[:original.index("final class PhoneFlow: XCTestCase")]+suite)
test=base/"scripts/run-xctest.py"
s=test.read_text()
test.write_text(s[:s.index("fixture = {")]+'''fixture = {key: os.environ.pop(key) for key in list(os.environ) if key in ("MOBILE_TEST_ORIGIN","MOBILE_TEST_PASSWORD")}
'''+s[s.index("for target in targets:"):])
fixture=base/"e2e/samples.ts"
seed=(here/"seed.ts").read_text()
data=fixture.read_text()
assert seed.strip() in data and 'await writeFile(join(cwd, reportPath), reportText)' in data
shutil.copyfile(here/"iphone.ts",base/"e2e/ios.spec.ts")
script=base/"scripts/simulator.sh"
s=script.read_text()
cut=s.index("ditto -c -k")
script.write_text(s[:cut]+s[s.index("xcrun simctl bootstatus",cut):])
subprocess.run(["git","diff","--exit-code","--","apps/mobile/src","apps/mobile/ios/WorkSystem","apps/mobile/public","apps/server","packages"],check=True)
