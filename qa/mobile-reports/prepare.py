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
    submit="""            field.tap()
            field.typeText(password)
            exact("Sign in")"""
    assert submit in original
    original=original.replace(submit,'''            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.6))
            field.coordinate(withNormalizedOffset:fieldAnchor).tap()
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.7))
            field.typeText(password)
            let formReady = Date(timeIntervalSinceNow: 10)
            while (field.value as? String ?? "").isEmpty && Date()<formReady {
                RunLoop.current.run(until:Date(timeIntervalSinceNow:0.25))
            }
            XCTAssertFalse((field.value as? String ?? "").isEmpty,"Test password present before submitting")
            RunLoop.current.run(until:Date(timeIntervalSinceNow:1.0))
            // On short screens, WebKit's accessory may obscure most of the
            // submit button while the password keyboard is appearing.
            let done = app.buttons["Done"].firstMatch
            if done.exists && done.isHittable {
                done.tap()
                _ = keyboard.waitForNonExistence(timeout:6)
            } else {
                web.staticTexts["Email"].firstMatch.tap()
            }
            RunLoop.current.run(until:Date(timeIntervalSinceNow:1.2))
            exact("Sign in")''',1)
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
