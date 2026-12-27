"""Replace only the phone's test plan, never the app or the readers."""
import os
from pathlib import Path
import subprocess
root = Path("apps/mobile")
target = root / "ios/WorkSystemUITests/PhoneFlow.swift"
s = target.read_text()
s = s.replace("""                address.tap()
                address.typeText(origin)""","""                func focusAddress() {
                    address.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).tap()
                }
                focusAddress()
                if !app.keyboards.firstMatch.waitForExistence(timeout: 10) { focusAddress() }
                if !app.keyboards.firstMatch.waitForExistence(timeout: 12) {
                    capture("missing-address-keyboard")
                    throw NSError(domain: "Simulator did not open the keyboard", code: 1)
                }
                address.typeText(origin)
                wait(web.textFields.matching(NSPredicate(format: "value == %@", origin)).firstMatch, "Workspace address entered")
                wait(web.descendants(matching: .any).matching(
                    NSPredicate(format: "label BEGINSWITH %@", "I trust this network")
                ).firstMatch, "Local network confirmation")
                capture("88-local-confirm")""")
reading = os.environ.get("MOBILE_STUDY", "reading") == "reading"
feedback = os.environ.get("MOBILE_STUDY") == "feedback"
tests = Path(__file__).with_name("Feedback.swift" if feedback else "Reading.swift" if reading else "Keyboard.swift").read_text()
extra = Path(__file__).with_name("ExtraScreens.swift").read_text() if os.environ.get("EXTRA_SCREENS") else ""
if reading and os.environ.get("STUDY_RETAKES"):
    for name in ["BDirect", "CDirectDraft", "DEmoji", "FShare", "ILongPress"]:
        tests = tests.replace("func test" + name + "(", "func prior" + name + "(")
tests = tests.rstrip()[:-1] + "\n"+extra+"}\n"
target.write_text(s[:s.index("final class PhoneFlow: XCTestCase")] + tests)
script = root / "scripts/simulator.sh"
s = script.read_text()
cut = s.index("xcodebuild -project", s.index("ditto -c -k"))
s = s[:cut] + s[s.index("xcrun simctl bootstatus",cut):]
script.write_text(s)
driver = root / "scripts/run-xctest.py"
motion = Path(__file__).with_name("motion.py").read_text()
driver.write_text(motion+"\n"+driver.read_text().replace('    "MOBILE_OTHER_ORIGIN", "MOBILE_OTHER_PASSWORD",','').replace('for target in targets:', 'fixture["MOBILE_MOTION"] = motion_url\nfor target in targets:'))
probe = root / "e2e/ios.spec.ts"
old = probe.read_text()
begin = old[:old.index("  project,")]
process = old[old.index("  const code ="):old.index("  expect(\n    replies")]
probe.write_text(begin+"""}) => {
  test.setTimeout(1_650_000);
"""+process.replace("          MOBILE_OTHER_ORIGIN: workspaceURL,","").replace("          MOBILE_OTHER_PASSWORD: project.ownerPassword,","")+"""
  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);
});
""")
if reading:
    probe.write_text(probe.read_text().replace(
        '  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);',
        """  const first="Please check the delivery date.";
  const next="I will check the numbers here.";
  function selected(rows: typeof replies.threads) {
    return rows.filter((v)=> v.body===first||v.body===next).map(v=>[v.body,v.sendToChannel]);
  }
  expect(selected(replies.threads)).toEqual([[first,true],[next,false]]);
  const channel=c.listThreads.output.parse(await scenario.guest(c.listThreads.name,{channelId:scenario.channelId}));
  expect(selected(channel.threads)).toEqual([[first,true]]);"""))
if feedback:
    mock = root / "e2e/server.mjs"
    samples = mock.read_text()
    start = samples.index("function exerciseRecovery() {")
    end = samples.index('  process.send?.("recovery-ready");',start)
    mock.write_text(samples[:start]+"""function exerciseRecovery() {
  server.beforeNextCommand("thread.create", async () => {
    await delay(8000);
    return Response.json(
      { error: { code: "unavailable", message: "The connection was interrupted." } },
      { status: 503 },
    );
  });
"""+samples[end:])
    probe.write_text(probe.read_text().replace("  const code =", """
  expect(await scenario.exerciseRecovery()).toBe("recovery-ready");
  const code =""").replace(
        '  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);',
        """  expect(replies.threads.filter((v)=>v.body==="I will check the June numbers.")).toHaveLength(1);
  console.log("Media response codes", scenario.mediaResponses);
  expect(scenario.mediaResponses).toEqual(expect.arrayContaining([413,200,204]));"""))
subprocess.run(["git", "diff", "--exit-code", "--", "apps/mobile/src", "apps/mobile/ios/WorkSystem", "apps/mobile/public"],check=True)
