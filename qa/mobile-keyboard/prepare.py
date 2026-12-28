"""Replace only the phone's test plan, never the app or the readers."""
import os
from pathlib import Path
import subprocess
root = Path("apps/mobile")
target = root / "ios/WorkSystemUITests/PhoneFlow.swift"
s = "import UIKit\n" + target.read_text()
s = s.replace("                address.typeText(origin)", """                address.typeText(origin)
                wait(web.textFields.matching(NSPredicate(format: "value == %@", origin)).firstMatch, "Workspace address entered")
                let trust = wait(web.switches.matching(
                    NSPredicate(format:"label BEGINSWITH %@", "I trust this network")
                ).firstMatch, "Consent for HTTP")
                XCTAssertNotEqual(trust.value as? String, "1")
                XCTAssertFalse(wait(web.buttons["Continue"].firstMatch, "Continue").isEnabled)
                capture("88-local-confirm")""")
activity = os.environ.get("MOBILE_STUDY") == "activity"
reading = os.environ.get("MOBILE_STUDY", "reading") == "reading"
recording = os.environ.get("MOBILE_STUDY") == "recording"
context = os.environ.get("MOBILE_STUDY") == "context"
feedback = recording or os.environ.get("MOBILE_STUDY") == "feedback"
public_record = os.environ.get("MOBILE_STUDY") == "entity"
playback = os.environ.get("MOBILE_STUDY") == "playback" or public_record
tests = Path(__file__).with_name("Activity.swift" if activity else "Playback.swift" if playback else "Feedback.swift" if feedback or context else "Reading.swift" if reading else "Keyboard.swift").read_text()
extra = Path(__file__).with_name("ExtraScreens.swift").read_text() if os.environ.get("EXTRA_SCREENS") else ""
if public_record:
    tests = tests[:tests.index("    @MainActor\n    private func player")] + "}\n"
if os.environ.get("MOBILE_STUDY") == "rooms":
    tests = Path(__file__).with_name("Rooms.swift").read_text()
if recording:
    screens = Path(__file__).with_name("ExtraScreens.swift").read_text()
    extra = screens[screens.index("    @MainActor\n    func testEEmptySearch"):]
    tests = "final class PhoneFlow: XCTestCase {\n" + tests[tests.index("    @MainActor\n    func testBSizeLimit"):tests.index("    @MainActor\n    func testDEditContext")] + "}\n"
if context:
    tests = "final class PhoneFlow: XCTestCase {\n" + tests[tests.index("    @MainActor\n    func testDEditContext"):]
    tests = tests.replace('if ProcessInfo.processInfo.environment["MOBILE_CONTEXT_RESET"] == "1" {', 'do {')
if reading and os.environ.get("STUDY_RETAKES"):
    for name in ["BDirect", "CDirectDraft", "FShare", "GMembership", "HMention", "ILongPress", "JFiltersWithTwoRules", "KReadAttribution", "CFeedActions", "DGroup"]:
        tests = tests.replace("func test" + name + "(", "func prior" + name + "(")
        extra = extra.replace("func test" + name + "(", "func prior" + name + "(")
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
if feedback or (playback and not public_record):
    s = s.replace("pnpm exec playwright test", "export MOBILE_MEDIA_LIMITS=1\npnpm exec playwright test")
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
# Keep the pinned XCTest launch and result check. These plans use one workspace
# and never call the main suite's peer callbacks or alternate workspace.
begin = old[:old.index("  project,")]
process = old[old.index("    const child = spawn("):old.index("    expect.soft(posted)")]
process = "".join(line for line in process.splitlines(True)
                  if not line.strip().startswith(("MOBILE_TEST_PEER:", "MOBILE_OTHER_")))
replies = old[old.index("  const replies ="):old.index("  expect(\n    replies")]
setup = ""
checks = '  expect(replies.threads.filter((v)=>v.body==="한글")).toHaveLength(1);'
if os.environ.get("MOBILE_STUDY") in ("guide", "photo"):
    assert 'app.get("/api/avatars/:id"' in Path("apps/server/test/command-http.fixture.mjs").read_text()
    if os.environ.get("MOBILE_STUDY") == "photo":
        checks = '  expect(replies.threads.length).toBeGreaterThan(0);'
if playback:
    # Use the existing invited peer and the public-reader fixture, including
    # its server-side check of the customer on order 1001.
    target.write_text(target.read_text().replace('"jinsu@example.test"', '"anna@example.test"'))
    begin = 'import { publicReader } from "./public-database";\n' + begin
    setup = "  const { membership } = await publicReader(scenario);"
    process = process.replace("scenario.password", "scenario.peerPassword")
    checks = """  expect((await membership())?.my_role).toBeNull();
  console.log("Server media responses", scenario.mediaResponses);
  expect(scenario.mediaResponses).toEqual(expect.arrayContaining([200,204]));"""
if public_record:
    checks = """  expect((await membership())?.my_role).toBeNull();"""
