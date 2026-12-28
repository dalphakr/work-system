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
if os.environ.get("MOBILE_STUDY") in ("reader", "destination", "linked", "resting", "proposal", "received", "larger"):
    # These studies verify signed-in tasks only. Do not take redundant
    # screenshots during the first keyboard and system WebView transitions.
    for name in ["01-connect", "02-sign-in", "88-local-confirm"]:
        s = s.replace('if !alternate { capture("' + name + '") }', "")
        s = s.replace('capture("' + name + '")', "")
    s = "\n".join(line.rstrip() for line in s.splitlines()) + "\n"
activity = os.environ.get("MOBILE_STUDY") == "activity"
reading = os.environ.get("MOBILE_STUDY", "reading") == "reading"
recording = os.environ.get("MOBILE_STUDY") == "recording"
context = os.environ.get("MOBILE_STUDY") == "context"
feedback = recording or os.environ.get("MOBILE_STUDY") == "feedback"
public_record = os.environ.get("MOBILE_STUDY") == "entity"
playback = os.environ.get("MOBILE_STUDY") == "playback" or public_record
tests = Path(__file__).with_name("Activity.swift" if activity else "Playback.swift" if playback else "Feedback.swift" if feedback or context else "Reading.swift" if reading else "Keyboard.swift").read_text()
extra = Path(__file__).with_name("ExtraScreens.swift").read_text() if os.environ.get("EXTRA_SCREENS") else ""
if os.environ.get("MOBILE_STUDY") in ("first", "reader"):
    tests = Path(__file__).with_name("First.swift").read_text()
if os.environ.get("MOBILE_STUDY") == "destination":
    tests = Path(__file__).with_name("Destination.swift").read_text()
if os.environ.get("MOBILE_STUDY") == "linked":
    tests = Path(__file__).with_name("LinkedIssue.swift").read_text()
if os.environ.get("MOBILE_STUDY") == "larger":
    tests = Path(__file__).with_name("Larger.swift").read_text()
if os.environ.get("MOBILE_STUDY") == "received":
    tests = Path(__file__).with_name("Received.swift").read_text()
if os.environ.get("MOBILE_STUDY") == "resting":
    # Reuse the existing signed-in draft with the keyboard down. The main
    # suite checks the same native menu with the keyboard still visible.
    draft = Path(__file__).with_name("Return.swift").read_text()
    tests = draft[:draft.index("\n    }\n",draft.index("private func finishEditing"))+7] + draft[draft.index("    @MainActor\n    func testCReply"):]
    for name in ["47-also-send","49-formatting","50-issue-settings","44-file-picker"]:
        tests = tests.replace('        p.capture("'+name+'")\n', "")
if public_record:
    tests = tests[:tests.index("    @MainActor\n    private func player")] + "}\n"
if os.environ.get("MOBILE_STUDY") == "return":
    tests = Path(__file__).with_name("Return.swift").read_text()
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
if os.environ.get("MOBILE_STUDY") == "proposal":
    tests = Path(__file__).with_name("Proposals.swift").read_text()
tests = tests.rstrip()[:-1] + "\n"+extra+"}\n"
target.write_text(s[:s.index("final class PhoneFlow: XCTestCase")] + tests)
script = root / "scripts/simulator.sh"
s = script.read_text()
cut = s.index("xcodebuild -project", s.index("ditto -c -k"))
s = s[:cut] + s[s.index("xcrun simctl bootstatus",cut):]
if feedback or (playback and not public_record):
    s = s.replace("pnpm exec playwright test", "export MOBILE_MEDIA_LIMITS=1\npnpm exec playwright test")
if os.environ.get("MOBILE_STUDY") in ("guide","photo","received"):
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
if os.environ.get("MOBILE_STUDY") == "return":
    checks = """  expect(replies.threads.filter((v)=>v.body==="Please confirm the changes.")).toHaveLength(1);
  const activeGroups = c.listDirect.output.parse(await scenario.owner(c.listDirect.name, {memberIds:[scenario.peerId,scenario.minaId]}));
  expect(activeGroups.map(room => room.groupName)).toEqual(["Launch team"]);
  const rooms = c.listChannels.output.parse(await scenario.owner(c.listChannels.name, {}));
  for (const name of ["announcements","announcements-on-tour"]) expect(rooms.filter(room=>room.name===name)).toHaveLength(1);"""
