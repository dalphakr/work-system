from pathlib import Path
import subprocess,os
here=Path(__file__).resolve().parent
root=Path("apps/mobile")
subprocess.run(["git","apply","--unidiff-zero",str(here/"test.patch")],check=True)
tag=os.environ["STREAM_BUILD"]
if tag=="concurrent":
    subprocess.run(["git","apply",str(here/"stream.patch")],check=True)
else:
    assert tag=="original"
test=root/"e2e/ios.spec.ts"
source=test.read_text()
# Run only the peer case, without the simulated send failure or workspace change.
source=source.replace('  expect(await scenario.exerciseRecovery()).toBe("recovery-ready");','')
start=source.index('  expect(\n    replies.threads.filter((v) => v.body === "Please confirm')
end=source.index('  expect(\n    replies.threads.filter(\n',start)
test.write_text(source[:start]+source[end:source.index('  const other = c.listReplies.output')]+ '});\n')
flow=root/"ios/WorkSystemUITests/PhoneFlow.swift"
s=flow.read_text()
s=s[:s.index('    @MainActor\n    func test01Account')] + s[s.index('    @MainActor\n    func test14LiveReply'):s.index('    @MainActor\n    func test15ChangeWorkspace')]+'}\n'
if tag=='original':
    # Preserve the original device's last visible state even on a timeout.
    s=s.replace('        p.text("The schedule is confirmed.")', '''        let delivered=p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@","The schedule is confirmed.")).firstMatch.waitForExistence(timeout:16)
        print("ACTUAL_DELIVERY",delivered)''')
flow.write_text(s)
script=root/"scripts/simulator.sh"
s=script.read_text()
script.write_text(s[:s.index('ditto -c -k')]+s[s.index("xcrun simctl bootstatus"):])
subprocess.run(["git","diff","--exit-code","--","apps/mobile/src","apps/mobile/public","apps/server","packages"],check=True)
