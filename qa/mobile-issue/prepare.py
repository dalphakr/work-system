"""Use a clean checkout and leave all app UI and transport code intact."""
from pathlib import Path
import subprocess, shutil
root=Path("apps/mobile")
here=Path(__file__).resolve().parent
flow=root/"ios/WorkSystemUITests/PhoneFlow.swift"
original=flow.read_text()
prefix=original[:original.index("final class PhoneFlow: XCTestCase")]
prefix=prefix.replace('            email.tap()\n            wait(app.keyboards.firstMatch, "Email keyboard")',r'''            // The current keyboard can disappear one frame after the next
            // form has appeared. A tap then dismisses the old keyboard only.
            let keyboard = app.keyboards.firstMatch
            let fieldAnchor = CGVector(dx: 0.35, dy: 0.5)
            email.coordinate(withNormalizedOffset: fieldAnchor).tap()
            if !keyboard.waitForExistence(timeout: 6) {
                email.coordinate(withNormalizedOffset: fieldAnchor).tap()
            }''').replace('            field.tap()\n            field.typeText(password)\n            exact("Sign in")',r'''            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.6))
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
            exact("Sign in")''')
prefix=prefix.replace('            print(app.debugDescription)','            print("Missing",name)').replace('                if !alternate { capture("01-connect") }','').replace('            if !alternate { capture("02-sign-in") }','').replace('                if !button("discussion").exists { capture("80-home-loading") }','')
prefix=prefix.replace('                address.tap()\n                address.typeText(origin)',r'''                let addressKeyboard = app.keyboards.firstMatch
                let target = address.coordinate(withNormalizedOffset: CGVector(dx:0.38,dy:0.5))
                target.tap()
                if !addressKeyboard.waitForExistence(timeout:8) { target.tap() }
                wait(addressKeyboard,"Address keyboard")
                address.typeText(origin)''')
method=(here/"Flow.swift").read_text()
assert "try recordRefusal()" in method
flow.write_text(prefix+method+"\n"+(here/"Observe.swift").read_text()+"\n")
bridge=root/"scripts/run-xctest.py"
code=bridge.read_text()
start=code.index("fixture = {")
end=code.index("for target in targets:",start)
bridge.write_text(code[:start]+'''fixture = {key: os.environ.pop(key) for key in [
    "MOBILE_TEST_ORIGIN", "MOBILE_TEST_PASSWORD", "MOBILE_ISSUE_OBSERVER",
    "MOBILE_ISSUE_DRAFT", "MOBILE_ISSUE_KIND",
]}
'''+code[end:])
shutil.copyfile(here/"issue-phone.ts",root/"e2e/issue-phone.ts")
shutil.copyfile(here/"iphone.spec.ts",root/"e2e/ios.spec.ts")
# This driver uses the same simulator build as the main suite.
script=root/"scripts/simulator.sh"
s=script.read_text()
start=s.index("ditto -c -k")
end=s.index("xcrun simctl bootstatus",start)
script.write_text(s[:start]+s[end:])
subprocess.run(["git","diff","--exit-code","--","apps/mobile/src","apps/mobile/ios/WorkSystem","apps/mobile/public","apps/server","packages"],check=True)