if os.environ.get("MOBILE_STUDY") == "resting":
    checks = '  expect(replies.threads.filter((v)=>v.body==="Please confirm the changes.")).toHaveLength(1);expect(replies.threads.some(v=>v.body.includes("pair with"))).toBe(false);'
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
if os.environ.get("MOBILE_STUDY") in ("first", "reader"):
    fixture = Path("apps/server/test/command-http.fixture.mjs")
    source = fixture.read_text()
    marker = '  app.use("/api/commands/*", async (c, next) => {'
    assert marker in source
    fixture.write_text(source.replace(marker, """  app.use("/api/commands/*", async (c, next) => {
    const path=c.req.path.split("/").at(-1);
    if (!["table.rows", "entity.get", "dataChannel.get", "fileChannel.get", "thread.create"].includes(path)) return next();
    const start=Date.now();
    await next();
    console.log("Phone reader response",path,c.res.status,Date.now()-start,"ms");
    if (path === "table.rows" && c.res.ok) process.send?.({gridReceipt:true});
  });
""" + marker, 1))
    sample = root/"e2e/samples.ts"
    source = sample.read_text()
    assert '    const mediaResponses: number[] = [];' in source
    source = source.replace('    const mediaResponses: number[] = [];', '''    const gridReceipts:number[] = [];
    child.on("message", (event:any)=>{if (event?.gridReceipt) gridReceipts.push(Date.now())});
    const mediaResponses: number[] = [];''')
    sample.write_text(source.replace("        origin: workspaceURL,", "        origin: workspaceURL, gridReceipts,"))
    peer = os.environ["MOBILE_STUDY"] == "reader"
    variant = "reader" if peer else "first"
    if peer:
        begin = 'import { tableCommands as tables } from "@work-system/protocol/rdb-structure";\nimport { publicReader } from "./public-database";\nimport { rdbCommands as rdb } from "@work-system/protocol/rdb";\n' + begin
        target.write_text(target.read_text().replace('"jinsu@example.test"', '"anna@example.test"'))
        setup = """  const { membership, address: rowTarget } = await publicReader(scenario);
  const switchVisibility = async (step:string) => {
    if (step === "longer") {
      const rows=tables.rows.output.parse(await scenario.owner(tables.rows.name, rowTarget));
      const anchor=rows.rows.find(record=>record.values.id==="1001")?.row_anchor;
      if(!anchor) throw Error("Order 1001 was not available.");
      for(let i=1;i<=9;i++){
        await scenario.owner(c.createThread.name,{id:randomUUID(),data_channel:rowTarget,row_anchor:anchor,body:"Delivery update "+i+" for the next dispatch."});
      }
      return;
    }
    if (step === "mention") {
      await scenario.owner(c.createThread.name,{id:randomUUID(),channelId:scenario.channelId,parentThreadId:scenario.threadId,body:"Please confirm the launch budget [@Anna Park](member://"+scenario.peerId+")"});
      return;
    }
    if (step !== "private" && step !== "public") throw Error("Unknown visibility");
    await scenario.owner(rdb.update.name,{rdbId:scenario.database,visibility:step});
    const current = await membership();
    if (step==="private") expect(current).toBeUndefined();
    else expect(current?.my_role).toBeNull();
  };"""
        process = process.replace("scenario.password","scenario.peerPassword")
        checks = '  expect(transitions).toEqual(["private","public","longer","mention"]);expect((await membership())?.my_role).toBeNull();expect(replies.threads.filter(r=>r.body.includes("Please confirm the launch budget"))).toHaveLength(1);expect(replies.threads.some(r=>r.body==="Checking the budget.")).toBe(false);'
    else:
        begin = 'import { fileCommentCommands as file } from "@work-system/protocol/file-comments";\nimport { dataChannelCommands as data } from "@work-system/protocol/data-channels";\nimport { tableCommands as tables } from "@work-system/protocol/rdb-structure";\n' + begin
        server=root/"e2e/server.mjs"
        marker='process.on("message", (message) => {'
        assert marker in server.read_text()
        server.write_text(server.read_text().replace(marker,Path(__file__).with_name("directories.txt").read_text()+marker+'\n  if(message?.directories){ void seedDirectories(message.directories);return; }'))
        sample=root/"e2e/samples.ts"
        marker='      await use({\n        origin: workspaceURL'
        assert marker in sample.read_text()
        sample.write_text(sample.read_text().replace(marker,'      const catalogs=receive();child.send({directories:memberId}); if(await catalogs!=="catalog-ready")throw Error("Missing directories.");\n'+marker))
        setup = """  const addr = {projectId:scenario.projectId, path:"assets/Campaign.pdf"};
  const d = {rdb:scenario.database,schema:"sales",table:"orders"};
  const rows = async()=>tables.rows.output.parse(await scenario.owner(tables.rows.name,d)).rows.map(v=>v.values);
  const before = await rows();
  const check = async (step:string) => {
    const review=step.startsWith("file-");
    const item=review
      ? file.get.output.parse(await scenario.owner(file.get.name,addr))
      : data.get.output.parse(await scenario.owner(data.get.name,d));
    if(step.endsWith("-writing")){
      expect(item.channelId).toBeNull();expect(item.threadCount).toBe(0);return;
    }
    expect(item.threadCount).toBe(1);expect(item.channelId).toBeTruthy();
    const original=review?"Can we share this report?":"Which order arrived first?";
    const posts=c.listThreads.output.parse(await scenario.owner(c.listThreads.name,{channelId:item.channelId})).threads;
    expect(posts.map(row=>row.body)).toEqual([original]);
    if (review) {
      const seen=c.listThreads.output.parse(await scenario.guest(c.listThreads.name,{channelId:item.channelId}));
      expect(seen.threads.map(row=>row.body)).toEqual([original]);
    } else expect(await rows()).toEqual(before);
  };"""
        checks = '  expect(transitions).toEqual(["file-writing","file-committed","table-writing","table-committed"]);'
    setup += """
  const initialPages = scenario.gridReceipts.length;
  const transitions:string[]=[];
  const prefix="/" + randomUUID() + "/"""+variant+"""";
  const listener = createServer(async(req,res)=>{
    if(req.method!=="POST"||!req.url?.startsWith(prefix + "/")){res.writeHead(404).end();return}
    const step=req.url.slice(prefix.length+1);
    try{
      if(step==="grid"){
        await expect.poll(()=>scenario.gridReceipts.length,{timeout:75000}).toBeGreaterThan(initialPages);
        res.writeHead(204).end();return;
      }
      await """+("switchVisibility" if peer else "check")+"""(step);
      transitions.push(step);console.log("Peer observed",step);
      res.writeHead(204).end();
    }catch(err){console.error(err);res.writeHead(500).end()}
  });
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  const address = listener.address();
  if (!address || typeof address==="string") throw Error("Missing study listener");
  try {
"""
    process = process.replace("MOBILE_TEST_ORIGIN: scenario.origin,", 'MOBILE_TEST_ORIGIN: scenario.origin, MOBILE_TEST_PEER:"http://127.0.0.1:"+address.port+prefix,')
    process += '  } finally {listener.closeAllConnections();listener.close();}\n'