if reading:
    checks = """  const first="Please check the delivery date.";
  const next="I will check the numbers here.";
  function selected(rows: typeof replies.threads) {
    return rows.filter((v)=> v.body===first||v.body===next).map(v=>[v.body,v.sendToChannel]);
  }
  expect(selected(replies.threads)).toEqual([[first,true],[next,false]]);
  const channel=c.listThreads.output.parse(await scenario.guest(c.listThreads.name,{channelId:scenario.channelId}));
  expect(selected(channel.threads)).toEqual([[first,true]]);"""
if os.environ.get("MOBILE_STUDY") == "rooms":
    checks = """  const exact = c.listDirect.output.parse(await scenario.owner(c.listDirect.name, {memberIds:[scenario.peerId,scenario.minaId]}));
  expect(exact).toHaveLength(2);
  const added = exact.find(group => group.groupName === "Budget review");
  expect(added?.id).toBeTruthy();
  const sent = c.listThreads.output.parse(await scenario.guest(c.listThreads.name,{channelId:added?.id}));
  expect(sent.threads.map(post => post.body)).toEqual(["This review has its own conversation."]);
  const restored = c.listChannels.output.parse(await scenario.owner(c.listChannels.name, {})).find(channel => channel.name === "announcements");
  expect(restored?.archived).toBe(false);
  expect(replies.threads.filter(post => post.body.includes("The first column should stay visible."))).toHaveLength(1);"""
if activity:
    setup = """  const count = async () => c.summary.output.parse(await scenario.owner(c.summary.name, {})).notifications;
  expect(await count()).toBeGreaterThan(0);"""
    checks = """  expect(await count()).toBe(0);"""
if feedback:
    # Keep the first large transfer pending until XCTest can exercise Back.
    # The installed client, bytes, identity check and real media handler stay intact.
    fixture = Path("apps/server/test/command-http.fixture.mjs")
    listener = fixture.read_text()
    anchor = "  registerProjectMediaHttp(app, db, registry, requestState);"
    assert listener.count(anchor) == 1
    listener = listener.replace(anchor, """  let delayFirstAudio = true;
  app.use("/api/project-media", async (c, next) => {
    if (delayFirstAudio && c.req.method === "POST" &&
        (await c.req.raw.clone().json()).path === "assets/Long recording.wav") {
      delayFirstAudio = false;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 17000);
        c.req.raw.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
    return next();
  });
""" + anchor)
    fixture.write_text(listener)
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
    begin = 'import { contextCommands } from "@work-system/protocol/context";\n' + begin
    setup = """  const threadId = scenario.threadId;
  const initial = "Ask [@Anna Park](member://" + scenario.peerId + ") about [README.md](/projects/" + scenario.projectId + "/files/README.md).";
  const original = async () => c.getThread.output.parse(await scenario.guest(c.getThread.name, {threadId})).thread.body;
  const sourceBody = await original();
  const part = "preceding";
  await scenario.guest(contextCommands.editThread.name,{threadId,part,summary:initial});
  expect(await scenario.exerciseRecovery()).toBe("recovery-ready");"""
    checks = """  expect(replies.threads.filter((v)=>v.body==="I will check the June numbers.")).toHaveLength(1);
  expect(await original()).toBe(sourceBody);
  const after = contextCommands.getThread.output.parse(await scenario.guest(contextCommands.getThread.name, {threadId,parts:[part],summariesOnly:true,excludePrivateThreads:true}));
  expect(after.summaries.preceding).toMatchObject({summary:initial+" Review it.", editedBy:scenario.memberId});
  console.log("Media response codes", scenario.mediaResponses);
  expect(scenario.mediaResponses).toEqual(expect.arrayContaining([413,200,204]));"""
if recording:
    setup = ""
    checks = """  console.log("Media response codes", scenario.mediaResponses);
  expect(scenario.mediaResponses).toEqual(expect.arrayContaining([413,200,204]));"""
if context:
    begin = 'import { contextCommands } from "@work-system/protocol/context";\n' + begin
    setup = """  const threadId = scenario.threadId;
  const initial = "Ask [@Anna Park](member://" + scenario.peerId + ") about [README.md](/projects/" + scenario.projectId + "/files/README.md).";
  const original = async () => c.getThread.output.parse(await scenario.guest(c.getThread.name, {threadId})).thread.body;
  const sourceBody = await original();
  const part = "preceding";
  await scenario.guest(contextCommands.editThread.name,{threadId,part,summary:initial});"""
    checks = """  expect(await original()).toBe(sourceBody);
  const after = contextCommands.getThread.output.parse(await scenario.guest(contextCommands.getThread.name, {threadId,parts:[part],summariesOnly:true,excludePrivateThreads:true}));
  expect(after.summaries.preceding?.editedBy).toBeNull();
  expect(replies.threads.some((v)=>v.body==="Draft for the team.")).toBe(false);"""
probe.write_text(begin + "}) => {\n  test.setTimeout(1_650_000);\n" + setup + "\n"
                 + process + replies + checks + "\n});\n")
subprocess.run(["git", "diff", "--exit-code", "--", "apps/mobile/src", "apps/mobile/ios/WorkSystem", "apps/mobile/public"],check=True)
