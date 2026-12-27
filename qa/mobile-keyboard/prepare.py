"""Replace only the phone's test plan, never the app or the readers."""
import os
from pathlib import Path
import subprocess
root = Path("apps/mobile")
target = root / "ios/WorkSystemUITests/PhoneFlow.swift"
s = "import UIKit\n" + target.read_text()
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
playback = os.environ.get("MOBILE_STUDY") == "playback"
tests = Path(__file__).with_name("Playback.swift" if playback else "Feedback.swift" if feedback else "Reading.swift" if reading else "Keyboard.swift").read_text()
extra = Path(__file__).with_name("ExtraScreens.swift").read_text() if os.environ.get("EXTRA_SCREENS") else ""
if reading and os.environ.get("STUDY_RETAKES"):
    for name in ["BDirect", "CDirectDraft", "DEmoji", "FShare", "ILongPress"]:
        tests = tests.replace("func test" + name + "(", "func prior" + name + "(")
if os.environ.get("MOBILE_STUDY") == "guide":
    tests = tests[:tests.index('        phone.capture("06-delivered")')] + '        phone.capture("06-delivered")\n' + Path(__file__).with_name("Guide.swift").read_text() + "\n}\n"
if os.environ.get("MOBILE_STUDY") == "photo":
    guide = Path(__file__).with_name("Guide.swift").read_text()
    tests = "final class PhoneFlow: XCTestCase {\n"+guide[guide.rindex("    @MainActor"):]+"\n}\n"
tests = tests.rstrip()[:-1] + "\n"+extra+"}\n"
target.write_text(s[:s.index("final class PhoneFlow: XCTestCase")] + tests)
script = root / "scripts/simulator.sh"
s = script.read_text()
cut = s.index("xcodebuild -project", s.index("ditto -c -k"))
s = s[:cut] + s[s.index("xcrun simctl bootstatus",cut):]
if os.environ.get("MOBILE_STUDY") in ("guide","photo"):
    at=s.index('xcrun simctl bootstatus "$device"')
    at=s.index("\n", at)+1
    s=s[:at]+"""printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGP4z8AARwzIHABvqgf5gNwAKAAAAABJRU5ErkJggg==' | base64 -D > "$base/photo.png"
xcrun simctl addmedia "$device" "$base/photo.png"
"""+s[at:]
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
if os.environ.get("MOBILE_STUDY") == "photo":
    harness = Path("apps/server/test/command-http.fixture.mjs")
    auth = harness.read_text()
    assert 'registerProjectMediaHttp(app, db, requestState);' in auth
    if "/api/avatars/:id" not in auth:
        # Older versions register the handler inline. Take the exact route
        # from the pinned server and expose it in the isolated test process.
        source = Path("apps/server/src/start.ts").read_text()
        begin = source.index('app.get("/api/avatars/:id"')
        end = source.index('app.all("/api/*"',begin)
        route = source[begin:end].replace("database.db.transaction","db.transaction")
        assert "await principal(tx, state)" in route and "from(avatars)" in route
        deps = """import { avatars } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";
import { CommandError } from "../src/registry.ts";
"""
        route_at = auth.index('  // The CLI download')
        harness.write_text(deps+auth[:route_at]+route+auth[route_at:])
    probe.write_text(probe.read_text().replace(
        '  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);',
        '  expect(replies.threads.length).toBeGreaterThan(0);'))
if playback:
    # Sign in as a workspace member who has not joined Warehouse.
    target.write_text(target.read_text().replace('"jinsu@example.test"', '"anna@example.test"'))
    fixture = root / "e2e/samples.ts"
    seed = fixture.read_text()
    assert seed.count("password: randomUUID(),") == 1
    seed = seed.replace("password: randomUUID(),", 'password: email === "anna@example.test" ? readerSecret : randomUUID(),')
    seed = seed.replace('const peerId = await invite(', 'const readerSecret = randomUUID(); const peerId = await invite(')
    seed = seed.replace('const database = await table(owner, memberId);', """const database = await table(owner, memberId);
      const current = async () => rdbCommands.list.output.parse(
        await guest(rdbCommands.list.name,{})).rdbs.find((item) => item.id === database);
      if ((await current())?.visibility !== "public")
        await owner("rdb.update", {rdbId:database,visibility:"public"});
      if ((await current())?.my_role)
        await guest(rdbCommands.leave.name,{rdbId:database});
      if ((await current())?.my_role !== null)
        throw Error("Expected a public database.");
      const visible = await guest("table.rows", {rdb:database, schema:"sales", table:"orders"});
      if (!visible.rows.some((v) => v.values.customer === "Anna Park"))
        throw Error("Expected at least one public row.");""")
    seed = seed.replace("        password,\n        memberId,", "        password:readerSecret,\n        memberId,")
    assert "password:readerSecret" in seed
    fixture.write_text(seed)
    probe.write_text(probe.read_text().replace(
        '  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);',
        """  console.log("Server media responses", scenario.mediaResponses);
  expect(scenario.mediaResponses).toEqual(expect.arrayContaining([200,204]));"""))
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