if os.environ.get("MOBILE_STUDY") == "destination":
    begin = 'import { issueCommands } from "@work-system/protocol/projects";\n' + begin
    checks = """  const body = "## Confirm delivery dates";
  const history = async () => c.listReplies.output.parse(await scenario.guest(c.listReplies.name, { threadId: scenario.threadId })).threads.filter(v=>v.body===body);
  await expect.poll(async()=> (await history()).length).toBe(1);
  const [row] = await history();
  expect(row).toMatchObject({sendToChannel:false,parentThreadId:scenario.threadId});
  const issue = issueCommands.get.output.parse(await scenario.guest(issueCommands.get.name, {threadId: row.id, excludePrivateThreads:true}));
  expect(issue).toMatchObject({threadId:row.id,projectId:scenario.projectId,status:"todo"});
  const room = c.listThreads.output.parse(await scenario.guest(c.listThreads.name,{channelId:scenario.channelId}));
  expect(room.threads.filter(v=>v.body===body||v.id===row.id)).toHaveLength(0);
  expect(replies.threads.filter(v => v.body.includes("Confirm delivery dates"))).toHaveLength(1);
  expect(replies.threads.some(v => v.body.includes("courier") || v.body.includes("weight first."))).toBe(false);"""
if os.environ.get("MOBILE_STUDY") == "linked":
    begin = 'import { issueCommands } from "@work-system/protocol/projects";\n' + begin
    checks = """  const title = "Check the corrected total in";
  const history = c.listReplies.output.parse(await scenario.guest(c.listReplies.name, {threadId:scenario.threadId})).threads.filter(v=>v.body.includes(title));
  expect(history).toHaveLength(1);
  const [row] = history;
  expect(row).toMatchObject({parentThreadId: scenario.threadId, isIssue: true, sendToChannel:false, file_mentions: [{projectId: scenario.projectId, path:"assets/Campaign.pdf"}]});
  const issue = issueCommands.get.output.parse(await scenario.guest(issueCommands.get.name, {threadId:row.id,excludePrivateThreads:true}));
  expect(issue).toMatchObject({threadId:row.id,projectId:scenario.projectId,status:"todo"});
  const room = c.listThreads.output.parse(await scenario.guest(c.listThreads.name,{channelId:scenario.channelId}));
  expect(room.threads.some(v=>v.body.includes(title)||v.id===row.id)).toBe(false);
  expect(replies.threads.filter(v=>v.id===row.id)).toHaveLength(1);"""
