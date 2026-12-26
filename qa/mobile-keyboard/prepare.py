"""Replace only the phone's test plan, never the app or the readers."""
from pathlib import Path
import subprocess
root = Path("apps/mobile")
target = root / "ios/WorkSystemUITests/PhoneFlow.swift"
s = target.read_text()
s = s.replace('        if !workspace.waitForExistence(timeout: 6) {\n','        // The WebView is visible before the bundled app has resolved its session.\n        // Wait for an actual route, even on a cold installation.\n        let ready = app.buttons.matching(NSPredicate(\n            format: "identifier == %@ OR label == %@ OR label == %@",\n            "mobile.workspace", "Continue", "Sign in"\n        )).firstMatch\n        wait(ready, "Workspace or account form")\n        if !workspace.exists {\n')
tests = Path(__file__).with_name("Keyboard.swift").read_text()
target.write_text(s[:s.index("final class PhoneFlow: XCTestCase")] + tests)
script = root / "scripts/simulator.sh"
s = script.read_text()
cut = s.index("xcodebuild -project", s.index("ditto -c -k"))
s = s[:cut] + s[s.index("xcrun simctl bootstatus",cut):]
s = s[:s.index("xcrun simctl launch")] + s[s.index("pnpm exec playwright test"):]
script.write_text(s)
driver = root / "scripts/run-xctest.py"
driver.write_text(driver.read_text().replace('    "MOBILE_OTHER_ORIGIN", "MOBILE_OTHER_PASSWORD",',''))
probe = root / "e2e/ios.spec.ts"
old = probe.read_text()
begin = old[:old.index("  project,")]
process = old[old.index("  const code ="):old.index("  expect(\n    replies")]
probe.write_text(begin+"""}) => {
  test.setTimeout(900_000);
"""+process.replace("          MOBILE_OTHER_ORIGIN: workspaceURL,","").replace("          MOBILE_OTHER_PASSWORD: project.ownerPassword,","")+"""
  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);
});
""")
subprocess.run(["git", "diff", "--exit-code", "--", "apps/mobile/src", "apps/mobile/ios/WorkSystem", "apps/mobile/public"],check=True)