if os.environ.get("MOBILE_STUDY") == "proposal":
    server = root / "e2e/server.mjs"
    setupFile = root / "e2e/samples.ts"
    server.write_text(server.read_text().replace('function linkOnEdit({', 'function linkOnEdit({\n  proposals,').replace('          changes: [', '          changes: proposals ?? [',1))
    text = setupFile.read_text()
    at = text.index("        linkOnEdit(kind, state) {")
    end = text.index("\n              projectId,", at)
    setupFile.write_text(text[:at] + "        async linkOnEdit(kind, state) {\n          const proposals = [];\n          const common={rdb:database,branch:\"original\",local_changes:[]};\n          for(const [cmd,args] of [\n            [\"schema.create\",{schema:\"marketing\"}],\n            [\"comment.set\",{schema:\"sales\",table:\"orders\",description:\"Sale orders by campaign\"}],\n            [\"entity.save\",{name:\"customers\",definition:{display_name:\"Customers\",description:\"Buyers from active campaigns\",synonyms:[],key_schema:\"sales\",key_table:\"orders\",key_columns:[\"id\"],label_column:\"customer\"}}],\n            [\"metricView.save\",{name:\"Monthly revenue\",yaml:\"base: sales.orders\\ndimensions:\\n  region: region\\nmetrics:\\n  revenue:\\n    label: Net revenue\\n    sql: sum(total)\\n\"}],\n          ] as const){\n           const {changes}=await owner(cmd,{...common,...args});\n           for(const {branch,...entry} of changes){\n             proposals.push({...entry,id:id(),targetId:entry.targetId??id(),seq:proposals.length+1,version:1,recordedBy:memberId,recordedAgent:null,recordedAt:new Date().toISOString()});\n           }\n          }\n          console.log(\"Unapplied server proposals\",proposals.map(entry=>[entry.op,entry.name]));\n          const result = receive();\n          child.send({\n            linkOnEdit: {\n              proposals," + text[end:])
    begin = """import { publicReader } from "./public-database";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { issueCommands, pullCommands } from "@work-system/protocol/projects";
import { tableCommands } from "@work-system/protocol/rdb-structure";
""" + begin
    target.write_text(target.read_text().replace('"jinsu@example.test"', '"anna@example.test"'))
    process = process.replace("scenario.password","scenario.peerPassword")
    setup = """  const s = scenario;
  const {membership} = await publicReader(s);
  const orders=async()=>tableCommands.rows.output.parse(await s.guest(tableCommands.rows.name,{rdb:s.database,schema:"sales",table:"orders",excludePrivateThreads:true}));
  const baseline=await orders();
  expect(await s.linkOnEdit("data","open")).toBe("link-ready");
  await expect(s.owner(issueCommands.update.name,{threadId:s.threadId,status:"closed",issueOnly:true})).rejects.toThrow(/409/);
  const {dataPull}=pullCommands.list.output.parse(await s.owner(pullCommands.list.name,{issueId:s.threadId,includeDataPull:true}));
  if(!dataPull)throw Error("Missing data pull");
  const proposal=async()=>dataPullCommands.get.output.parse(await s.guest(dataPullCommands.get.name,{pullRequestId:dataPull.threadId,includeConflicts:true,includeReviewState:true}));
  const original = await proposal();
  const db = original.databases[0];
  if(db?.access!=="visible") throw Error("Expected a readable public database");
  expect(db.targets.map(t=>t.targetKind).sort()).toEqual(["entity","metric_view","schema","table"]);
  expect(db.targets.every(t=>t.structureChanged)).toBe(true);
"""
    checks = """  expect(await proposal()).toEqual(original);
  expect((await orders()).rows).toEqual(baseline.rows);
  expect((await membership())?.my_role).toBeNull();"""
if os.environ.get("MOBILE_STUDY") in ("received", "larger"):
    setup = r"""  const fileId = randomUUID();
  const issueId = randomUUID();
  const report = "JuneBudget2026Drop2FinalPresentation서울캠페인현장비용및지역별최종집행금액상세검토요청.md";
  const bytes = Buffer.from("# Campaign\n\nThe full report follows the latest project budget.");
  await scenario.guest(c.upload.name,{id:fileId,name:report,size:bytes.length,offset:0,data:bytes.toString("base64")});
  const message = "Confirm the cost of the launch materials. [Campaign.pdf](/projects/DSH/files/assets/Campaign.pdf)\n\n["+report+"](attachment://"+fileId+")";
  await scenario.guest(c.createThread.name, {
    id:issueId,channelId:scenario.channelId,parentThreadId:scenario.threadId,body:message,
    issue:{title:"Verify the revised amounts before approving the June campaign",status:"todo",priority:"none"}
  });"""
    checks = """  const incoming=replies.threads.filter(t => t.id===issueId);
  expect(incoming).toHaveLength(1);
  expect(incoming[0]).toMatchObject({isIssue:true,body:message,sendToChannel:false});
  const other=c.listReplies.output.parse(await scenario.guest(c.listReplies.name,{threadId:scenario.threadId}));
  const delivery=other.threads.filter(t=>t.body.includes("Check the marked image"));
  expect(delivery).toHaveLength(1);
  expect(delivery[0].body.match(/attachment:\\/\\//g)).toHaveLength(1);
  expect(delivery[0].sendToChannel).toBe(false);
  console.log("Received one linked Issue and returned one photo to the same thread.");"""
if os.environ.get("MOBILE_STUDY") == "larger":
    # Font preference belongs only to this test's disposable simulator.
    begin = begin.replace("import { spawn }", "import { spawn, execFileSync }")
    setup += r"""
  const prefix = "/"+randomUUID();
  let scaled=false;
  const listener=createServer((req,res)=>{
    if (req.method!=="POST"||req.url!==prefix+"/large"||scaled) {res.writeHead(404).end();return;}
    try {
      const device=process.env.MOBILE_SIMULATOR_ID;
      if(!device)throw Error("No isolated iPhone");
      execFileSync("xcrun",["simctl","ui",device,"content_size","accessibility-large"]);
      console.log("Simulated preference",execFileSync("xcrun",["simctl","ui",device,"content_size"],{encoding:"utf8"}));
      scaled=true;res.writeHead(204).end();
    }catch(e){console.error(e);res.writeHead(500).end()}
  });
  listener.listen(0,"127.0.0.1");await once(listener,"listening");
  const address=listener.address();
  if(!address||typeof address==="string")throw Error("Missing loopback port");
  try {
"""
    process=process.replace("MOBILE_TEST_ORIGIN: scenario.origin,", 'MOBILE_TEST_ORIGIN: scenario.origin, MOBILE_TEST_PEER:"http://127.0.0.1:"+address.port+prefix,')
    process+='  } finally {listener.closeAllConnections();listener.close();}\n'
    checks="""  expect(scaled).toBe(true);
  const posted=replies.threads.filter(row=>row.id===issueId);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({body:message,isIssue:true,sendToChannel:false,file_mentions:[{projectId:scenario.projectId,path:'assets/Campaign.pdf'}]});
  expect(replies.threads.some(row=>row.body.includes("Unsaved copy"))).toBe(false);"""
probe.write_text(begin + "}) => {\n  test.setTimeout(1_650_000);\n" + setup + "\n"
                 + process + replies + checks + "\n});\n")
subprocess.run(["git", "diff", "--exit-code", "--", "apps/mobile/src", "apps/mobile/ios/WorkSystem", "apps/mobile/public"],check=True)
