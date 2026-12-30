import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { localRunJournal } from "@work-system/protocol/agent-runs";
import { sideMarker } from "../src/agent-instructions.ts";
import {
  assemblyLimit,
  characterBudget,
  historyLimit,
  reportedWindow,
} from "../src/context-budget.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { store as saveMapping } from "../src/projects.ts";
import { serverAnswer } from "../src/run-widgets.ts";
import { Runtime } from "../src/runtime.ts";
import { reconcileHistory } from "../src/side-snapshot.ts";

const owner = randomUUID(),
  workspace = randomUUID(),
  channelId = randomUUID();
const anchor = randomUUID(),
  source = randomUUID(),
  accessId = randomUUID();
const scope = { expectedMemberId: owner, expectedWorkspaceId: workspace };
const bind = {
  type: "bind",
  serverOrigin: "https://fixture.invalid",
  workspaceId: workspace,
  accountId: owner,
};
const asOf = "2026-12-28T00:00:00.000Z";
const active = "External decision initial-481";
const next = "Manual Earlier-872";
const revoked = "Current replacement-274";
const quote = "Dependent answer-492";
const marker = "Owner purpose-698";

// Instrument the two real subprocess protocols, before any model would run.
// No live CLI, credentials, user config, Keychain, or network service.
const harness = `#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args=process.argv.slice(2);
if (["--help","--version","features"].includes(args[0])) process.exit(0);
const mode=process.env.WS_CONTEXT_MODE;
const log = row=>appendFileSync(process.env.WS_CONTEXT_FILE,JSON.stringify(row)+"\\n");
const send=row=>process.stdout.write(JSON.stringify(row)+"\\n");
const fresh=randomUUID(), turn=randomUUID();
const answer=process.env.WS_CONTEXT_ANSWER;
let session=fresh;
createInterface({input:process.stdin}).on("line",line=>{
 const m=JSON.parse(line);
 if (args.includes("--output-format")) {
   if(m.type==="control_request" && m.request_id==="inspect")return send({type:"control_response",response:{subtype:"success",request_id:"inspect",response:{account:null,commands:[],models:[{value:"fixture",displayName:"Fixture",contextWindow:Number(process.env.WS_CONTEXT_WINDOW)}]}}});
   if(m.request?.subtype==="set_permission_mode")return send({type:"control_response",response:{subtype:"success",request_id:m.request_id,response:{mode:m.request.mode}}});
   if (m.type==="control_request") return send({type:"control_response",response:{subtype:"success",request_id:m.request_id,response:{commands:[{name:"compact"}]}}});
   if(m.type!=="user") return;
   const resume=args.includes("--resume")?args[args.indexOf("--resume")+1]:null;
   if (mode==="reject" && resume) {
     process.stderr.write("No conversation found with session ID: "+resume+"\\n");
     process.exit(1);
   }
   session=resume??fresh;
   log({method:"input",session,resume,text:m.message.content});
   send({type:"system",subtype:"init",session_id:session});
   if (mode==="fail") return process.exit(1);
   if(mode==="compact"||m.message.content==="/compact") send({type:"system",subtype:"compact_boundary"});
   send({type:"assistant",uuid:turn,message:{content:[{type:"text",text:answer}]}});
   send({type:"result",uuid:randomUUID(),is_error:false,result:answer});
   return;
 }
 const p=m.params;
 const reply=result=>send({id:m.id,result});
 const notify=(method,params)=>send({method,params:{threadId:session,...params}});
 if(m.method==="model/list")return reply({data:[{model:"fixture",contextWindow:Number(process.env.WS_CONTEXT_WINDOW)}]});
 if(m.method==="thread/resume" && mode==="reject")return send({id:m.id,error:{code:-1,message:"thread not found"}});
 if(m.method==="thread/resume")session=p.threadId;
 if(["thread/start","thread/resume","thread/fork"].includes(m.method)){
   log({method:m.method,session});
   return reply({thread:{id:session,...(mode==="lost"&&m.method==="thread/resume"?{turns:[]}: {})},cwd:process.cwd(),sandbox:{type:p.sandbox==="danger-full-access"?"dangerFullAccess":"workspaceWrite"},approvalPolicy:p.approvalPolicy,approvalsReviewer:"user"});
 }
 if(m.method==="thread/inject_items")log({method:m.method,session,items:p.items});
 if(m.method==="collaborationMode/list")return reply({data:[{mode:"default",reasoning_effort:null}]});
 if(m.method==="project/list")return reply({data:[],nextCursor:null});
 if(m.method==="turn/start"||m.method==="thread/compact/start"){
   log({method:"input",session,text:p.input});
   if(mode==="refuse")return send({id:m.id,error:{code:-1,message:"Synthetic refusal"}});
   reply({turn:{id:turn}});
   notify("turn/started",{turn:{id:turn,status:"inProgress"}});
   if(mode==="hold")return;
   if(mode==="race") {
     notify("item/completed",{turnId:turn,item:{id:"early",type:"agentMessage",phase:"commentary",text:"Finished before opening"}});
     const timer=setInterval(()=>{
       if(!existsSync(process.env.WS_CONTEXT_FILE+".release")) return;
       clearInterval(timer);
       notify("item/completed",{turnId:turn,item:{id:"late-tool",type:"commandExecution",command:"read",aggregatedOutput:"Late tool output",status:"completed"}});
       notify("item/completed",{turnId:turn,item:{id:"late",type:"agentMessage",phase:"commentary",text:"Completed while checking access"}});
       notify("item/completed",{turnId:turn,item:{id:"final",type:"agentMessage",text:"Final parent result"}});
       notify("turn/completed",{turn:{id:turn,status:"completed"}});
     },10);
     return;
   }
   if(mode==="compact")notify("thread/compacted",{turnId:turn});
   notify("item/completed",{turnId:turn,item:{id:"echo",type:"userMessage",content:p.input}});
   notify("item/completed",{turnId:turn,item:{id:"reply",type:"agentMessage",text:answer}});
   notify("turn/completed",{turn:{id:turn,status:mode==="fail"?"failed":"completed"}});
   return;
 }
 if (m.id!==undefined) reply({});
});
`;

async function until(check) {
  for (let i = 0; i < 400; i++) {
    const result = await check();
    if (result) return result;
    await delay(20);
  }
  assert.fail("Timed out waiting for isolated adapter");
}
async function device(t, kind) {
  const dir = await mkdtemp(join(tmpdir(), "context dispatch "));
  const binary = join(dir, "fixture.mjs"),
    trace = join(dir, "wire.jsonl");
  await writeFile(binary, harness, { mode: 0o700 });
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CLAUDE_PATH: binary,
    WORK_SYSTEM_CODEX_PATH: binary,
    WS_CONTEXT_FILE: trace,
    WS_CONTEXT_MODE: "",
    WS_CONTEXT_WINDOW: "",
    WS_CONTEXT_ANSWER: quote,
    CODEX_HOME: dir,
  };
  const original = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  const wire = [];
  let rt;
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    wire.push({ method: "input", text: request.messages });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [delta, finish_reason] of [
      [{ role: "assistant", content: process.env.WS_CONTEXT_ANSWER }, null],
      [{}, "stop"],
    ])
      res.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            model: "fixture",
            created: 1,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    await rt?.shutdown();
    provider.closeAllConnections();
    provider.close();
    for (const [key, value] of Object.entries(original))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    // Adapter registration can finish an atomic cache rename during teardown.
    // Retry transient filesystem errors and still fail on a persistent leak.
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });
  const calls = [];
  const server = {
    version: 1,
    down: false,
    denied: false,
    checks: [],
    authentications: 0,
    scheduled: [],
    prepared: [],
    deniedRuns: new Set(),
  };
  const snapshot = (cursor, full) => {
    const sequence = server.version;
    const mode =
      (sequence === 3 && cursor && cursor.sequence < 3) ||
      (server.restart && cursor?.sequence === 1)
        ? "rebuild"
        : !cursor || full
          ? "full"
          : "delta";
    const passage =
      mode === "delta"
        ? cursor.sequence === sequence
          ? ""
          : next
        : sequence === 3
          ? revoked
          : sequence === 2
            ? `${active} ${next}`
            : active;
    const context =
      server.envelope && passage
        ? mode === "delta"
          ? `<work_system_updates since="${asOf}">\n${passage}\n</work_system_updates>`
          : `<work_system_context version="1">\n${passage}\n</work_system_context>`
        : passage;
    return {
      context,
      location: server.location,
      asOf,
      cursor: {
        sequence,
        asOf,
        receipt: `receipt_${sequence}`,
        ...(sequence !== 3 && { accessId: server.accessId ?? accessId }),
      },
      composition: {
        parts: {
          earlier: {
            asWritten: 0,
            summarized: context ? 1 : 0,
            abridged: 0,
            edited: true,
            changesSinceEdit: 1,
          },
        },
        sharedOriginals: { included: context ? 1 : 0 },
        characters: context.length,
        coveredUntil: null,
        eventCount: context ? 1 : 0,
        threadIds: context ? [source] : [],
        omitted: ["owner omission"],
        summarizedThreadIds: context ? [source] : [],
        ...(server.receiptFields && {
          leftOutCount: context ? 9012 : 0,
          abridgedThreadIds: context ? [source] : [],
        }),
        mode,
        sensitive: sequence !== 3,
      },
    };
  };
  const post = async (name, input) => {
    if (name === "me.get") {
      server.authentications++;
      return {
        member: { id: server.account ?? owner },
        workspace: { id: workspace },
      };
    }
    if (name === "agentRun.checkPreparedContext") {
      server.prepared.push(input);
      if (server.onPrepare) await server.onPrepare(input);
      if (server.down) throw new TypeError("Offline");
      if (server.unsupported)
        throw new LocalError("unknown_command", "Not supported", 404);
      return {
        allowed: !server.denied && input.cursor.sequence === server.version,
      };
    }
    if (name === "agentRun.get") {
      server.checks.push(input);
      if (server.waitForCheck) await server.waitForCheck();
      if (server.down) throw new TypeError("Offline");
      return {
        run: null,
        items: [],
        nextCursor: 0,
        hasMore: false,
        ...(server.sources &&
          input.checkContextAccess.sourceThreadIds && {
            contextSources: server.sources.map((threadId) => ({
              threadId,
              author: "Fixture",
              private: true,
              preview: "Never replay a journal preview",
            })),
          }),
        ...(!server.legacy && {
          contextAccessAllowed:
            !server.denied &&
            !server.deniedRuns.has(input.checkContextAccess.runId),
        }),
      };
    }
    if (name === "thread.listAgentRoots")
      return { threads: [server.discovery ?? server.root] };
    if (name === "thread.get") {
      if (server.authorizing) await server.authorizing();
      if (server.cacheDenied)
        throw new LocalError("forbidden", "No longer authorized", 403);
      return { thread: server.root };
    }
    if (name === "cache.exportChannel") {
      // Only the authenticated export is allowed to include assistant
      // passages. Keep a cached answer here to exercise the second guard
      // at assembly when access changes between export and delivery.
      const root = server.root;
      return {
        channel: {
          id: channelId,
          name: "Fixture",
          type: "workspace",
          project: null,
          parent_channel: null,
          status: "ready",
          updated_at: asOf,
        },
        cursor: 1,
        nextCursor: null,
        context: null,
        posts: [root, ...(server.posts ?? [])].map((p) => ({
          rootId: root.id,
          authorId: p.authorId ?? owner,
          ...(input.replayThreadId === root.id &&
            p.replayPromptKey && {
              replayPromptKey: p.replayPromptKey,
              replayPromptEdited: p.replayPromptEdited,
              agentPostKind: p.agentPostKind,
            }),
          post: {
            id: p.id,
            parent_id: p.parentThreadId,
            channel_id: channelId,
            author: "Writer",
            agent: p.authorAgent,
            ai_thread_id: root.id,
            posted_at: p.createdAt,
            edited_at: p.editedAt ?? null,
            visibility: "private",
            type: "thread",
            issue: null,
            shared_from: null,
            deleted: false,
            body: p.body,
          },
        })),
      };
    }
    if (name === "thread.listReplies")
      return { threads: server.posts ?? [], nextBefore: null };
    if (name === "context.getChannel") return {};
    if (name === "aiThread.getSideHistory")
      return { side: server.side ?? null };
    if (name === "context.assemble") {
      calls.push(input);
      await server.beforeAssembly?.(input);
      if (server.denied)
        throw new LocalError("forbidden", "Access revoked", 403);
      if (server.down) throw new TypeError("Offline");
      return {
        ...snapshot(input.cursor, input.requireFull),
        ...(server.multilingual && {
          context: server.multilingual.slice(0, input.maxCharacters ?? 120000),
        }),
        ...(!server.legacy &&
          (input.replayAnswerIds || input.frozenItemAnswerIds) && {
            unavailableAnswerIds: [
              ...(input.replayAnswerIds ?? []),
              ...(input.frozenItemAnswerIds ?? []),
            ].filter((id) => id === server.missing),
          }),
      };
    }
    throw Error(name);
  };
  const modelId = randomUUID();
  const open = async () => {
    rt = new Runtime();
    await rt.parent(bind);
    rt.agents.piConnection = async (_, model) => ({
      apiKey: "fixture",
      model: {
        id: model,
        name: "Fixture",
        api: "openai-completions",
        provider: "openai",
        baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
        input: ["text"],
        reasoning: false,
        contextWindow: server.window ?? 200000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    });
    rt.agents.cache = new ConversationCache(
      rt.projects.dir,
      owner,
      post,
      workspace,
    );
    t.mock.method(rt.agents, "scheduleCacheRefresh", (delayMs) => {
      server.scheduled.push(delayMs);
    });
  };
  await open();
  const agent = (name = kind) => ({
    harness: name,
    connectionId: rt.agents.connection(name),
    model: "fixture",
    ...(name === "work-system" && { aiModelId: modelId }),
  });
  const cmd = (name, p, options) =>
    rt.command(`local.agent.${name}`, { ...p, ...scope }, options);
  const rows = async () =>
    kind === "work-system"
      ? wire
      : (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  const inputs = async () => (await rows()).filter((x) => x.method === "input");
  const done = async (ref, state = "completed") => {
    const run = await until(() =>
      rt.agents.store
        .runs(ref.threadId)
        .find((r) => r.id === ref.runId && r.endedAt),
    );
    assert.equal(run.state, state, run.error ?? "Unexpected state");
    return run;
  };
  const initial = snapshot();
  const start = async (options = {}) => {
    const ref = await cmd("start", {
      ...agent(),
      channelId,
      parentThreadId: anchor,
      prompt: marker,
      context: initial.context,
      contextComposition: initial.composition,
      contextCursor: initial.cursor,
      ...options,
    });
    await done(ref);
    return ref.threadId;
  };
  const reply = async (threadId, prompt, options = {}, state) =>
    done(await cmd("reply", { threadId, prompt, ...options }), state);
  const retry = async (run) =>
    done(
      await cmd("retry", {
        threadId: run.threadId,
        runId: run.id,
        answerId: run.answerId,
        requestId: randomUUID(),
      }),
    );
  return {
    start,
    reply,
    retry,
    done,
    cmd,
    rows,
    inputs,
    calls,
    server,
    agent,
    usedChannels: () => rt.agents.cache.usedChannelIds(),
    failNextConnection: () => {
      const open = rt.agents.piConnection;
      rt.agents.piConnection = async () => {
        rt.agents.piConnection = open;
        throw new LocalError("not_connected", "No model connection.", 409);
      };
    },
    release: () => writeFile(`${trace}.release`, ""),
    synced: (run) =>
      rt.agents.store.db
        .prepare(
          "UPDATE run_delivery SET bound=1,done=1,last_state='completed' WHERE run_id=?",
        )
        .run(run.id),
    enableMemberTransport: () => {
      rt.agents.nativeSync = true;
    },
    get cache() {
      return rt.agents.cache;
    },
    get store() {
      return rt.agents.store;
    },
    get projects() {
      return rt.projects;
    },
    restart: async () => {
      await rt.shutdown();
      await open();
    },
  };
}
const count = (text, word) => text.split(word).length - 1;

async function lastNativePrompt(device) {
  const { text } = (await device.inputs()).at(-1);
  return typeof text === "string" ? text : text.map((p) => p.text).join("\n");
}

function exactLocation(d, id, text) {
  const { cwd } = d.store.thread(id);
  assert.equal(count(text, cwd), 1);
  assert.equal(count(text, d.cache.dir), 1);
  assert.ok(text.includes(`cwd="${cwd}"`));
  assert.ok(text.includes(`cache="${d.cache.dir}"`));
}

for (const kind of ["codex", "claude"]) {
  test(`${kind}: only a warm verified native delta skips the same run location`, async (t) => {
    const d = await device(t, kind);
    d.server.envelope = true;
    const id = await d.start();
    const first = await lastNativePrompt(d);
    exactLocation(d, id, first);
    assert.match(first, /^<work_system_context version="1">\n<location /);
    const session = d.store.thread(id).sessionId;
    await d.reply(id, "Same folder");
    assert.equal(await lastNativePrompt(d), "Same folder");
    d.server.version = 2;
    d.server.accessId = randomUUID();
    await d.reply(id, "Apply changes");
    assert.equal(
      await lastNativePrompt(d),
      `<work_system_updates since="${asOf}">\n${next}\n</work_system_updates>\n<request>\nApply changes\n</request>`,
    );
    assert.equal(d.server.prepared.at(-1).cursor.accessId, d.server.accessId);
    assert.equal(d.store.thread(id).sessionId, session);
    await d.reply(id, "Changed permission", { permissionMode: "full-access" });
    exactLocation(d, id, await lastNativePrompt(d));
    await d.reply(id, "Same permission");
    assert.equal(await lastNativePrompt(d), "Same permission");
    await d.restart();
    await d.reply(id, "Cold resume");
    exactLocation(d, id, await lastNativePrompt(d));
    assert.equal(d.store.thread(id).sessionId, session);
    d.store.db
      .prepare(
        "UPDATE device_context SET checkpoint=json_remove(checkpoint,'$.boundary') WHERE thread_id=?",
      )
      .run(id);
    await d.reply(id, "Unconfirmed boundary");
    exactLocation(d, id, await lastNativePrompt(d));
    d.server.version = 3;
    await d.reply(id, "Rebuild on withdrawal");
    const rebuilt = await lastNativePrompt(d);
    exactLocation(d, id, rebuilt);
    assert.ok(rebuilt.includes(revoked));
    assert.ok(!rebuilt.includes(active));
  });
}

test("a new checkout updates the file, branch and Issue even with an empty discussion delta", async (t) => {
  const d = await device(t, "codex");
  d.server.envelope = true;
  const root = await realpath(
    await mkdtemp(join(d.projects.dir, "project with spaces ")),
  );
  await git(root, "init", "-b", "issue/ws-132");
  const projectId = randomUUID();
  await saveMapping(d.projects.mappingFile(projectId), {
    projectId,
    name: "QA & Docs",
    repository: "fixture/docs",
    projectPath: "",
    defaultBranch: "main",
    root,
  });
  const id = await d.start({
    projectId,
    channelDisplay: { type: "file", name: 'docs/Plan "A".md', folderPath: "" },
  });
  const initial = await lastNativePrompt(d);
  exactLocation(d, id, initial);
  assert.match(initial, /branch="issue\/ws-132" current_issue="WS-132"/);
  await d.reply(id, "No changes");
  assert.equal(await lastNativePrompt(d), "No changes");
  await git(root, "symbolic-ref", "HEAD", "refs/heads/research");
  await d.reply(id, "Check checkout");
  const changed = await lastNativePrompt(d);
  exactLocation(d, id, changed);
  assert.match(
    changed,
    /project="QA &amp; Docs" channel_type="file" path="docs\/Plan &quot;A&quot;.md"/,
  );
  assert.match(changed, /branch="research"/);
  assert.doesNotMatch(changed, /current_issue|ws-132/);
  await d.reply(id, "Still on research");
  assert.equal(await lastNativePrompt(d), "Still on research");
});

test("a data channel sends its live location once and refreshes a renamed table on a delta", async (t) => {
  const d = await device(t, "claude");
  d.server.envelope = true;
  d.server.location = {
    type: "table",
    channelId,
    rdbId: workspace,
    rdbName: "Workshop",
    schema: "public",
    table: "orders",
  };
  const id = await d.start();
  const first = await lastNativePrompt(d);
  exactLocation(d, id, first);
  assert.equal(count(first, "<location "), 1);
  assert.match(first, /channel_type="table".*schema="public" table="orders"/);
  await d.reply(id, "No rename");
  assert.equal(await lastNativePrompt(d), "No rename");
  d.server.location.table = "orders & invoices";
  await d.reply(id, "New name");
  const updated = await lastNativePrompt(d);
  exactLocation(d, id, updated);
  assert.equal(count(updated, "<location "), 1);
  assert.match(
    updated,
    /channel_type="table".*schema="public" table="orders &amp; invoices"/,
  );
});

test("a quoted location in the request cannot suppress the actual cache and working folder", async (t) => {
  const d = await device(t, "codex");
  const prompt =
    'Explain <work_system_context version="1">\n<location cwd="/other" />';
  const id = await d.start({ prompt });
  const input = await lastNativePrompt(d);
  exactLocation(d, id, input);
  assert.equal(count(input, prompt), 1);
  assert.match(input, /cache_read_only="true"/);
});

test("the stateless built-in harness sends an exact cwd once per request and retains the cache path", async (t) => {
  const d = await device(t, "work-system");
  d.server.envelope = true;
  const id = await d.start();
  await d.reply(id, "Same folder");
  for (const { text } of await d.inputs()) {
    const request = JSON.stringify(text);
    assert.equal(count(request, d.store.thread(id).cwd), 1);
    assert.equal(count(request, d.cache.dir), 1);
    assert.equal(count(request, active), 1);
  }
});

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": actual adapter input tracks stable, edited, revoked and restored context",
    async (t) => {
      const d = await device(t, kind);
      const id = await d.start();
      const run = d.store.runs(id)[0];
      const first = JSON.stringify((await d.inputs())[0]);
      assert.equal(count(first, active), 1);
      assert.equal(count(first, marker), 1);
      assert.equal(d.store.retries.contextCursor(id).receipt, "receipt_1");
      d.synced(run);
      const view = await d.cmd("getRun", {
        includeContext: true,
        threadId: id,
        answerId: run.answerId,
      });
      const log = view.items.find((x) => x.entry.kind === "context");
      assert.equal(log.contextText, active);
      assert.equal(log.contextReceipt.state, "included");
      assert.deepEqual(log.entry.detail.threadIds, [source]);
      assert.equal(JSON.stringify(view).includes(accessId), false);
      await d.restart();
      await d.reply(id, "Same question");
      const stable = JSON.stringify((await d.inputs()).at(-1));
      assert.equal(count(stable, active), kind === "work-system" ? 1 : 0);
      assert.equal(count(stable, "Same question"), 1);
      assert.equal(d.calls.at(-1).cursor.receipt, "receipt_1");
      d.server.version = 2;
      await d.reply(id, "Apply the manual edit");
      const edited = JSON.stringify((await d.inputs()).at(-1));
      assert.equal(count(edited, next), 1);
      assert.equal(count(edited, active), kind === "work-system" ? 1 : 0);
      d.server.version = 3;
      const before = (await d.rows()).length;
      process.env.WS_CONTEXT_ANSWER = "Independent reply";
      await d.reply(id, "Recheck permission");
      await d.reply(id, "Check again", { ...d.agent(), model: "switched" });
      const after = JSON.stringify((await d.rows()).slice(before));
      assert.ok(after.includes(revoked));
      for (const stale of [active, next, quote])
        assert.ok(!after.includes(stale), stale);
      assert.ok(after.includes(marker));
      assert.equal(
        d.store.db
          .prepare("SELECT context FROM run_inputs WHERE run_id=?")
          .get(run.id).context,
        null,
      );
      assert.ok(
        !(
          await d.cmd("getRun", { threadId: id, answerId: run.answerId })
        ).items.some((row) => row.contextText?.includes(active)),
      );
    },
  );
  if (kind === "work-system") continue;
  test(
    kind +
      ": failed resume, compaction, failed delivery and retry recover exactly once",
    async (t) => {
      const d = await device(t, kind);
      const id = await d.start();
      d.server.version = 2;
      process.env.WS_CONTEXT_MODE = "reject";
      await d.reply(id, "New session");
      const recovered = JSON.stringify((await d.inputs()).at(-1));
      exactLocation(d, id, await lastNativePrompt(d));
      for (const fact of [active, next, "New session"])
        assert.equal(count(recovered, fact), 1);
      assert.equal(d.calls.at(-1).requireFull, true);
      process.env.WS_CONTEXT_MODE = "compact";
      await d.reply(id, "Automatic compaction");
      process.env.WS_CONTEXT_MODE = "";
      await d.reply(id, "After auto");
      exactLocation(d, id, await lastNativePrompt(d));
      assert.equal(count(JSON.stringify((await d.inputs()).at(-1)), active), 1);
      const compact = await d.cmd("compact", {
        threadId: id,
        requestId: randomUUID(),
      });
      const status = await until(async () =>
        (await d.cmd("read", { threadId: id })).compactions.find(
          (x) => x.id === compact.id && x.state !== "running",
        ),
      );
      assert.equal(status.state, "completed", status.error);
      await d.reply(id, "After manual");
      exactLocation(d, id, await lastNativePrompt(d));
      assert.equal(count(JSON.stringify((await d.inputs()).at(-1)), active), 1);
      d.server.version = 3;
      process.env.WS_CONTEXT_MODE = "fail";
      const failed = await d.reply(id, "Retry this", {}, "failed");
      assert.equal(d.store.retries.contextCursor(id).receipt, "receipt_2");
      process.env.WS_CONTEXT_MODE = "";
      await d.retry(failed);
      const final = JSON.stringify((await d.inputs()).at(-1));
      exactLocation(d, id, await lastNativePrompt(d));
      assert.equal(count(final, revoked), 1);
      assert.equal(count(final, "Retry this"), 1);
      assert.equal(count(final, quote), 0);
      assert.equal(d.store.retries.contextCursor(id).receipt, "receipt_3");
      d.server.down = true;
      const attempts = (await d.inputs()).length;
      const down = await d.reply(id, "Network gap", {}, "failed");
      assert.equal((await d.inputs()).length, attempts);
      d.server.down = false;
      await d.retry(down);
      assert.equal((await d.inputs()).length, attempts + 1);
    },
  );
}

test("a private delivery carries only its access ID and retires stale content without publishing it", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start(),
    run = d.store.runs(id)[0];
  const updates = [];
  d.store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const post = async (name, input) => {
    assert.equal(name, "agentRun.update");
    const { contextAccessId, body, workLog, state, updateSeq } = input;
    updates.push({ contextAccessId, body, workLog, state, updateSeq });
    if (updates.length === 1)
      throw new LocalError("context_changed", "Lost access", 409);
    return { runId: run.id, state, updateSeq, lastSeq: 0, cursor: 0 };
  };
  await d.store.delivery.flush(run.id, post, () => false);
  assert.equal(updates[0].contextAccessId, accessId);
  const log = JSON.stringify(updates[0].workLog);
  for (const privateValue of [
    accessId,
    source,
    active,
    "owner omission",
    "receipt_1",
  ])
    assert.equal(log.includes(privateValue), false);
  await d.restart();
  await d.store.delivery.flush(run.id, post, () => false);
  assert.deepEqual(updates[1], {
    contextAccessId: undefined,
    body: undefined,
    workLog: undefined,
    state: "interrupted",
    updateSeq: updates[0].updateSeq,
  });
  assert.equal(d.store.thread(id).sessionId, null);
  assert.equal(d.store.runs(id)[0].state, "interrupted");
  assert.equal(d.store.runs(id)[0].answer, "");
});

test("interrupt after adapter acceptance, silent session loss and authorization denial never commit a pending cursor", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start();
  d.server.version = 2;
  process.env.WS_CONTEXT_MODE = "hold";
  const ref = await d.cmd("reply", { threadId: id, prompt: "Held request" });
  await until(async () => (await d.inputs()).length === 2);
  assert.equal(d.store.retries.contextCursor(id).sequence, 1);
  await d.cmd("stop", ref);
  const interrupted = await d.done(ref, "interrupted");
  assert.equal(d.store.retries.contextCursor(id).sequence, 1);
  process.env.WS_CONTEXT_MODE = "";
  await d.retry(interrupted);
  assert.equal(d.store.retries.contextCursor(id).sequence, 2);
  const delivered = JSON.stringify((await d.inputs()).at(-1));
  for (const word of [active, next, "Held request"])
    assert.equal(count(delivered, word), 1);
  process.env.WS_CONTEXT_MODE = "lost";
  await d.reply(id, "Read after loss");
  exactLocation(d, id, await lastNativePrompt(d));
  assert.equal(count(JSON.stringify((await d.inputs()).at(-1)), next), 1);
  d.server.denied = true;
  const before = (await d.inputs()).length;
  const blocked = await d.reply(id, "No permission", {}, "failed");
  assert.equal(d.store.thread(id).sessionId, null);
  assert.equal((await d.inputs()).length, before);
  assert.equal(
    d.store.db
      .prepare("SELECT count(*) n FROM run_inputs WHERE context IS NOT NULL")
      .get().n,
    0,
  );
  d.server.version = 3;
  d.server.denied = false;
  process.env.WS_CONTEXT_MODE = "";
  await d.retry(blocked);
  assert.ok(JSON.stringify((await d.inputs()).at(-1)).includes(revoked));
});

test("side and edit branches reauthorize the original anchor without inheriting native work or later prompts", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start();
  const second = await d.reply(id, "Selected prompt");
  const side = await d.cmd("startSide", {
    ...d.agent("claude"),
    channelId,
    parentThreadId: second.promptId,
    parentAiThreadId: id,
    prompt: "Question in side",
  });
  await d.done(side);
  assert.equal(d.calls.at(-1).threadId, anchor);
  assert.deepEqual(
    new Set(d.calls.at(-1).excludeBranchIds),
    new Set([id, side.threadId]),
  );
  const input = (await d.inputs()).at(-1);
  assert.equal(input.resume, null);
  const first = JSON.stringify(input.text);
  exactLocation(d, side.threadId, await lastNativePrompt(d));
  for (const word of [
    marker,
    "Selected prompt",
    active,
    "Question in side",
    sideMarker,
  ])
    assert.equal(count(first, word), 1, word);
  await d.reply(id, "Later parent activity");
  await d.reply(side.threadId, "Only child");
  exactLocation(d, side.threadId, await lastNativePrompt(d));
  const child = JSON.stringify((await d.inputs()).at(-1));
  assert.ok(
    !child.includes("Later parent activity") && !child.includes(active),
  );
  const edit = await d.cmd("editAndResend", {
    threadId: id,
    promptId: second.promptId,
    requestId: randomUUID(),
    prompt: "Edited destination",
  });
  await d.done(edit);
  const tail = (await d.rows()).slice(-2);
  const text = JSON.stringify(tail);
  assert.equal(count(text, marker), 1);
  assert.equal(count(text, active), 1);
  assert.equal(count(text, "Edited destination"), 1);
  assert.ok(
    !text.includes("Selected prompt") &&
      !text.includes("Later parent activity"),
  );
});

test("imported protected answer denied despite a stable external delta is gone from fresh and subsequent history", async (t) => {
  const d = await device(t, "work-system");
  const id = randomUUID(),
    answerId = randomUUID();
  const root = {
    id,
    authorId: owner,
    authorAgent: null,
    channelId,
    projectId: null,
    parentThreadId: anchor,
    body: "Original objective",
    isPrivate: true,
    replyCount: 1,
    deletedAt: null,
    createdAt: asOf,
    agentPostKind: "thread",
  };
  d.server.root = root;
  d.server.discovery = { ...root, body: "Neutralized discovery summary" };
  d.server.posts = [
    {
      ...root,
      id: answerId,
      parentThreadId: id,
      authorAgent: "Assistant",
      body: "Retired imported quote",
      replyCount: 0,
      agentPostKind: "answer",
    },
  ];
  const ref = await d.cmd("start", {
    ...d.agent(),
    channelId,
    remoteThreadId: id,
    prompt: "Restore me",
  });
  await d.done(ref);
  assert.equal(d.store.thread(id).body, root.body);
  assert.ok(
    !JSON.stringify(await d.inputs()).includes(d.server.discovery.body),
  );
  assert.ok(
    JSON.stringify((await d.inputs())[0]).includes("Retired imported quote"),
  );
  assert.deepEqual(d.calls.at(-1).replayAnswerIds, [answerId]);
  d.server.missing = answerId;
  await d.reply(id, "After loss");
  await d.reply(id, "Again");
  const text = JSON.stringify((await d.inputs()).slice(1));
  assert.ok(!text.includes("Retired imported quote"));
  assert.equal(count(text, "Original objective"), 2);
});

test("switching registered harnesses starts fresh and does not carry old approval settings", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start();
  const alternate = d.agent("claude");
  await d.cmd("registrations.get", {
    legacy: {
      agents: [
        { ...alternate, prefix: "Claude", alias: "fixture", efforts: [] },
      ],
      selected: null,
    },
  });
  await d.reply(id, "Use the other adapter", alternate);
  const input = (await d.inputs()).at(-1);
  assert.equal(input.resume, null);
  for (const word of [marker, active, "Use the other adapter"])
    assert.equal(count(JSON.stringify(input.text), word), 1);
  assert.equal(d.store.thread(id).harness, "claude");
  assert.equal(d.store.thread(id).settings.permissionMode, "ask");
  await assert.rejects(
    d.cmd("reply", {
      threadId: id,
      prompt: "Invalid",
      ...d.agent("codex"),
      connectionId: "wrong account",
    }),
    { code: "invalid_connection" },
  );
});

test("P-109 freezes the parent before authorization and ignores events and replies that finish meanwhile", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start();
  const root = d.store.pending().find((p) => p.id === id);
  d.store.acknowledge(id, root.revision);
  d.server.root = {
    id,
    authorId: owner,
    authorAgent: null,
    channelId,
    projectId: null,
    parentThreadId: anchor,
    body: "Root",
    isPrivate: true,
    replyCount: 1,
    deletedAt: null,
    createdAt: asOf,
    agentPostKind: "thread",
  };
  process.env.WS_CONTEXT_MODE = "race";
  const running = await d.cmd("reply", {
    threadId: id,
    prompt: "In progress before opening",
  });
  await until(() =>
    d.store.delivery
      .completedReferences(running.runId)
      .some((p) => p.text === "Finished before opening"),
  );
  const keepId = randomUUID(),
    withdrawnId = randomUUID();
  const remote = {
    parentId: id,
    author: "Display-only alias",
    agent: null,
    visibility: "private",
    postedAt: asOf,
    deleted: false,
  };
  d.store.mirrorRemote(
    id,
    new Map([
      [keepId, { ...remote, body: "Visible before and after" }],
      [withdrawnId, { ...remote, body: "Revoked while opening" }],
    ]),
  );
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  d.server.authorizing = () => {
    started.resolve();
    return release.promise;
  };
  process.env.WS_CONTEXT_MODE = "";
  const opening = d.cmd("startSide", {
    ...d.agent(),
    channelId,
    parentAiThreadId: id,
    parentThreadId: id,
    prompt: "Child question",
  });
  await started.promise;
  await d.release();
  await d.done(running);
  d.server.posts = [
    {
      ...d.server.root,
      id: keepId,
      parentThreadId: id,
      body: "Visible before and after",
      agentPostKind: "prompt",
      replyCount: 0,
    },
    {
      ...d.server.root,
      id: randomUUID(),
      parentThreadId: id,
      body: "New reply after opening",
      agentPostKind: "prompt",
      replyCount: 0,
    },
  ];
  release.resolve();
  const side = await opening;
  await d.done(side);
  const boundary = d.store.thread(side.threadId).side;
  assert.equal(
    boundary.history.find((p) => p.postId === keepId).authorId,
    owner,
  );
  assert.equal(boundary.runId, running.runId);
  assert.equal(boundary.activeRunId, running.runId);
  assert.equal(boundary.parentSessionId, null);
  const child = (await d.rows()).filter(
    (m) => m.session === d.store.thread(side.threadId).sessionId,
  );
  assert.ok(!child.some((x) => x.method === "thread/fork"));
  const text = JSON.stringify(child);
  for (const word of [
    "Visible before and after",
    "Finished before opening",
    "In progress before opening",
    sideMarker,
    "Child question",
  ])
    assert.equal(count(text, word), 1, word);
  for (const word of [
    "Revoked while opening",
    "New reply after opening",
    "Late tool output",
    "Completed while checking access",
    "Final parent result",
  ]) {
    assert.equal(count(text, word), 0);
    assert.equal(count(JSON.stringify(boundary), word), 0);
  }
});

test("Work System compaction retains the objective but never persists or restores the assembled prompt", async (t) => {
  const d = await device(t, "work-system");
  const id = await d.start();
  process.env.WS_CONTEXT_ANSWER = "Bounded personal summary";
  const compact = await d.cmd("compact", {
    threadId: id,
    requestId: randomUUID(),
  });
  const status = await until(async () =>
    (await d.cmd("read", { threadId: id })).compactions.find(
      (x) => x.id === compact.id && x.state !== "running",
    ),
  );
  assert.equal(status.state, "completed", status.error);
  const input = JSON.stringify((await d.inputs()).at(-1));
  assert.ok(input.includes(marker));
  assert.ok(!input.includes(active));
  const summary = d.store.db
    .prepare("SELECT summary FROM pi_summaries WHERE thread_id=?")
    .get(id).summary;
  assert.ok(!summary.includes(active));
  await d.reply(id, "Continue privately");
  const after = JSON.stringify((await d.inputs()).at(-1));
  assert.equal(count(after, active), 1);
  assert.equal(count(after, marker), 1);
  d.server.version = 3;
  await d.reply(id, "Remove stale references");
  const fresh = JSON.stringify((await d.inputs()).at(-1));
  for (const stale of [quote, active, "Bounded personal summary"])
    assert.ok(!fresh.includes(stale));
  assert.ok(fresh.includes(marker));
  assert.ok(fresh.includes(revoked));
});

async function receipt(d, run, includeContext) {
  const view = localRunJournal.parse(
    await d.cmd("getRun", {
      threadId: run.threadId,
      answerId: run.answerId,
      includeContext,
      ...(includeContext && { after: 0, limit: 1 }),
    }),
  );
  return view.items.find(
    (item) => item.entry.method === "workSystem/context/assembled",
  );
}

function privateFieldsHidden(row) {
  assert.equal(row.contextText, undefined);
  assert.deepEqual(row.entry.detail.threadIds, []);
  assert.deepEqual(row.entry.detail.omitted, []);
  assert.equal(row.contextReceipt?.summarizedThreadIds, undefined);
  assert.equal(row.contextReceipt?.abridgedThreadIds, undefined);
  for (const field of [
    active,
    "owner omission",
    source,
    accessId,
    "receipt_1",
    "receipt_2",
  ])
    assert.ok(!JSON.stringify(row).includes(field), field);
}

test("owner receipt uses one current check on the exact completed run, never an implicit assembly", async (t) => {
  const d = await device(t, "work-system");
  const id = await d.start(),
    first = d.store.runs(id)[0];
  const pending = await receipt(d, first, true);
  privateFieldsHidden(pending);
  assert.equal(pending.contextReceipt.state, "unavailable");
  assert.equal(d.server.checks.length, 0);
  d.synced(first);
  d.server.version = 2;
  for (let i = 0; i < 8; i++)
    d.synced(await d.reply(id, `Following question ${i}`));
  const runs = d.store.runs(id),
    latest = runs.at(-1);
  await d.restart();
  const inputCount = d.calls.length;
  const requests = (await d.inputs()).length;
  const cursor = d.store.retries.contextCursor(id);
  const beforeChanges = d.store.db.prepare("SELECT total_changes() n").get().n;
  for (const run of runs) {
    // Old clients omit the flag, current clients pass false on refresh.
    for (const flag of [undefined, false]) {
      const row = await receipt(d, run, flag);
      assert.equal(row.contextReceipt.state, "available");
      assert.equal(row.contextReceipt.threadCount, 1);
      assert.equal(row.contextReceipt.summarizedCount, 1);
      assert.equal(row.contextReceipt.omittedCount, 1);
      assert.equal(row.contextReceipt.parts.earlier.changesSinceEdit, 1);
      assert.equal(row.contextReceipt.sharedOriginals.included, 1);
      assert.equal(row.contextReceipt.mode, "full");
      privateFieldsHidden(row);
    }
  }
  assert.equal(d.server.checks.length, 0);
  assert.equal(d.calls.length, inputCount);
  const included = await receipt(d, first, true);
  assert.equal(included.contextReceipt.state, "included");
  assert.equal(included.contextText, active);
  assert.equal(included.entry.detail.characters, Array.from(active).length);
  assert.deepEqual(included.entry.detail.threadIds, [source]);
  assert.deepEqual(included.contextReceipt.summarizedThreadIds, [source]);
  assert.deepEqual(included.entry.detail.omitted, ["owner omission"]);
  assert.deepEqual(d.server.checks, [
    {
      answerId: first.answerId,
      checkContextAccess: {
        runId: first.id,
        accessId,
        channelId,
        threadId: anchor,
        sourceThreadIds: [source],
      },
    },
  ]);
  d.server.deniedRuns.add(first.id);
  privateFieldsHidden(await receipt(d, first, true));
  assert.equal(
    (await receipt(d, latest, true)).contextText,
    `${active} ${next}`,
  );
  assert.equal(d.server.checks.at(-1).checkContextAccess.runId, latest.id);
  assert.equal(d.server.checks.at(-1).checkContextAccess.accessId, accessId);
  d.server.deniedRuns.clear();
  for (const why of ["down", "denied", "legacy"]) {
    d.server[why] = true;
    const row = await receipt(d, first, true);
    privateFieldsHidden(row);
    assert.equal(row.contextReceipt.state, "unavailable");
    d.server[why] = false;
  }
  assert.equal((await receipt(d, first, true)).contextText, active);
  privateFieldsHidden(await receipt(d, first));
  assert.deepEqual(d.store.retries.contextCursor(id), cursor);
  assert.equal(d.calls.length, inputCount);
  assert.equal((await d.inputs()).length, requests);
  assert.equal(
    d.store.db.prepare("SELECT total_changes() n").get().n,
    beforeChanges,
  );
});

test("legacy echoes, hook input, excerpts and receipt metadata stay out of events and automatic journal reads", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start(),
    run = d.store.runs(id)[0];
  d.synced(run);
  const db = d.store.db;
  // Imitate pre-upgrade persisted input, including progress and a result
  // that omits its tool name on the second page.
  let seq = d.store.events.lastSequence(run.id);
  const legacy = (method, payload, itemId = null) => {
    db.prepare("INSERT INTO run_events VALUES(?,?,?)").run(
      run.id,
      ++seq,
      JSON.stringify({
        kind: "notification",
        method,
        nativeThreadId: "thread",
        nativeTurnId: "turn",
        nativeRequestId: null,
        itemId,
        payload,
        createdAt: asOf,
      }),
    );
  };
  const secret = "Early private reference-MARCH";
  legacy("workSystem/context/assembled", {
    contextText: secret,
    threadIds: [source],
    omitted: [secret],
    eventCount: 1,
  });
  legacy("item/completed", {
    item: { type: "userMessage", content: [{ text: secret }] },
  });
  legacy("item/completed", {
    item: { type: "hookPrompt", fragments: [secret] },
  });
  legacy(
    "item/started",
    {
      item: {
        type: "mcpToolCall",
        id: "fetch",
        tool: "context_get_thread",
        server: "work_system",
        arguments: { threadId: source, excerpt: { query: secret } },
      },
    },
    "fetch",
  );
  legacy("item/mcpToolCall/progress", { message: secret }, "fetch");
  legacy(
    "item/completed",
    { item: { type: "mcpToolCall", id: "fetch", result: secret } },
    "fetch",
  );
  const all = await d.cmd("events", { threadId: id, runId: run.id });
  const page = await d.cmd("events", {
    threadId: id,
    runId: run.id,
    afterSeq: seq - 2,
  });
  const ordinary = await d.cmd("getRun", {
    threadId: id,
    answerId: run.answerId,
  });
  const detail = await d.cmd("read", { threadId: id });
  for (const row of [all, page, ordinary, detail])
    for (const s of [secret, source, accessId, active])
      assert.ok(!JSON.stringify(row).includes(s));
  db.prepare("DELETE FROM context_receipts WHERE run_id=?").run(run.id);
  const old = await receipt(d, run, true);
  assert.equal(old.contextReceipt, undefined);
  privateFieldsHidden(old);
  assert.equal(d.server.checks.length, 0);
});

test("a pending access check cannot disclose details after retirement or sign-out", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start(),
    run = d.store.runs(id)[0];
  d.synced(run);
  for (const reason of ["retire", "signout"]) {
    const started = Promise.withResolvers(),
      release = Promise.withResolvers();
    d.server.waitForCheck = () => {
      started.resolve();
      return release.promise;
    };
    const checking = receipt(d, run, true);
    await started.promise;
    if (reason === "retire")
      d.store.db
        .prepare("UPDATE run_delivery SET retired=1 WHERE run_id=?")
        .run(run.id);
    else await d.cmd("cacheClear", { redownload: false });
    release.resolve();
    privateFieldsHidden(await checking);
    if (reason === "retire")
      d.store.db
        .prepare("UPDATE run_delivery SET retired=0 WHERE run_id=?")
        .run(run.id);
  }
  d.server.waitForCheck = undefined;
  privateFieldsHidden(await receipt(d, run, true));
  assert.equal(d.server.checks.length, 2);
});

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": all retained local answers are checked for excerpt-only revocation before reuse",
    async (t) => {
      const d = await device(t, kind);
      const id = await d.start(),
        first = d.store.runs(id)[0];
      d.synced(first);
      const second = await d.reply(id, "More work");
      d.synced(second);
      assert.deepEqual(d.calls.at(-1).replayAnswerIds, [first.answerId]);
      const before = (await d.rows()).length;
      d.server.missing = first.answerId;
      process.env.WS_CONTEXT_ANSWER = "Current permitted answer";
      const countBefore = d.calls.length;
      await d.reply(id, "Check after excerpt withdrawal");
      const check = d.calls[countBefore];
      assert.deepEqual(
        new Set(check.replayAnswerIds),
        new Set([first.answerId, second.answerId]),
      );
      const after = (await d.rows()).slice(before);
      assert.ok(!JSON.stringify(after).includes(quote));
      assert.ok(JSON.stringify(after).includes(marker));
      if (kind === "codex")
        assert.ok(
          after.some((r) => r.method === "thread/start") &&
            !after.some((r) => r.method === "thread/resume"),
        );
      if (kind === "claude") assert.equal(after.at(-1).resume, null);
      assert.equal(d.server.checks.length, 0);
      privateFieldsHidden(await receipt(d, first, true));
      assert.equal(d.server.checks.length, 0);
    },
  );
}

test("a pending delegated read cannot re-enter a fresh input via an unsynced answer", async (t) => {
  const d = await device(t, "work-system");
  const id = await d.start(),
    first = d.store.runs(id)[0];
  d.store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(first.id);
  d.store.events.append(
    first,
    "notification",
    "item/completed",
    {
      item: {
        type: "dynamicToolCall",
        tool: "mcp__work_system__context_getThread",
        result: "Do not replay this excerpt",
      },
    },
    { threadId: id },
  );
  await d.reply(id, "Resume while upload is pending");
  const last = JSON.stringify((await d.inputs()).at(-1));
  assert.ok(last.includes(marker));
  assert.ok(!last.includes(quote));
  assert.ok(!last.includes("Do not replay this excerpt"));
});

test("Unicode allocation reserves the request, active context and tools without inventing a model window", () => {
  const request = "결정 ✅ 🧭".repeat(200);
  const remaining = characterBudget(
    65536,
    request,
    "instructions",
    "plugin",
    3000,
  );
  assert.equal(
    remaining,
    65536 -
      8192 -
      1024 -
      3000 -
      Buffer.byteLength(`${request}instructionsplugin`),
  );
  const external = "결".repeat(assemblyLimit(remaining));
  const history = "한".repeat(historyLimit(remaining, external));
  assert.ok(Buffer.byteLength(external + history) <= remaining);
  assert.equal(
    reportedWindow({ modelContextWindow: 32768, context_window: 16000 }),
    16000,
  );
  assert.equal(
    reportedWindow({ contextWindow: 0, context_length: -1 }),
    undefined,
  );
  assert.equal(characterBudget(undefined, request, "", ""), undefined);
  assert.equal(assemblyLimit(undefined), 120000);
  assert.equal(historyLimit(undefined, external), 80000);
});

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": first turn fits Korean text and emoji to the selected model's advertised window",
    async (t) => {
      const d = await device(t, kind);
      process.env.WS_CONTEXT_WINDOW = "65536";
      d.server.window = 65536;
      d.server.multilingual = "원본 결정과 변경 사항 ".repeat(5000);
      const prompt = `${"질문 🧭 ".repeat(500)}First multilingual request`;
      const ref = await d.cmd("start", {
        ...d.agent(),
        channelId,
        parentThreadId: anchor,
        prompt,
        context: d.server.multilingual,
        contextCursor: { sequence: 1, asOf, receipt: "first", accessId },
        contextComposition: {
          characters: d.server.multilingual.length,
          eventCount: 0,
          threadIds: [source],
          omitted: [],
          mode: "full",
          coveredUntil: null,
          sensitive: true,
        },
      });
      const run = await d.done(ref);
      const input = JSON.stringify((await d.inputs()).at(-1));
      assert.ok(input.includes("원본 결정과 변경 사항"));
      assert.equal(count(input, "First multilingual request"), 1);
      assert.ok(Buffer.byteLength(input) < 65536);
      const limit = d.calls.at(-1).maxCharacters;
      assert.ok(limit >= 4096 && limit < 20000);
      assert.equal(run.contextUsage?.modelContextWindow ?? null, null);
      if (kind === "work-system") assert.equal(d.calls.length, 1);
      d.synced(run);
      const shown = await receipt(d, run, true);
      assert.equal(shown.contextText, d.server.multilingual.slice(0, limit));
    },
  );
}

test("a multilingual prompt that exhausts a known window never reaches the adapter or advances the receipt", async (t) => {
  const d = await device(t, "work-system");
  d.server.window = 16384;
  const ref = await d.cmd("start", {
    ...d.agent(),
    channelId,
    parentThreadId: anchor,
    prompt: "가".repeat(7000),
    context: active,
    contextCursor: { sequence: 1, asOf, receipt: "initial" },
  });
  const run = await d.done(ref, "failed");
  assert.match(run.error, /window/);
  assert.equal((await d.inputs()).length, 0);
  assert.equal(d.store.retries.contextCursor(ref.threadId), undefined);
});

test("authorized empty deltas expose an empty delivery while prepared and interrupted turns expose no details", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start();
  const delta = await d.reply(id, "No changes here");
  d.synced(delta);
  const empty = await receipt(d, delta, true);
  assert.equal(empty.contextReceipt.mode, "delta");
  assert.equal(empty.contextText, "");
  assert.equal(empty.contextReceipt.threadCount, 0);
  process.env.WS_CONTEXT_MODE = "hold";
  const ref = await d.cmd("reply", { threadId: id, prompt: "Pending request" });
  await until(async () => (await d.inputs()).length === 3);
  const run = d.store.runs(id).at(-1);
  const pending = await receipt(d, run, true);
  assert.equal(pending.contextReceipt.state, "pending");
  privateFieldsHidden(pending);
  await d.cmd("stop", ref);
  await d.done(ref, "interrupted");
  const stopped = await receipt(d, run, true);
  privateFieldsHidden(stopped);
  assert.equal(stopped.contextReceipt.state, "unavailable");
  assert.equal(d.server.checks.length, 1);
});

test("first sync enriches a frozen boundary without accepting drift or a later result", () => {
  const parent = randomUUID(),
    run = randomUUID(),
    answer = randomUUID();
  const original = {
    sourceThreadId: parent,
    postId: randomUUID(),
    role: "user",
    text: marker,
    createdAt: asOf,
  };
  const item = {
    kind: "item",
    sourceThreadId: parent,
    postId: answer,
    role: "assistant",
    runId: run,
    seq: 7,
    revision: 2,
    text: "Earlier result",
  };
  const enriched = {
    kind: "post",
    ...original,
    createdAt: "2026-12-28T00:00:03.000Z",
    authorId: owner,
    postRevision: 2,
    editedAt: null,
    bodyHash: "frozen",
  };
  const serverItem = {
    ...item,
    bodyHash: "intermediate",
    authorId: owner,
    createdAt: asOf,
  };
  const later = {
    postId: answer,
    kind: "post",
    sourceThreadId: parent,
    role: "assistant",
    postRunId: run,
    text: "Later answer",
  };
  const saved = [enriched, serverItem];
  assert.deepEqual(reconcileHistory([original, item], [...saved, later]), {
    intact: true,
    history: saved,
  });
  const reordered = Object.fromEntries(Object.entries(enriched).reverse());
  assert.equal(reconcileHistory(saved, [reordered, serverItem]).intact, true);
  for (const change of [
    { postRevision: 3 },
    { postRevision: undefined },
    { authorId: randomUUID() },
    { role: "assistant" },
    { sourceThreadId: randomUUID() },
    { bodyHash: "replacement" },
    { editedAt: asOf },
    { text: "changed" },
  ]) {
    const result = reconcileHistory(saved, [
      { ...enriched, ...change },
      serverItem,
    ]);
    assert.equal(result.intact, false);
    assert.deepEqual(result.history, [serverItem]);
  }
  for (const change of [
    { seq: 8 },
    { revision: 3 },
    { runId: randomUUID() },
    { kind: "post" },
  ]) {
    const result = reconcileHistory(saved, [
      enriched,
      { ...serverItem, ...change },
    ]);
    assert.equal(result.intact, false);
    assert.deepEqual(result.history, [enriched]);
  }
  assert.equal(reconcileHistory(saved, [serverItem, enriched]).intact, false);
  assert.equal(reconcileHistory(saved, [enriched]).intact, false);
});

test("a synchronized native answer cannot resume on a server missing replay validation", async (t) => {
  const d = await device(t, "codex");
  const id = await d.start(),
    first = d.store.runs(id)[0];
  d.synced(first);
  d.server.legacy = true;
  const before = (await d.rows()).length;
  await d.reply(id, "Unavailable permissions", {}, "failed");
  assert.deepEqual(d.calls.find((c) => c.replayAnswerIds)?.replayAnswerIds, [
    first.answerId,
  ]);
  assert.equal((await d.rows()).length, before);
});

test("a restored side rechecks frozen items separately on resume and drops a denied item before dispatch", async (t) => {
  const d = await device(t, "codex");
  const id = randomUUID(),
    parent = randomUUID(),
    promptId = randomUUID(),
    answerId = randomUUID(),
    itemId = randomUUID(),
    runId = randomUUID();
  const prior = "Previous confirmed answer",
    intermediate = "Frozen excerpt from active parent";
  d.server.root = {
    id,
    authorId: owner,
    authorAgent: null,
    channelId,
    projectId: null,
    parentThreadId: parent,
    body: "A child session",
    isPrivate: true,
    replyCount: 0,
    deletedAt: null,
    createdAt: asOf,
    agentPostKind: "thread",
  };
  const base = {
    sourceThreadId: parent,
    createdAt: asOf,
    editorId: owner,
    authorId: owner,
    editedAt: null,
    revision: 2,
  };
  d.server.side = {
    parentAiThreadId: parent,
    baseRunId: runId,
    external: { channelId, threadId: anchor, excludeThreadIds: [parent, id] },
    history: [
      {
        ...base,
        kind: "post",
        role: "user",
        postId: promptId,
        text: "Initial parent question",
        bodyHash: "question",
      },
      {
        ...base,
        kind: "post",
        role: "assistant",
        postId: answerId,
        runId: randomUUID(),
        text: prior,
        bodyHash: "answer",
      },
      {
        ...base,
        kind: "item",
        role: "assistant",
        postId: itemId,
        runId,
        seq: 4,
        text: intermediate,
        bodyHash: "frozen",
      },
    ],
  };
  const ref = await d.cmd("start", {
    ...d.agent(),
    channelId,
    remoteThreadId: id,
    prompt: "Start on this device",
  });
  await d.done(ref);
  assert.ok(JSON.stringify(await d.rows()).includes(intermediate));
  const baseline = (await d.rows()).length;
  await d.reply(id, "Stable side");
  const stable = (await d.rows()).slice(baseline);
  assert.deepEqual(
    stable.map((r) => r.method),
    ["thread/resume", "input"],
  );
  for (const c of d.calls) {
    assert.deepEqual(c.replayAnswerIds, [answerId]);
    assert.deepEqual(c.frozenItemAnswerIds, [itemId]);
  }
  assert.equal(d.calls.length, 2);
  const before = (await d.rows()).length;
  d.server.missing = itemId;
  await d.reply(id, "Source lost after cache refresh");
  const after = (await d.rows()).slice(before);
  assert.deepEqual(d.calls[2].frozenItemAnswerIds, [itemId]);
  assert.equal(after[0].method, "thread/start");
  for (const word of [intermediate, prior, quote])
    assert.ok(!JSON.stringify(after).includes(word), word);
  assert.ok(JSON.stringify(after).includes("Initial parent question"));
  assert.equal(
    d.store.thread(id).side.history.some((p) => p.postId === itemId),
    false,
  );
});

test("a child revalidates a delivered parent answer even before the outbox acknowledges its post", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  const first = d.store.runs(id)[0];
  d.synced(first);
  assert.equal(d.store.parentSyncState(first.answerId), "pending");
  const child = await d.cmd("startSide", {
    ...d.agent(),
    channelId,
    parentThreadId: id,
    parentAiThreadId: id,
    prompt: "Child of completed run",
  });
  await d.done(child);
  const call = d.calls.at(-1);
  assert.ok(call.excludeBranchIds.includes(child.threadId));
  assert.deepEqual(call.replayAnswerIds, [first.answerId]);
});

test("receipt metadata distinguishes omitted groups, shortened posts, old producers and an empty delta", async (t) => {
  const d = await device(t, "codex");
  d.server.receiptFields = true;
  const id = await d.start(),
    run = d.store.runs(id)[0];
  d.synced(run);
  const basic = await receipt(d, run);
  assert.equal(basic.contextReceipt.omittedCount, 1);
  assert.equal(basic.contextReceipt.leftOutCount, 9012);
  privateFieldsHidden(basic);
  const full = await receipt(d, run, true);
  assert.equal(full.contextReceipt.leftOutCount, 9012);
  assert.deepEqual(full.contextReceipt.abridgedThreadIds, [source]);
  assert.deepEqual(full.contextReceipt.summarizedThreadIds, [source]);
  assert.equal(full.entry.detail.leftOutCount, undefined);
  assert.equal(full.entry.detail.abridgedThreadIds, undefined);
  const events = await d.cmd("events", { threadId: id, runId: run.id });
  assert.doesNotMatch(JSON.stringify(events), /leftOutCount|abridgedThreadIds/);
  const delta = await d.reply(id, "No new posts");
  d.synced(delta);
  const empty = await receipt(d, delta, true);
  assert.equal(empty.contextReceipt.leftOutCount, 0);
  assert.deepEqual(empty.contextReceipt.abridgedThreadIds, []);
  d.server.denied = true;
  privateFieldsHidden(await receipt(d, run, true));
  d.server.denied = false;
  d.server.receiptFields = false;
  d.server.version = 2;
  const old = await d.reply(id, "Previous server format");
  d.synced(old);
  const oldReceipt = await receipt(d, old, true);
  assert.equal(oldReceipt.contextReceipt.state, "included");
  assert.equal(oldReceipt.contextReceipt.leftOutCount, undefined);
  assert.equal(oldReceipt.contextReceipt.abridgedThreadIds, undefined);
  assert.equal(oldReceipt.contextReceipt.omittedCount, 1);
});

function synchronize(d, run, prompt = run.prompt, answer = run.answer) {
  const id = run.threadId;
  d.synced(run);
  d.store.db
    .prepare("INSERT OR IGNORE INTO acknowledged_roots VALUES(?)")
    .run(id);
  d.store.db
    .prepare("UPDATE outbox SET synced=1 WHERE id IN (?,?,?)")
    .run(id, run.promptId, run.answerId);
  const root = {
    id,
    authorId: owner,
    authorAgent: null,
    channelId,
    projectId: null,
    parentThreadId: anchor,
    body: "Root title",
    isPrivate: true,
    replyCount: 2,
    deletedAt: null,
    createdAt: asOf,
    agentPostKind: "thread",
  };
  d.server.root = root;
  d.server.posts = [
    {
      ...root,
      id: run.promptId,
      parentThreadId: id,
      body: prompt,
      agentPostKind: "prompt",
    },
    {
      ...root,
      id: run.answerId,
      parentThreadId: id,
      body: answer,
      agentPostKind: "answer",
      authorAgent: "Assistant",
    },
  ];
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": authenticated same-ID edits replace stored turns before resume and fresh fallback",
    async (t) => {
      const d = await device(t, kind),
        id = await d.start(),
        first = d.store.runs(id)[0];
      synchronize(d, first, "Corrected goal", "Corrected response");
      process.env.WS_CONTEXT_ANSWER = "Later clean output";
      const cut = (await d.rows()).length;
      await d.reply(id, "Following question");
      const fresh = (await d.rows()).slice(cut);
      for (const v of [marker, quote])
        assert.equal(count(JSON.stringify(fresh), v), 0);
      for (const v of [
        "Corrected goal",
        "Corrected response",
        "Following question",
      ])
        assert.equal(count(JSON.stringify(fresh), v), 1);
      assert.ok(
        !fresh.some((row) => row.method === "thread/resume" || row.resume),
      );
      assert.deepEqual(d.store.delivery.completedReferences(first.id), []);
      assert.equal(d.store.runs(id)[0].answer, "Corrected response");
      const n = (await d.rows()).length;
      await d.reply(id, "After sync");
      const next = (await d.rows()).slice(n);
      if (kind === "codex")
        assert.deepEqual(
          next.map((r) => r.method),
          ["thread/resume", "input"],
        );
      else if (kind === "claude") assert.ok(next[0].resume);
      process.env.WS_CONTEXT_MODE = "reject";
      const last = (await d.rows()).length;
      await d.reply(id, "After recovery");
      const replay = JSON.stringify((await d.rows()).slice(last));
      assert.ok(!replay.includes(marker) && !replay.includes(quote));
      for (const v of [
        "Corrected goal",
        "Corrected response",
        "After recovery",
      ])
        assert.equal(count(replay, v), 1);
    },
  );
}

test("P-157 reconciles a changed earlier turn without reviving its old log or the selected turn", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start(),
    first = d.store.runs(id)[0];
  const selected = await d.reply(id, "Old chosen question");
  synchronize(d, first, "Current parent goal", "Current parent answer");
  const before = (await d.rows()).length;
  await d.done(
    await d.cmd("editAndResend", {
      threadId: id,
      promptId: selected.promptId,
      prompt: "New question",
      requestId: randomUUID(),
    }),
  );
  const sent = JSON.stringify((await d.rows()).slice(before));
  for (const v of [quote, marker, "Old chosen question"])
    assert.equal(count(sent, v), 0);
  for (const v of [
    "Current parent goal",
    "Current parent answer",
    "New question",
    sideMarker,
  ])
    assert.equal(count(sent, v), 1);
});

test("version-only changes and deletions invalidate memory while pending local edits and exact server previews survive", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start(),
    run = d.store.runs(id)[0];
  const original = `LONG-PREFIX${"컴".repeat(105000)}LONG-SUFFIX`;
  d.store.saveRun({ ...run, answer: original });
  const name = d.store.db
    .prepare("SELECT device_name FROM run_delivery WHERE run_id=?")
    .get(run.id).device_name;
  const preview = serverAnswer(original, name);
  assert.ok(preview.length < original.length);
  synchronize(d, { ...run, answer: original }, marker, preview);
  const size = (await d.rows()).length;
  await d.reply(id, "Read shortened echo");
  assert.equal(d.store.runs(id)[0].answer, original);
  assert.equal((await d.rows())[size].method, "thread/resume");
  d.store.db.prepare("UPDATE outbox SET synced=0 WHERE id=?").run(run.promptId);
  d.server.posts[0].body = "Older server copy";
  await d.reply(id, "Pending writer");
  assert.equal(d.store.runs(id)[0].prompt, marker);
  d.store.db.prepare("UPDATE outbox SET synced=1 WHERE id=?").run(run.promptId);
  d.server.posts[0].body = marker;
  d.server.posts[1].editedAt = "2026-12-28T01:00:00.000Z";
  const before = (await d.rows()).length;
  await d.reply(id, "Version changed");
  assert.equal((await d.rows())[before].method, "thread/start");
  d.server.posts = [];
  const cut = (await d.rows()).length;
  await d.reply(id, "After deletion");
  const wire = JSON.stringify((await d.rows()).slice(cut));
  for (const v of [marker, "LONG-PREFIX", "LONG-SUFFIX"])
    assert.ok(!wire.includes(v));
});

test("foreign identities never replace a synced owner prompt or answer", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  synchronize(d, d.store.runs(id)[0], "Other writer", "Other response");
  for (const p of d.server.posts) p.authorId = randomUUID();
  const before = (await d.rows()).length;
  await d.reply(id, "Check identities", {}, "failed");
  const sent = JSON.stringify((await d.rows()).slice(before));
  for (const v of ["Other writer", "Other response", marker, quote])
    assert.ok(!sent.includes(v));
});

test("manual compaction stops before sending stale history and the next Pi request takes the corrected versions", async (t) => {
  const d = await device(t, "work-system"),
    id = await d.start();
  synchronize(d, d.store.runs(id)[0], "Current goal", "Current answer");
  const request = await d.cmd("compact", {
    threadId: id,
    requestId: randomUUID(),
  });
  const status = await until(async () =>
    (await d.cmd("read", { threadId: id })).compactions.find(
      (c) => c.id === request.id && c.state !== "running",
    ),
  );
  assert.equal(status.state, "failed");
  assert.equal((await d.inputs()).length, 1);
  await d.reply(id, "After update");
  const text = JSON.stringify((await d.inputs()).at(-1));
  assert.ok(text.includes("Current goal") && text.includes("Current answer"));
  assert.ok(!text.includes(marker) && !text.includes(quote));
});

test("a one-use side preparation freezes before delegation, expires on clearing and rejects a changed scope", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  process.env.WS_CONTEXT_MODE = "race";
  const parent = await d.cmd("reply", {
    threadId: id,
    prompt: "At the send boundary",
  });
  await until(() =>
    d.store.delivery
      .completedReferences(parent.runId)
      .some((v) => v.text === "Finished before opening"),
  );
  const prepare = () =>
    d.cmd("prepareSide", { parentAiThreadId: id, channelId });
  const { handle } = await prepare();
  await d.release();
  await d.done(parent);
  process.env.WS_CONTEXT_MODE = "";
  const start = (sideHandle, extra = {}) =>
    d.cmd("startSide", {
      ...d.agent(),
      channelId,
      parentAiThreadId: id,
      parentThreadId: id,
      prompt: "Only current prompt",
      sideHandle,
      ...extra,
    });
  const before = (await d.rows()).length;
  await d.done(await start(handle));
  const sent = JSON.stringify((await d.rows()).slice(before));
  for (const v of [
    "At the send boundary",
    "Finished before opening",
    "Only current prompt",
    sideMarker,
  ])
    assert.equal(count(sent, v), 1);
  for (const v of [
    "Final parent result",
    "Completed while checking access",
    "Late tool output",
  ])
    assert.equal(count(sent, v), 0);
  const expired = { code: "side_boundary_expired" };
  await assert.rejects(start(handle), expired);
  await assert.rejects(start(randomUUID()), expired);
  await assert.rejects(
    start((await prepare()).handle, { channelId: randomUUID() }),
    expired,
  );
  const last = await prepare();
  await d.cmd("cacheClear", { redownload: false });
  await assert.rejects(start(last.handle), expired);
});

test("pre-upgrade frozen tool text is removed after restart without losing exact completed commentary", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  process.env.WS_CONTEXT_MODE = "race";
  const parent = await d.cmd("reply", {
    threadId: id,
    prompt: "Before the side",
  });
  await until(() =>
    d.store.delivery
      .completedReferences(parent.runId)
      .some((r) => r.text === "Finished before opening"),
  );
  process.env.WS_CONTEXT_MODE = "";
  const child = await d.cmd("startSide", {
    ...d.agent(),
    channelId,
    parentAiThreadId: id,
    parentThreadId: id,
    prompt: "A side",
  });
  await d.done(child);
  await d.release();
  await d.done(parent);
  const thread = d.store.thread(child.threadId),
    side = thread.side,
    early = side.history.find((p) => p.text === "Finished before opening");
  const late = d.store.delivery
    .completedReferences(parent.runId)
    .find((r) => r.text.includes("Late tool output"));
  assert.ok(early && late);
  // Match a real item and revision whose original text cannot be reproduced
  // by the sanitized work log, and a superseded commentary revision.
  side.history.push(
    {
      ...early,
      seq: late.seq,
      revision: late.revision,
      text: "Pre-upgrade credential-bound result",
    },
    {
      ...early,
      revision: early.revision + 1,
      text: "A new revision under a prior sequence",
    },
    {
      ...early,
      postId: randomUUID(),
      text: "Different answer for the same run",
    },
  );
  side.activeHistory.push(...side.history.slice(-3));
  d.store.saveThread(thread, false);
  await d.restart();
  const cut = (await d.rows()).length;
  await d.reply(thread.id, "Continue the frozen side");
  const entries = (await d.rows()).slice(cut);
  assert.equal(entries[0].method, "thread/start");
  const wire = JSON.stringify(entries);
  assert.equal(count(wire, early.text), 1);
  for (const v of [
    "Pre-upgrade credential-bound result",
    "A new revision",
    "Different answer",
    "Late tool output",
    "Final parent result",
  ]) {
    assert.ok(!wire.includes(v));
    assert.ok(!JSON.stringify(d.store.thread(thread.id).side).includes(v));
  }
});

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": offline owner-only continuation drops native state and reconnects with a fresh assembly",
    async (t) => {
      const d = await device(t, kind);
      d.server.down = true;
      const first = await d.cmd("start", {
        ...d.agent(),
        channelId,
        prompt: marker,
        contextOffline: true,
      });
      const run = await d.done(first);
      assert.deepEqual(d.server.scheduled, []);
      assert.ok(d.usedChannels().includes(channelId));
      const cut = (await d.rows()).length;
      const second = await d.reply(run.threadId, "Private follow-up");
      assert.equal(
        (await receipt(d, second, false)).entry.detail.offline,
        true,
      );
      const sent = JSON.stringify((await d.rows()).slice(cut));
      assert.equal(count(sent, marker), 1);
      assert.equal(count(sent, "Private follow-up"), 1);
      assert.ok(!sent.includes(quote) && !sent.includes(active));
      d.server.down = false;
      await d.reply(run.threadId, "Reconnect securely");
      assert.equal(d.calls.at(-1).cursor, undefined);
      assert.equal(count(JSON.stringify((await d.inputs()).at(-1)), active), 1);
      d.server.down = true;
      const n = (await d.inputs()).length;
      await d.reply(
        run.threadId,
        "No offline bypass",
        { contextOffline: true },
        "failed",
      );
      assert.equal((await d.inputs()).length, n);
    },
  );
  test(
    kind +
      ": pre-send permission loss never reaches the adapter or a successful receipt",
    async (t) => {
      const d = await device(t, kind);
      const first = await d.start();
      const n = (await d.inputs()).length;
      const before = d.server.prepared.length;
      d.server.onPrepare = ({ channelId: destination, threadId, cursor }) => {
        assert.equal(destination, channelId);
        assert.equal(threadId, anchor);
        assert.equal(cursor.receipt, "receipt_2");
        assert.equal(cursor.accessId, accessId);
        d.server.denied = true;
      };
      d.server.version = 2;
      const failed = await d.reply(first, "Now restricted", {}, "failed");
      assert.ok(d.server.denied);
      assert.ok(d.server.prepared.length > before);
      assert.equal((await d.inputs()).length, n);
      assert.equal(d.store.retries.contextCursor(first).sequence, 1);
      assert.equal(
        (await receipt(d, failed, true)).contextReceipt.state,
        "unavailable",
      );
    },
  );
  test(
    kind +
      ": a small window retains the first objective, latest decision and a visible omission",
    async (t) => {
      const d = await device(t, kind);
      const first = await d.cmd("start", {
        ...d.agent(),
        channelId,
        parentThreadId: anchor,
        prompt: `${marker} keep deployment off. ${"work ".repeat(600)}`,
      });
      await d.done(first);
      await d.reply(
        first.threadId,
        `A follow-up. ${"last ".repeat(600)}Decision-341`,
      );
      process.env.WS_CONTEXT_WINDOW = "8192";
      d.server.window = 8192;
      const n = (await d.rows()).length;
      const child = await d.cmd("startSide", {
        ...d.agent(),
        channelId,
        parentAiThreadId: first.threadId,
        parentThreadId: first.threadId,
        prompt: "Small child request",
      });
      await d.done(child);
      const sent = JSON.stringify((await d.rows()).slice(n));
      for (const v of [
        marker,
        "Decision-341",
        sideMarker,
        "Small child request",
        "omitted or excerpted",
      ])
        assert.equal(count(sent, v), 1, v);
    },
  );
}

test("both composer generations reauthorize an online first input after withdrawal", async (t) => {
  const d = await device(t, "codex");
  await d.start();
  d.server.denied = true;
  const n = (await d.inputs()).length;
  for (const proof of [{}, { receipt: "initial", accessId }]) {
    const initial = d.calls.length;
    const request = await d.cmd("start", {
      ...d.agent(),
      channelId,
      parentThreadId: anchor,
      prompt: "Request current context",
      context: "<shared_from>Removed original</shared_from>",
      contextCursor: { sequence: 1, asOf, ...proof },
    });
    await d.done(request, "failed");
    assert.equal(d.calls.length, initial + 1);
    assert.equal(d.calls.at(-1).threadId, anchor);
    assert.equal((await d.inputs()).length, n);
  }
});

test("a delegated failure cannot permanently block a fresh side or compaction after a healthy turn", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  process.env.WS_CONTEXT_MODE = "fail";
  const failed = await d.reply(id, "Own failed request", {}, "failed");
  d.store.db
    .prepare("INSERT OR IGNORE INTO context_tool_runs VALUES(?)")
    .run(failed.id);
  d.store.db
    .prepare(
      "UPDATE run_delivery SET bound=1,done=1,last_state='failed' WHERE run_id=?",
    )
    .run(failed.id);
  process.env.WS_CONTEXT_MODE = "";
  await d.restart();
  await d.reply(id, "Healthy recovery");
  const n = (await d.rows()).length;
  const side = await d.cmd("startSide", {
    ...d.agent(),
    channelId,
    parentAiThreadId: id,
    parentThreadId: id,
    prompt: "Child after recovery",
  });
  await d.done(side);
  const rows = (await d.rows()).slice(n);
  assert.equal(count(JSON.stringify(rows), "Own failed request"), 1);
  assert.ok(!d.store.delivery.completedReferences(failed.id).length);
  const compact = await d.cmd("compact", {
    threadId: id,
    requestId: randomUUID(),
  });
  const status = await until(async () =>
    (await d.cmd("read", { threadId: id })).compactions.find(
      (c) => c.id === compact.id && c.state !== "running",
    ),
  );
  assert.equal(status.state, "completed", status.error);
});

const largePlugin = (text) => [
  {
    id: "1",
    plugin: "sample",
    title: "Sample",
    entrypoint: "thread",
    resource: "ui://sample/thread",
    content: [{ type: "text", text }],
  },
];
for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": a cold large plugin selection cannot bypass the selected model window",
    async (t) => {
      const d = await device(t, kind);
      process.env.WS_CONTEXT_WINDOW = "8192";
      d.server.window = 8192;
      const turn = await d.cmd("start", {
        ...d.agent(),
        channelId,
        parentThreadId: anchor,
        prompt: "Check this",
        pluginContexts: largePlugin("각".repeat(19500)),
      });
      const row = await d.done(turn, "failed");
      assert.match(row.error, /window/);
      if (kind === "work-system") assert.equal((await d.inputs()).length, 0);
      else
        assert.ok(
          !(await d.rows().catch(() => [])).some((e) => e.method === "input"),
        );
      assert.equal(d.store.retries.contextCursor(turn.threadId), undefined);
    },
  );
}

for (const kind of ["codex", "claude"]) {
  test(
    kind +
      ": failed resume budgets the entire formerly deduplicated plugin again",
    async (t) => {
      const d = await device(t, kind);
      process.env.WS_CONTEXT_WINDOW = "32768";
      const pluginContexts = largePlugin(`Plugin request ${"p".repeat(15400)}`);
      const turn = await d.cmd("start", {
        ...d.agent(),
        channelId,
        parentThreadId: anchor,
        prompt: "Use selected plugin",
        pluginContexts,
      });
      const run = await d.done(turn);
      const n = (await d.inputs()).length;
      assert.equal(n, 1);
      process.env.WS_CONTEXT_MODE = "reject";
      const refused = await d.reply(
        run.threadId,
        "n".repeat(12700),
        { pluginContexts },
        "failed",
      );
      assert.match(refused.error, /window/);
      assert.equal((await d.inputs()).length, n);
      assert.equal(d.store.retries.contextCursor(run.threadId).sequence, 1);
    },
  );
}

test("a delayed signed proof detects source drift before the first native send", async (t) => {
  const d = await device(t, "codex");
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  d.server.onPrepare = async () => {
    d.server.onPrepare = undefined;
    started.resolve();
    await release.promise;
  };
  const opening = d.start();
  await started.promise;
  assert.equal((await d.inputs()).length, 0);
  d.server.version = 3;
  release.resolve();
  const id = await opening;
  const input = JSON.stringify(await d.inputs());
  assert.equal(count(input, active), 0);
  assert.equal(count(input, revoked), 1);
  assert.equal(count(input, marker), 1);
  assert.equal(d.store.retries.contextCursor(id).sequence, 3);
});

test("a supplied handle cannot change owner or parent, accept a caller cutoff or replay after restart", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  const request = { parentAiThreadId: id, channelId, threadId: id };
  await assert.rejects(d.cmd("prepareSide", { ...request, cutoff: asOf }));
  await assert.rejects(
    d.cmd("prepareSide", { ...request, threadId: randomUUID() }),
    { code: "side_boundary_expired" },
  );
  const { handle } = await d.cmd("prepareSide", request);
  const input = {
    ...d.agent(),
    channelId,
    parentAiThreadId: id,
    parentThreadId: id,
    prompt: "Different request",
    sideHandle: handle,
  };
  await assert.rejects(
    d.cmd("startSide", { ...input, parentAiThreadId: randomUUID() }),
    { code: "side_boundary_expired" },
  );
  await assert.rejects(d.cmd("startSide", input), {
    code: "side_boundary_expired",
  });
  const next = await d.cmd("prepareSide", request);
  await d.restart();
  await assert.rejects(
    d.cmd("startSide", { ...input, sideHandle: next.handle }),
    { code: "side_boundary_expired" },
  );
});

test("a late cache denial and an interruption cannot replace or send synchronized owner history", async (t) => {
  const d = await device(t, "codex"),
    id = await d.start();
  const original = d.store.runs(id)[0];
  synchronize(d, original, "Later valid text", "Later valid answer");
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  d.server.authorizing = async () => {
    started.resolve();
    await release.promise;
  };
  const pending = await d.cmd("reply", { threadId: id, prompt: "Do not send" });
  await started.promise;
  await d.cmd("stop", pending);
  release.resolve();
  await d.done(pending, "interrupted");
  d.server.authorizing = undefined;
  d.server.cacheDenied = true;
  await d.reply(id, "Still denied", {}, "failed");
  assert.equal((await d.inputs()).length, 1);
  assert.equal(d.store.runs(id)[0].prompt, original.prompt);
  assert.equal(d.store.thread(id).sessionId, null);
});

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": manual compaction rechecks the exact pending scope after setup without a second assembly",
    async (t) => {
      const d = await device(t, kind),
        id = await d.start();
      const snapshots = d.calls.length;
      const sent = (await d.inputs()).length;
      const proofs = d.server.prepared.length;
      d.server.onPrepare = () => {
        d.server.denied = true;
      };
      const ref = await d.cmd("compact", {
        threadId: id,
        requestId: randomUUID(),
      });
      const status = await until(async () =>
        (await d.cmd("read", { threadId: id })).compactions.find(
          (c) => c.id === ref.id && c.state !== "running",
        ),
      );
      assert.equal(status.state, "failed");
      assert.equal(d.calls.length, snapshots + 1);
      assert.equal(d.server.prepared.length, proofs + 1);
      assert.equal(d.server.prepared.at(-1).cursor.accessId, accessId);
      assert.equal((await d.inputs()).length, sent);
      assert.equal(d.store.thread(id).sessionId, null);
      assert.equal(d.store.retries.contextCursor(id).sequence, 1);
    },
  );
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": one scoped member assembly and one preflight for a new online start with or without a parent",
    async (t) => {
      const d = await device(t, kind);
      const get = () => d.cmd("registrations.get", {});
      assert.equal((await get()).deviceContextAssembly, undefined);
      const request = {
        ...d.agent(),
        channelId,
        contextAssembly: "device-v1",
        mcpToken: "fixture",
        prompt: marker,
      };
      await assert.rejects(d.cmd("start", request), {
        code: "context_unavailable",
      });
      d.enableMemberTransport();
      assert.equal((await get()).deviceContextAssembly, 1);
      for (const parentThreadId of [null, anchor]) {
        const n = d.calls.length,
          before = d.server.prepared.length;
        const run = await d.done(
          await d.cmd("start", { ...request, parentThreadId }),
        );
        assert.equal(d.calls.length, n + 1);
        assert.equal(d.server.prepared.length, before + 1);
        const assembled = d.calls[n];
        assert.equal(assembled.channelId, channelId);
        assert.equal(assembled.threadId, parentThreadId ?? undefined);
        assert.deepEqual(assembled.excludeThreadIds, [run.threadId]);
        assert.deepEqual(d.server.prepared.at(-1), {
          channelId,
          threadId: parentThreadId ?? undefined,
          cursor: { sequence: 1, asOf, receipt: "receipt_1", accessId },
        });
        const sent = JSON.stringify((await d.inputs()).at(-1));
        for (const word of [active, marker]) assert.equal(count(sent, word), 1);
        assert.ok(!sent.includes("device-v1") && !sent.includes(accessId));
      }
      assert.deepEqual(d.server.scheduled, [250, 250]);
      for (const mixed of [
        { context: "Forged prior snapshot" },
        { contextCursor: { sequence: 1, asOf } },
        { remoteThreadId: randomUUID() },
        { contextOffline: true },
        { mcpToken: undefined },
        { contextAssembly: "unknown" },
      ])
        await assert.rejects(d.cmd("start", { ...request, ...mixed }));
      const before = (await d.inputs()).length;
      for (const failure of ["down", "denied", "unsupported"]) {
        d.server[failure] = true;
        const prior = localRecords(d);
        const trigger = d.cmd("start", {
          ...request,
          parentThreadId: anchor,
        });
        if (failure === "unsupported") {
          const run = await d.done(await trigger, "failed");
          assert.equal(d.store.retries.contextCursor(run.threadId), undefined);
        } else {
          await assert.rejects(trigger, {
            code: failure === "denied" ? "forbidden" : "context_unavailable",
          });
          assert.deepEqual(localRecords(d), prior);
        }
        assert.equal((await d.inputs()).length, before);
        d.server[failure] = false;
      }
      await d.cmd("cacheClear", { redownload: false });
      assert.equal((await get()).deviceContextAssembly, undefined);
      await assert.rejects(d.cmd("start", request), {
        code: "context_unavailable",
      });
    },
  );
}

const changed = () =>
  new LocalError("context_changed", "Server-only diagnostic", 409);
function localRecords(d) {
  return Object.fromEntries(
    [
      "threads",
      "runs",
      "outbox",
      "run_delivery",
      "run_events",
      "device_context",
      "context_receipts",
      "context_log",
    ].map((name) => [
      name,
      d.store.db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n,
    ]),
  );
}
function deviceStart(d, extra = {}, signal) {
  return d.cmd(
    "start",
    {
      ...d.agent(),
      channelId,
      parentThreadId: anchor,
      contextAssembly: "device-v1",
      mcpToken: "fixture",
      prompt: marker,
      ...extra,
    },
    { signal },
  );
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": a single assembly conflict reauthenticates and dispatches only the new snapshot once",
    async (t) => {
      const d = await device(t, kind);
      d.enableMemberTransport();
      let auth;
      d.server.beforeAssembly = () => {
        if (d.calls.length === 1) {
          auth = d.server.authentications;
          d.server.version = 2;
          throw changed();
        }
        assert.ok(d.server.authentications > auth);
      };
      const ref = await deviceStart(d);
      await d.done(ref);
      assert.equal(d.calls.length, 2);
      assert.deepEqual(d.calls[0], d.calls[1]);
      assert.equal(d.calls[1].cursor, undefined);
      assert.equal(d.calls[1].threadId, anchor);
      assert.deepEqual(d.calls[1].excludeThreadIds, [ref.threadId]);
      assert.deepEqual(
        d.server.prepared.map((p) => p.cursor.receipt),
        ["receipt_2"],
      );
      const sent = await d.inputs();
      assert.equal(sent.length, 1);
      for (const word of [next, marker, active])
        assert.equal(count(JSON.stringify(sent), word), 1);
      assert.equal(
        d.store.retries.contextCursor(ref.threadId).receipt,
        "receipt_2",
      );
      d.server.beforeAssembly = () => {
        throw changed();
      };
      const failed = await d.reply(
        ref.threadId,
        "A continuation is not a fresh start",
        {},
        "failed",
      );
      assert.match(failed.error, /changed.*try again/i);
      assert.equal(d.calls.length, 3);
      assert.equal((await d.inputs()).length, 1);
    },
  );
}

test("only a typed initial context_changed 409 is retried, and no denial can dispatch", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  for (const [error, expected] of [
    [changed(), 2],
    [new LocalError("forbidden", "Denied", 403), 1],
    [new LocalError("context_changed", "Denied", 403), 1],
    [new LocalError("other_conflict", "Different conflict", 409), 1],
    [new LocalError("unavailable", "Unavailable", 503), 1],
    [new TypeError("Offline"), 1],
  ]) {
    const before = d.calls.length;
    d.server.beforeAssembly = () => {
      throw error;
    };
    await assert.rejects(deviceStart(d), (failure) => {
      if (expected === 2) {
        assert.equal(failure.code, "context_changed");
        assert.match(failure.message, /changed.*try again/i);
        assert.doesNotMatch(failure.message, /reconnect|server-only/i);
      }
      return failure instanceof LocalError;
    });
    assert.equal(d.calls.length, before + expected);
    assert.ok(Object.values(localRecords(d)).every((n) => n === 0));
  }
  for (const loss of ["denied", "account"]) {
    const before = d.calls.length;
    d.server.beforeAssembly = () => {
      d.server.beforeAssembly = undefined;
      d.server[loss] = loss === "account" ? randomUUID() : true;
      throw changed();
    };
    await assert.rejects(deviceStart(d), { status: 403 });
    assert.ok(Object.values(localRecords(d)).every((n) => n === 0));
    assert.equal(d.calls.length, before + (loss === "account" ? 1 : 2));
    delete d.server[loss];
  }
  assert.equal(d.server.prepared.length, 0);
  assert.equal((await d.inputs()).length, 0);
});

test("interruption during an assembly conflict prevents reauthorization and any second request", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  const reached = Promise.withResolvers(),
    release = Promise.withResolvers();
  d.server.beforeAssembly = async () => {
    reached.resolve();
    await release.promise;
    throw changed();
  };
  const controller = new AbortController();
  const pending = deviceStart(d, {}, controller.signal);
  await reached.promise;
  const auth = d.server.authentications;
  controller.abort();
  release.resolve();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(d.server.authentications, auth);
  assert.equal(d.calls.length, 1);
  assert.equal(d.server.prepared.length, 0);
  assert.equal((await d.inputs()).length, 0);
  assert.ok(Object.values(localRecords(d)).every((n) => n === 0));
});

test("revoked channel or missing parent refuses a new private Write before any thread, outbox or receipt exists", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  const before = localRecords(d);
  for (const parentThreadId of [null, anchor]) {
    d.server.beforeAssembly = (input) => {
      assert.deepEqual(localRecords(d), before);
      assert.equal(input.channelId, channelId);
      assert.equal(input.threadId, parentThreadId ?? undefined);
      throw new LocalError("not_found", "Revoked portal: hidden name", 404);
    };
    await assert.rejects(
      deviceStart(d, {
        parentThreadId,
        channelDisplay: {
          name: "Withdrawn private room",
          type: "group_dm",
          folderPath: "",
        },
      }),
      (error) => {
        assert.equal(error.status, 404);
        assert.doesNotMatch(error.message, /hidden name|reconnect/i);
        return error.code === "not_found";
      },
    );
    assert.deepEqual(localRecords(d), before);
    assert.ok(!d.usedChannels().includes(channelId));
    assert.deepEqual(d.server.scheduled, []);
    assert.equal(d.server.prepared.length, 0);
    assert.equal((await d.inputs()).length, 0);
  }
  d.server.beforeAssembly = undefined;
  await d.done(await deviceStart(d));
  assert.equal(localRecords(d).threads, 1);
  assert.equal(d.calls.length, 3);
  assert.equal(d.server.prepared.length, 1);
  assert.equal((await d.inputs()).length, 1);
});

test("a successful initial assembly cannot outlive sign-out or an aborted desktop request", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  for (const reason of ["abort", "signout"]) {
    const reached = Promise.withResolvers(),
      release = Promise.withResolvers();
    const controller = new AbortController();
    d.server.beforeAssembly = async () => {
      reached.resolve();
      await release.promise;
    };
    const pending = deviceStart(d, {}, controller.signal);
    await reached.promise;
    if (reason === "abort") controller.abort();
    else await d.cmd("cacheClear", { redownload: false });
    release.resolve();
    await assert.rejects(
      pending,
      reason === "abort"
        ? { name: "AbortError" }
        : { code: "context_unavailable" },
    );
    assert.ok(Object.values(localRecords(d)).every((n) => n === 0));
    assert.equal(d.server.prepared.length, 0);
    assert.equal((await d.inputs()).length, 0);
  }
});

test("after pre-registration, a changed protected snapshot is never delivered or exposed on denied launch", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  d.server.onPrepare = () => {
    d.server.denied = true;
  };
  const run = await d.done(await deviceStart(d), "failed");
  assert.equal(d.server.prepared.length, 1);
  assert.equal((await d.inputs()).length, 0);
  assert.equal(d.store.retries.contextCursor(run.threadId), undefined);
  const journal = await d.cmd("getRun", {
    threadId: run.threadId,
    answerId: run.answerId,
    includeContext: true,
  });
  assert.ok(!JSON.stringify(journal).includes(active));
  assert.ok(!JSON.stringify(journal).includes(accessId));
  assert.equal(localRecords(d).context_receipts, 0);
});

test("a cold device repacks a large authorized first response once to the actual Pi window", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  d.server.window = 65536;
  d.server.multilingual = "자료 🧭 결정 ".repeat(8500);
  await d.done(await deviceStart(d));
  assert.equal(d.calls.length, 2);
  assert.equal(d.calls[0].maxCharacters, undefined);
  assert.ok(d.calls[1].maxCharacters < 20000);
  assert.deepEqual(d.calls[0].excludeThreadIds, d.calls[1].excludeThreadIds);
  assert.equal(d.server.prepared.length, 1);
  const rows = await d.inputs();
  assert.equal(rows.length, 1);
  const sent = JSON.stringify(rows);
  assert.equal(count(sent, marker), 1);
  assert.match(sent, /자료 🧭 결정/);
  assert.ok(Buffer.byteLength(sent) < 65536);
});

test("a failed first connection retains the need for channel-only authorization across restart and retry", async (t) => {
  const d = await device(t, "work-system");
  d.enableMemberTransport();
  d.failNextConnection();
  const run = await d.done(
    await deviceStart(d, { parentThreadId: null }),
    "failed",
  );
  assert.match(run.error, /No model connection/);
  assert.equal(d.store.retries.contextCursor(run.threadId), undefined);
  assert.equal(d.server.prepared.length, 0);
  assert.equal(d.calls.length, 1);
  assert.equal((await d.inputs()).length, 0);
  await d.restart();
  d.enableMemberTransport();
  d.server.version = 2;
  await d.retry(run);
  assert.equal(d.calls.length, 2);
  assert.equal(d.calls[1].cursor, undefined);
  assert.equal(d.calls[1].threadId, undefined);
  assert.deepEqual(d.calls[1].excludeThreadIds, [run.threadId]);
  assert.deepEqual(
    d.server.prepared.map((p) => p.cursor.receipt),
    ["receipt_2"],
  );
  const sent = await d.inputs();
  assert.equal(sent.length, 1);
  assert.equal(count(JSON.stringify(sent), marker), 1);
  assert.equal(count(JSON.stringify(sent), next), 1);
});

const handover = "Mina is checking the proof. Sign-off is pending.";
async function frozenDelivery(t, kind) {
  const d = await device(t, kind);
  const id = randomUUID(),
    parent = randomUUID(),
    ancestor = randomUUID();
  const original = "Record the inspection. Release is on hold.";
  const ref = (role, text) => ({
    kind: "post",
    role,
    postId: randomUUID(),
    authorId: owner,
    sourceThreadId: parent,
    ...(role === "assistant" && { runId: randomUUID() }),
    createdAt: asOf,
    editedAt: null,
    text,
    revision: 1,
    bodyHash: createHash("sha256").update(text).digest("hex"),
  });
  const prompt = ref("user", original),
    answer = ref("assistant", handover);
  const side = {
    parentAiThreadId: parent,
    baseRunId: answer.runId,
    external: {
      channelId,
      threadId: anchor,
      excludeThreadIds: [ancestor, parent, id],
    },
    history: [prompt, answer],
  };
  d.server.root = {
    id,
    authorId: owner,
    authorAgent: null,
    channelId,
    projectId: null,
    parentThreadId: parent,
    body: "Frozen task",
    isPrivate: true,
    replyCount: 0,
    deletedAt: null,
    createdAt: asOf,
    agentPostKind: "thread",
  };
  d.server.side = side;
  const run = await d.done(
    await d.cmd("start", {
      ...d.agent(),
      channelId,
      remoteThreadId: id,
      prompt: "Check ownership",
    }),
  );
  d.synced(run);
  const first = JSON.stringify(await d.rows());
  assert.equal(count(first, handover), 1);
  assert.deepEqual(d.calls[0].replayAnswerIds, [answer.postId]);
  assert.ok(d.store.retries.checkpoints.read(id).saved.historyProof);
  const turn = async (text, state) => {
    const n = (await d.rows()).length;
    await d.reply(id, text, {}, state);
    return (await d.rows()).slice(n);
  };
  const withdraw = async () => {
    d.server.side = { ...side, baseRunId: null, history: [prompt] };
    d.server.version = 3;
    const denied = JSON.stringify(
      await turn("What remains while access is unavailable?"),
    );
    assert.ok(!denied.includes(handover) && !denied.includes(active));
    assert.ok(denied.includes(original));
    assert.ok(
      !JSON.stringify(d.store.thread(id).side.history).includes(handover),
    );
    assert.ok(
      !JSON.stringify(d.store.retries.checkpoints.read(id)).includes(handover),
    );
  };
  await withdraw();
  d.server.version = 2;
  d.server.side = side;
  return { d, id, run, side, prompt, answer, turn, withdraw };
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": regrant restores the exact frozen assignee only after fresh replay and owner authorization",
    async (t) => {
      const { d, id, run, turn, answer, withdraw, side } = await frozenDelivery(
        t,
        kind,
      );
      await d.restart();
      const granted = JSON.stringify(
        await turn("Who owns the remaining task?"),
      );
      for (const word of [handover, "Who owns the remaining task?", sideMarker])
        assert.equal(count(granted, word), 1, word);
      assert.match(sideMarker, /Attribute claims to their source/);
      assert.match(sideMarker, /Only when asked about an unavailable source/);
      assert.deepEqual(d.server.checks.at(-1), {
        answerId: run.answerId,
        checkContextAccess: {
          runId: run.id,
          channelId,
          threadId: anchor,
          accessId,
        },
      });
      assert.ok(d.calls.at(-1).replayAnswerIds.includes(answer.postId));
      assert.equal(d.server.prepared.at(-1).cursor.sequence, 2);
      const steady = JSON.stringify(await turn("Continue the handover"));
      assert.equal(count(steady, handover), kind === "work-system" ? 1 : 0);
      assert.equal(d.calls.at(-1).cursor.sequence, 2);
      if (kind !== "work-system") {
        process.env.WS_CONTEXT_MODE = "reject";
        const failedResume = JSON.stringify(
          await turn("After loss of the native session"),
        );
        assert.equal(count(failedResume, handover), 1);
        assert.equal(
          count(failedResume, "After loss of the native session"),
          1,
        );
        process.env.WS_CONTEXT_MODE = "";
      }
      await withdraw();
      d.server.side = side;
      d.server.version = 2;
      d.server.deniedRuns.add(run.id);
      const blocked = JSON.stringify(
        await turn("The old delivery is no longer valid"),
      );
      assert.ok(!blocked.includes(handover));
      assert.equal((await receipt(d, run, true)).contextText, undefined);
      assert.ok(
        !d.store.delivery
          .completedReferences(run.id)
          .some((r) => r.text === handover),
      );
      assert.ok(
        !JSON.stringify(await d.cmd("read", { threadId: id })).includes(
          handover,
        ),
      );
    },
  );

  test(
    kind +
      ": an ordinary regrant requires a verified prefix and leaves the old journal redacted",
    async (t) => {
      const d = await device(t, kind),
        id = await d.start();
      const first = d.store.runs(id)[0];
      synchronize(d, first);
      process.env.WS_CONTEXT_ANSWER = "Later unrelated result";
      const confirming = await d.reply(id, "Confirm the current revision");
      d.synced(confirming);
      const original = d.server.posts;
      assert.ok(d.store.retries.checkpoints.read(id).saved.historyProof);
      d.server.posts = [original[0]];
      d.server.version = 3;
      const n = (await d.rows()).length;
      await d.reply(id, "After withdrawal");
      assert.ok(!JSON.stringify((await d.rows()).slice(n)).includes(quote));
      d.server.version = 2;
      d.server.posts = original;
      await d.restart();
      const before = (await d.rows()).length;
      await d.reply(id, "Restore the confirmed result");
      const wire = JSON.stringify((await d.rows()).slice(before));
      assert.equal(count(wire, quote), 1);
      assert.equal(count(wire, "Restore the confirmed result"), 1);
      assert.equal(
        d.server.checks.at(-1).checkContextAccess.runId,
        confirming.id,
      );
      assert.ok(d.calls.at(-1).replayAnswerIds.includes(first.answerId));
      assert.equal((await receipt(d, first, true)).contextText, undefined);
      assert.ok(d.store.retries.checkpoints.redacted(id).has(first.answerId));
      const cut = (await d.rows()).length;
      d.server.posts = [
        original[0],
        {
          ...original[1],
          editedAt: "2026-12-28T02:01:00.000Z",
          body: "Newer text under the old ID",
        },
      ];
      await d.reply(id, "An edit is not a regrant");
      const edited = JSON.stringify((await d.rows()).slice(cut));
      assert.ok(!edited.includes(quote));
    },
  );
}

test("regrant cannot substitute a changed branch, widened cutoff, later attempt or different frozen version", async (t) => {
  const { d, side, prompt, answer, turn } = await frozenDelivery(
    t,
    "work-system",
  );
  const newer = "Later release and approval";
  for (const change of [
    { postId: randomUUID() },
    { runId: randomUUID() },
    { authorId: randomUUID() },
    { sourceThreadId: side.external.excludeThreadIds[0] },
    { revision: 2 },
    { editedAt: asOf },
    { createdAt: "2026-12-28T01:00:00.000Z" },
    { bodyHash: "a".repeat(64) },
    { text: newer },
    { kind: "item", seq: 5 },
  ]) {
    d.server.side = { ...side, history: [prompt, { ...answer, ...change }] };
    const text = JSON.stringify(await turn("Check only the saved version"));
    assert.ok(
      !text.includes(handover) && !text.includes(newer),
      JSON.stringify(change),
    );
  }
  const late = {
    ...prompt,
    postId: randomUUID(),
    text: newer,
    bodyHash: createHash("sha256").update(newer).digest("hex"),
  };
  for (const change of [
    { history: [prompt, answer, late] },
    { history: [answer, prompt] },
    { baseRunId: randomUUID() },
    { external: { ...side.external, threadId: randomUUID() } },
  ]) {
    d.server.side = { ...side, ...change };
    const text = JSON.stringify(await turn("Stay on the same path"));
    assert.ok(!text.includes(handover) && !text.includes(newer));
  }
  assert.equal(d.server.checks.length, 0);
});

test("a returned side post cannot bypass a missing replay grant, a failed owner check, or a late withdrawal", async (t) => {
  const { d, answer, turn } = await frozenDelivery(t, "codex");
  d.server.missing = answer.postId;
  assert.ok(
    !JSON.stringify(await turn("No direct replay grant")).includes(handover),
  );
  d.server.missing = undefined;
  d.server.legacy = true;
  await turn("No replay evidence", "failed");
  d.server.legacy = false;
  d.server.onPrepare = () => {
    d.server.denied = true;
  };
  const denied = JSON.stringify(
    await turn("Withdrawn before the final write", "failed"),
  );
  assert.ok(!denied.includes(handover));
  assert.ok(!denied.includes("thread/inject_items"));
});

test("an older checkpoint without exact delivery evidence never reintroduces purged side text", async (t) => {
  const { d, id, turn } = await frozenDelivery(t, "work-system");
  d.store.db
    .prepare(
      "UPDATE device_context SET checkpoint=json_remove(checkpoint,'$.historyProof') WHERE thread_id=?",
    )
    .run(id);
  await d.restart();
  const text = JSON.stringify(await turn("No earlier proof"));
  assert.ok(!text.includes(handover));
  assert.equal(d.server.checks.length, 0);
});

test("a regrant restores the confirmed post without importing a later item or a pending local change", async (t) => {
  const { d, answer, side, prompt, turn } = await frozenDelivery(
    t,
    "work-system",
  );
  const late = "New intermediate result after opening";
  d.server.side = {
    ...side,
    history: [
      prompt,
      {
        ...answer,
        kind: "item",
        seq: 42,
        text: late,
        bodyHash: createHash("sha256").update(late).digest("hex"),
      },
      answer,
    ],
  };
  d.store.db
    .prepare("INSERT INTO outbox(id,revision,data,synced) VALUES(?,1,'{}',0)")
    .run(answer.postId);
  const pending = JSON.stringify(await turn("Pending changes"));
  assert.ok(!pending.includes(handover) && !pending.includes(late));
  d.store.db
    .prepare("UPDATE outbox SET synced=1 WHERE id=?")
    .run(answer.postId);
  const wire = JSON.stringify(await turn("Use only the confirmed message"));
  assert.equal(count(wire, handover), 1);
  assert.ok(!wire.includes(late));
  assert.equal(d.calls.at(-1).frozenItemAnswerIds, undefined);
});

test("a stalled channel does not hold the list, local runs or an already reconciled conversation", {
  timeout: 15000,
}, async (t) => {
  const d = await device(t, "work-system");
  const local = await d.start();
  const remote = randomUUID();
  d.server.root = {
    id: remote,
    channelId,
    projectId: null,
    body: "Ready conversation",
    createdAt: asOf,
    parentThreadId: null,
    authorId: owner,
    authorAgent: null,
    deletedAt: null,
  };
  await d.cmd("cacheRefresh", {});
  const slow = randomUUID();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.signal.addEventListener("abort", release.resolve, { once: true });
  const call = d.cache.call;
  t.mock.method(d.cache, "call", async (name, input) => {
    if (name === "cache.listChanges")
      return {
        cursor: 2,
        revokedChannelIds: [],
        resyncChannelIds: [],
        channels: [],
        contexts: [],
        upsertPosts: [],
        deletedPosts: [],
        sharedChanges: [],
      };
    if (name === "cache.exportChannel" && input.channelId === slow) {
      entered.resolve();
      await release.promise;
      throw new TypeError("Disconnected");
    }
    return call(name, input);
  });
  d.cache.recordUsedChannel(slow);
  const updating = assert.rejects(d.cmd("cacheRefresh", {}), /Disconnected/);
  await entered.promise;
  try {
    const checks = d.server.authentications;
    const [own, list, cached] = await Promise.all([
      d.cmd("read", { threadId: local }),
      d.cmd("list", {}),
      d.cmd("cachedThread", { threadId: remote }),
    ]);
    assert.equal(own.runs[0].answer, quote);
    assert.deepEqual(new Set(list.map((r) => r.id)), new Set([local, remote]));
    assert.equal(cached.messages[0].content[0].text, d.server.root.body);
    assert.equal(d.server.authentications, checks);
  } finally {
    release.resolve();
    await updating;
  }
});

test("an imported read overlaps the compaction export without opening a partial projection", async (t) => {
  const { d, id, turn } = await frozenDelivery(t, "codex");
  await turn("Verify the recovered reply");
  const before = (await d.inputs()).length;
  const checks = d.server.checks.length;
  const proofs = d.server.prepared.length;

  // Pause the real download between its syncing marker and final member check.
  const cache = d.cache;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const authenticate = cache.authenticated.bind(cache);
  t.mock.method(cache, "authenticated", async () => {
    if (cache.syncingChannelIds().includes(channelId)) {
      entered.resolve();
      await release.promise;
    }
    return authenticate();
  });
  const path = cache.threadFilePath.bind(cache);
  const opened = [];
  t.mock.method(cache, "threadFilePath", (threadId) => {
    if (threadId === id)
      opened.push(cache.syncingChannelIds().includes(channelId));
    return path(threadId);
  });

  const pending = await d.cmd("compact", {
    threadId: id,
    requestId: randomUUID(),
  });
  await entered.promise;
  let reading;
  try {
    assert.equal((await cache.readChannelMeta(channelId)).status, "syncing");
    reading = d.cmd("read", { threadId: id });
  } finally {
    release.resolve();
  }
  const view = await reading;
  assert.equal(view.history[0].metadata.thread_id, id);
  assert.ok(opened.length > 0 && opened.every((syncing) => !syncing));
  const result = await until(async () =>
    (await d.cmd("read", { threadId: id })).compactions.find(
      (c) => c.id === pending.id && c.state !== "running",
    ),
  );
  assert.equal(result.state, "completed", result.error);
  assert.equal((await d.inputs()).length, before + 1);
  assert.equal(d.server.checks.length, checks + 1);
  assert.equal(d.server.prepared.length, proofs + 1);
});

test("losing the earlier source proof blocks manual compaction of a recovered native session", async (t) => {
  const { d, run, id, turn } = await frozenDelivery(t, "codex");
  const wire = JSON.stringify(await turn("Return to the original version"));
  assert.ok(wire.includes(handover));
  const before = (await d.inputs()).length;
  const checks = d.server.checks.length;
  d.server.deniedRuns.add(run.id);
  const pending = await d.cmd("compact", {
    threadId: id,
    requestId: randomUUID(),
  });
  const result = await until(async () =>
    (await d.cmd("read", { threadId: id })).compactions.find(
      (c) => c.id === pending.id && c.state !== "running",
    ),
  );
  assert.equal(result.state, "failed");
  assert.equal((await d.inputs()).length, before);
  assert.equal(d.server.checks.length, checks + 1);
  assert.equal(d.store.thread(id).sessionId, null);
});

test("interrupting the original-delivery check cannot expose a returned frozen answer", async (t) => {
  const { d, id } = await frozenDelivery(t, "codex");
  const before = (await d.rows()).length;
  const entry = Promise.withResolvers(),
    release = Promise.withResolvers();
  d.server.waitForCheck = async () => {
    entry.resolve();
    await release.promise;
  };
  const pending = await d.cmd("reply", {
    threadId: id,
    prompt: "Wait for verification",
  });
  await entry.promise;
  await d.cmd("stop", pending);
  release.resolve();
  await d.done(pending, "interrupted");
  assert.equal((await d.rows()).length, before);
  assert.equal(
    d.store.retries.checkpoints.read(id).saved.historyProof.restored,
    false,
  );
  assert.ok(
    !JSON.stringify(d.store.thread(id).side.history).includes(handover),
  );
});

function remoteTurn(d) {
  const root = {
    id: randomUUID(),
    channelId,
    authorId: owner,
    authorAgent: null,
    projectId: null,
    parentThreadId: anchor,
    agentPostKind: "thread",
    createdAt: "2026-12-27T00:00:00.000Z",
    deletedAt: null,
    isPrivate: true,
    body: "Imported thread title",
    replyCount: 3,
  };
  d.server.root = root;
  const reply = {
    ...root,
    parentThreadId: root.id,
    createdAt: asOf,
    replyCount: 0,
    replayPromptKey: "1".repeat(64),
    agentPostKind: "prompt",
  };
  const prompt = {
    ...reply,
    id: "ea002233-4455-4677-8899-aabbccddeeff",
    body: "Imported question",
  };
  const answer = {
    ...reply,
    id: "01002233-4455-4677-8899-aabbccddeeff",
    body: "Imported response",
    agentPostKind: "answer",
    authorAgent: "Assistant",
  };
  const middle = {
    ...reply,
    id: "55002233-4455-4677-8899-aabbccddeeff",
    body: "Unrelated slot",
    replayPromptKey: undefined,
  };
  d.server.posts = [answer, middle, prompt];
  return { root, prompt, answer, middle };
}

function assertTurn(rows, ...words) {
  const text = JSON.stringify(rows);
  let previous = -1;
  for (const word of words) {
    assert.equal(count(text, word), 1, word);
    const index = text.indexOf(word);
    assert.ok(index > previous, word);
    previous = index;
  }
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": imported turns are available immediately at side preparation and never expand at redemption",
    async (t) => {
      const d = await device(t, kind);
      const { root, prompt, answer, middle } = remoteTurn(d);
      const removed = {
        ...middle,
        id: randomUUID(),
        body: "Removed before redemption",
      };
      d.server.posts.push(removed);
      const ref = await d.cmd("start", {
        ...d.agent(),
        channelId,
        remoteThreadId: root.id,
        prompt: "First local request",
      });
      const first = await d.done(ref);
      assertTurn(
        await d.rows(),
        prompt.body,
        middle.body,
        answer.body,
        first.prompt,
      );
      const { handle } = await d.cmd("prepareSide", {
        parentAiThreadId: root.id,
        channelId,
      });
      const late = {
        ...middle,
        id: randomUUID(),
        body: "Arrived after opening",
      };
      d.server.posts = [answer, middle, prompt, late];
      const offset = (await d.rows()).length;
      const child = await d.cmd("startSide", {
        ...d.agent(),
        channelId,
        parentAiThreadId: root.id,
        parentThreadId: root.id,
        sideHandle: handle,
        prompt: "New child only",
      });
      await d.done(child);
      const { history, manifest } = d.store.thread(child.threadId).side;
      const expected = [
        prompt.id,
        middle.id,
        answer.id,
        first.promptId,
        first.answerId,
      ];
      for (const rows of [history, manifest.history])
        assert.deepEqual(
          rows.map((p) => p.postId),
          expected,
        );
      const sent = (await d.rows()).slice(offset);
      assertTurn(
        sent,
        prompt.body,
        middle.body,
        answer.body,
        first.prompt,
        first.answer,
        sideMarker,
        "New child only",
      );
      for (const skipped of [removed.body, late.body])
        assert.ok(!JSON.stringify(sent).includes(skipped));
      assert.ok(d.calls.at(-1).replayAnswerIds.includes(answer.id));
    },
  );
}

test("an old imported order forces one rebuild, then stable resume and fresh fallback preserve the correction", async (t) => {
  const d = await device(t, "codex");
  const { root, prompt, answer, middle } = remoteTurn(d);
  delete answer.replayPromptKey;
  await d.done(
    await d.cmd("start", {
      ...d.agent(),
      channelId,
      remoteThreadId: root.id,
      prompt: "On an older server",
    }),
  );
  assertTurn(await d.rows(), answer.body, middle.body, prompt.body);
  exactLocation(d, root.id, await lastNativePrompt(d));
  answer.replayPromptKey = prompt.replayPromptKey;
  const send = async (question) => {
    const offset = (await d.rows()).length;
    await d.reply(root.id, question);
    return (await d.rows()).slice(offset);
  };
  const rebuilt = await send("After upgrade");
  assert.equal(rebuilt[0].method, "thread/start");
  exactLocation(d, root.id, await lastNativePrompt(d));
  assertTurn(rebuilt, prompt.body, middle.body, answer.body, "After upgrade");
  assert.deepEqual(
    (await send("Stable")).map((r) => r.method),
    ["thread/resume", "input"],
  );
  assert.equal(await lastNativePrompt(d), "Stable");
  process.env.WS_CONTEXT_MODE = "reject";
  assertTurn(
    await send("Recover"),
    prompt.body,
    middle.body,
    answer.body,
    "Recover",
  );
  exactLocation(d, root.id, await lastNativePrompt(d));
});

test("a restored inverted side projects only confirmed posts, keeps a same-ID item and never rewrites the old snapshot", async (t) => {
  const d = await device(t, "codex");
  const { root, prompt, answer } = remoteTurn(d);
  const parent = randomUUID();
  root.parentThreadId = parent;
  const runId = randomUUID();
  d.server.posts = [];
  const post = {
    kind: "post",
    sourceThreadId: parent,
    createdAt: asOf,
    authorId: owner,
    editedAt: null,
    revision: 1,
  };
  const history = [
    { ...post, role: "assistant", postId: answer.id, runId, text: answer.body },
    {
      ...post,
      kind: "item",
      role: "assistant",
      postId: answer.id,
      runId,
      seq: 1,
      text: "Frozen commentary",
    },
    { ...post, role: "user", postId: prompt.id, text: prompt.body },
  ];
  d.server.side = {
    parentAiThreadId: parent,
    baseRunId: runId,
    external: {
      channelId,
      threadId: anchor,
      excludeThreadIds: [parent, root.id],
    },
    history,
  };
  await d.done(
    await d.cmd("start", {
      ...d.agent(),
      channelId,
      remoteThreadId: root.id,
      prompt: "Before correction",
    }),
  );
  assertTurn(
    await d.rows(),
    answer.body,
    "Frozen commentary",
    prompt.body,
    sideMarker,
  );
  const before = (await d.rows()).length;
  d.server.side.replyPairs = [{ promptId: prompt.id, answerId: answer.id }];
  await d.reply(root.id, "Correct the reference");
  const after = (await d.rows()).slice(before);
  assert.equal(after[0].method, "thread/start");
  assertTurn(
    after,
    prompt.body,
    "Frozen commentary",
    answer.body,
    sideMarker,
    "Correct the reference",
  );
  assert.deepEqual(
    d.store.thread(root.id).side.history.map((p) => p.text),
    history.map((p) => p.text),
  );
  const offset = (await d.rows()).length;
  await d.reply(root.id, "Continue corrected history");
  assert.deepEqual(
    (await d.rows()).slice(offset).map((r) => r.method),
    ["thread/resume", "input"],
  );
});

async function restartDelivery(t, kind, { side = false, echoes = false } = {}) {
  const d = await device(t, kind);
  const { root, prompt, answer, middle } = remoteTurn(d);
  const parent = randomUUID();
  delete answer.replayPromptKey;
  if (side) {
    root.parentThreadId = parent;
    d.server.posts = [];
    const ref = (post, role) => ({
      kind: "post",
      sourceThreadId: parent,
      role,
      postId: post.id,
      text: post.body,
      authorId: owner,
      createdAt: asOf,
      editedAt: null,
      revision: 1,
      bodyHash: createHash("sha256").update(post.body).digest("hex"),
      ...(role === "assistant" && { runId: randomUUID() }),
    });
    const prior = ref(answer, "assistant");
    d.server.side = {
      parentAiThreadId: parent,
      baseRunId: prior.runId,
      external: {
        channelId,
        threadId: anchor,
        excludeThreadIds: [parent, root.id],
      },
      history: [prior, ref(middle, "user"), ref(prompt, "user")],
    };
  }
  const first = await d.done(
    await d.cmd("start", {
      ...d.agent(),
      channelId,
      remoteThreadId: root.id,
      prompt: "Prior local request",
    }),
  );
  const finish = (run, offset) => {
    if (!echoes) return d.synced(run);
    const earlier = d.server.posts;
    synchronize(d, run);
    d.server.root = root;
    for (const [i, post] of d.server.posts.entries())
      post.createdAt = new Date(Date.parse(asOf) + offset + i).toISOString();
    d.server.posts = [...earlier, ...d.server.posts];
  };
  finish(first, 10);
  assert.ok(d.store.retries.checkpoints.read(root.id).saved.historyProof);
  process.env.WS_CONTEXT_ANSWER = "Child's separate status";
  const last = await d.reply(root.id, "Last request before restart");
  finish(last, 20);
  const checkpoint = d.store.retries.checkpoints.read(root.id).saved;
  assert.equal(
    checkpoint.historyProof.runId,
    echoes && !side ? last.id : first.id,
  );
  if (echoes) d.server.sources = checkpoint.replay;
  await d.restart();
  d.server.restart = true;
  d.server.version = 2;
  if (side)
    d.server.side.replyPairs = [{ promptId: prompt.id, answerId: answer.id }];
  else answer.replayPromptKey = prompt.replayPromptKey;
  const send = async (question, state) => {
    const offset = (await d.rows()).length;
    await d.reply(root.id, question, {}, state);
    return (await d.rows()).slice(offset);
  };
  return { d, root, prompt, answer, middle, first, last, send };
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": cold rebuild verifies the pre-upgrade frozen prefix and last delivery before replaying both generations",
    async (t) => {
      const { d, root, prompt, answer, middle, first, last, send } =
        await restartDelivery(t, kind, { side: true });
      const fresh = await send("Resume after restart");
      assertTurn(
        fresh,
        prompt.body,
        middle.body,
        answer.body,
        sideMarker,
        first.prompt,
        first.answer,
        last.prompt,
        last.answer,
        "Resume after restart",
      );
      assert.ok(!fresh.some((r) => r.method === "thread/resume" || r.resume));
      assert.deepEqual(
        d.server.checks.map((r) => r.checkContextAccess.runId),
        [first.id, last.id],
      );
      assert.equal(d.server.prepared.at(-1).cursor.sequence, 2);
      assert.equal(d.store.retries.checkpoints.redacted(root.id).size, 0);
      const stable = await send("Next stable turn");
      if (kind === "codex")
        assert.deepEqual(
          stable.map((r) => r.method),
          ["thread/resume", "input"],
        );
      if (kind === "claude") assert.ok(stable[0].resume);
      assert.equal(
        count(JSON.stringify(stable), answer.body),
        kind === "work-system" ? 1 : 0,
      );
      assert.equal(d.server.checks.length, 2);
    },
  );
}

test("a cold main replay checks the prior prefix in recorded order and sends the corrected order once", async (t) => {
  const { d, root, prompt, answer, middle, first, last, send } =
    await restartDelivery(t, "codex");
  const prior = d.store.retries.checkpoints.read(root.id).saved.historyProof;
  const fresh = await send("Recover the main thread");
  assert.doesNotMatch(JSON.stringify(fresh), /Earlier answers are historical/);
  assertTurn(
    fresh,
    prompt.body,
    middle.body,
    answer.body,
    first.prompt,
    first.answer,
    last.prompt,
    last.answer,
    "Recover the main thread",
  );
  assert.notEqual(
    d.store.retries.checkpoints.read(root.id).saved.historyProof.digest,
    prior.digest,
  );
  assert.deepEqual(
    (await send("Next stable turn")).map((r) => r.method),
    ["thread/resume", "input"],
  );
});

for (const refusal of [
  "prefix",
  "latest",
  "denied answer",
  "edit",
  "delete",
  "missing proof",
  "changed account",
  "late withdrawal",
]) {
  test(`a cold rebuild cannot carry answers after ${refusal}`, async (t) => {
    const { d, root, answer, first, last, send } = await restartDelivery(
      t,
      "codex",
    );
    if (refusal === "prefix") d.server.deniedRuns.add(first.id);
    if (refusal === "latest") d.server.deniedRuns.add(last.id);
    if (refusal === "denied answer") d.server.missing = answer.id;
    if (refusal === "edit") answer.body = "New revision";
    if (refusal === "delete")
      d.server.posts = d.server.posts.filter((p) => p.id !== answer.id);
    if (refusal === "missing proof")
      d.store.db
        .prepare(
          "UPDATE device_context SET checkpoint=json_remove(checkpoint,'$.historyProof') WHERE thread_id=?",
        )
        .run(root.id);
    if (refusal === "changed account") d.server.account = randomUUID();
    if (refusal === "late withdrawal")
      d.server.onPrepare = () => {
        d.server.denied = true;
      };
    const blocked =
      refusal === "changed account" || refusal === "late withdrawal";
    const rows = await send(
      "Revalidate this request",
      blocked ? "failed" : "completed",
    );
    if (blocked)
      assert.ok(
        !rows.some((r) => ["input", "thread/inject_items"].includes(r.method)),
      );
    for (const value of ["Imported response", first.answer, last.answer])
      assert.ok(!JSON.stringify(rows).includes(value), value);
    assert.ok(!rows.some((r) => r.method === "thread/resume"));
  });
}

test("upgrading after an old reader restored a raw prefix keeps only its verified answers", async (t) => {
  const { d, root, prompt, answer, middle, first, last, send } =
    await restartDelivery(t, "codex", { side: true });
  delete d.server.side.replyPairs;
  d.server.version = 3;
  process.env.WS_CONTEXT_ANSWER = "After the first rebuild";
  await send("Original rebuild");
  d.server.version = 2;
  d.server.restart = false;
  const raw = await send("Old reader restoration");
  assertTurn(raw, answer.body, middle.body, prompt.body);
  assert.equal(
    d.store.retries.checkpoints.read(root.id).saved.historyProof.restored,
    true,
  );
  await d.restart();
  d.server.side.replyPairs = [{ promptId: prompt.id, answerId: answer.id }];
  const corrected = await send("Upgrade the restored session");
  assertTurn(corrected, prompt.body, middle.body, answer.body, sideMarker);
  for (const skipped of [first.answer, last.answer])
    assert.ok(!JSON.stringify(corrected).includes(skipped));
  assert.equal(d.server.checks.at(-1).checkContextAccess.runId, first.id);
  assert.deepEqual(
    (await send("Resume the corrected session")).map((m) => m.method),
    ["thread/resume", "input"],
  );
  d.server.deniedRuns.add(first.id);
  assert.ok(
    !JSON.stringify(await send("Lose the old source")).includes(answer.body),
  );
});

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": revised live prompts retain independently verified answers in a fresh session",
    async (t) => {
      const { d, root, prompt, middle, answer, first, last, send } =
        await restartDelivery(t, kind, { echoes: true });
      const state = d.store.retries.checkpoints;
      const previous = state.read(root.id).saved;
      prompt.body = "Revised private request";
      middle.body = "Second amended detail";
      const fresh = await send("Continue the decision");
      assertTurn(
        fresh,
        prompt.body,
        middle.body,
        answer.body,
        first.prompt,
        first.answer,
        last.prompt,
        last.answer,
        "Continue the decision",
      );
      assert.equal(
        count(JSON.stringify(fresh), "Earlier answers are historical."),
        1,
      );
      assert.doesNotMatch(
        JSON.stringify(fresh),
        /Imported question|Unrelated slot|journal preview/,
      );
      assert.ok(!fresh.some((r) => r.method === "thread/resume" || r.resume));
      assert.deepEqual(
        d.server.checks.map((c) => c.checkContextAccess.sourceThreadIds),
        [[answer.id, first.answerId]],
      );
      assert.equal(state.redacted(root.id).size, 0);
      assert.notEqual(
        state.read(root.id).saved.historyProof.digest,
        previous.historyProof.digest,
      );
      assert.equal(
        state.read(root.id).saved.historyProof.through,
        last.answerId,
      );
      assert.ok(d.server.prepared.at(-1).cursor.accessId);
      const next = await send("Resume after verification");
      assert.equal(
        count(JSON.stringify(next), "Earlier answers are historical."),
        kind === "work-system" ? 1 : 0,
      );
      assert.equal(state.read(root.id).saved.revisedHistory, true);
      await d.restart();
      process.env.WS_CONTEXT_MODE = "reject";
      const fallback = JSON.stringify(
        await send("Full replay after a restart"),
      );
      assert.equal(count(fallback, "Earlier answers are historical."), 1);
      assert.equal(count(fallback, answer.body), 1);
      assert.doesNotMatch(fallback, /Imported question|\[Edited prompt\]/);
      if (kind === "codex")
        assert.deepEqual(
          next.map((m) => m.method),
          ["thread/resume", "input"],
        );
      if (kind === "claude") assert.ok(next[0].resume);
      assert.equal(
        count(JSON.stringify(next), answer.body),
        kind === "work-system" ? 1 : 0,
      );
    },
  );
}

for (const loss of [
  "unsupported",
  "incomplete",
  "duplicate",
  "missing",
  "denied",
  "replaced answer",
  "late edit",
]) {
  test(`revised prompts cannot carry prior answers after ${loss}`, async (t) => {
    const { d, prompt, answer, first, last, send } = await restartDelivery(
      t,
      "codex",
      { echoes: true },
    );
    prompt.body = "Changed private prompt";
    if (loss === "unsupported") delete d.server.sources;
    if (loss === "incomplete") d.server.sources = [answer.id];
    if (loss === "duplicate") d.server.sources = [answer.id, answer.id];
    if (loss === "missing")
      d.server.posts = d.server.posts.filter((p) => p.id !== answer.id);
    if (loss === "denied") d.server.missing = answer.id;
    if (loss === "replaced answer") {
      answer.body = "Replacement answer";
      d.server.deniedRuns.add(last.id);
    }
    if (loss === "late edit")
      d.server.onPrepare = () => {
        prompt.body = "Changed again";
      };
    const rows = await send(
      "Check live evidence",
      loss === "late edit" ? "failed" : "completed",
    );
    for (const text of [
      "Imported response",
      "Replacement answer",
      first.answer,
      last.answer,
    ])
      assert.ok(!JSON.stringify(rows).includes(text), text);
    assert.ok(!rows.some((r) => r.method === "thread/resume"));
    if (loss === "late edit")
      assert.ok(
        !rows.some((r) => ["input", "thread/inject_items"].includes(r.method)),
      );
  });
}

test("a denied child answer leaves just the independently proven frozen parent at first delivery", async (t) => {
  const { d, root, prompt, middle, answer, first, last, send } =
    await restartDelivery(t, "codex", { side: true });
  d.server.missing = last.answerId;
  d.server.deniedRuns.add(last.id);
  const rows = await send("Ask about the parent");
  assertTurn(
    rows,
    prompt.body,
    middle.body,
    answer.body,
    sideMarker,
    first.prompt,
    last.prompt,
    "Ask about the parent",
  );
  for (const text of [first.answer, last.answer])
    assert.ok(!JSON.stringify(rows).includes(text));
  assert.deepEqual(d.calls.at(-1).replayAnswerIds, [answer.id]);
  assert.equal(d.server.checks.at(-1).checkContextAccess.runId, first.id);
  assert.equal(
    d.store.retries.checkpoints.read(root.id).saved.historyProof.restored,
    true,
  );
  assert.deepEqual(
    (await send("Continue the child")).map((m) => m.method),
    ["thread/resume", "input"],
  );
  d.server.deniedRuns.add(first.id);
  assert.ok(
    !JSON.stringify(await send("Revoke parent proof")).includes(answer.body),
  );
});

test("a changed live prefix stops manual compaction and can still rebuild on the next turn", async (t) => {
  const { d, root, prompt, answer, send } = await restartDelivery(t, "codex", {
    echoes: true,
  });
  // Keep the original raw order and a valid warm cursor. Change only
  // the remote prompt after the first read, while validating the cursor.
  delete answer.replayPromptKey;
  d.server.restart = false;
  d.server.version = 1;
  const before = (await d.inputs()).length;
  d.server.beforeAssembly = () => {
    prompt.body = "Updated before compaction";
  };
  const pending = await d.cmd("compact", {
    threadId: root.id,
    requestId: randomUUID(),
  });
  const result = await until(async () =>
    (await d.cmd("read", { threadId: root.id })).compactions.find(
      (c) => c.id === pending.id && c.state !== "running",
    ),
  );
  assert.equal(result.state, "failed");
  assert.equal((await d.inputs()).length, before);
  assert.equal(d.store.retries.checkpoints.redacted(root.id).size, 0);
  assert.equal(prompt.body, "Updated before compaction");
  answer.replayPromptKey = prompt.replayPromptKey;
  const fresh = await send("Use the revised prefix");
  assertTurn(fresh, prompt.body, answer.body);
});

async function editedImport(t, kind, setup = () => {}) {
  const d = await device(t, kind);
  const { root, prompt, answer, middle } = remoteTurn(d);
  prompt.body = "Schedule the release on Friday";
  prompt.replayPromptEdited = true;
  answer.body = "The release is on Tuesday";
  setup({ d, prompt, answer, middle });
  const ref = await d.cmd("start", {
    ...d.agent(),
    channelId,
    remoteThreadId: root.id,
    prompt: "Read the current schedule",
  });
  return { d, root, prompt, answer, middle, ref };
}

for (const kind of ["codex", "claude", "work-system"]) {
  test(
    kind +
      ": a direct private import labels an edited prompt on each full input only",
    async (t) => {
      const { d, root, prompt, answer, ref } = await editedImport(t, kind);
      const first = await d.done(ref);
      const verify = (rows) => {
        const text = JSON.stringify(rows);
        assert.equal(count(text, "[Edited prompt]"), 1);
        assert.equal(count(text, "Earlier answers are historical."), 1);
        assert.equal(count(text, prompt.body), 1);
        assert.equal(count(text, answer.body), 1);
        assert.ok(text.indexOf("[Edited prompt]") < text.indexOf(prompt.body));
        assert.doesNotMatch(text, /replayPromptEdited|replayPromptKey/);
      };
      verify(await d.rows());
      const checkpoint = d.store.retries.checkpoints.read(root.id).saved;
      assert.equal(checkpoint.revisedHistory, true);
      assert.ok(checkpoint.cursor.receipt);
      assert.deepEqual(checkpoint.replay, [answer.id]);
      const raw = await readFile(await d.cache.threadFilePath(root.id), "utf8");
      assert.doesNotMatch(
        raw,
        /Edited prompt|replayPromptEdited|replayPromptKey/,
      );
      assert.equal(
        d.store.remoteReplies(root.id).find((p) => p.id === prompt.id).body,
        prompt.body,
      );
      d.synced(first);
      await d.restart();
      let before = (await d.rows()).length;
      await d.reply(root.id, "Recheck the decision");
      const next = (await d.rows()).slice(before);
      if (kind === "work-system") verify(next);
      else
        assert.doesNotMatch(
          JSON.stringify(next),
          /Earlier answers are historical|Edited prompt|on Tuesday|on Friday/,
        );
      before = (await d.rows()).length;
      process.env.WS_CONTEXT_MODE = "reject";
      await d.reply(root.id, "Require a full input");
      verify((await d.rows()).slice(before));
    },
  );
}

test("a withdrawn answer cannot be reintroduced by an edit fact", async (t) => {
  const { d, root, answer, ref } = await editedImport(
    t,
    "codex",
    ({ d, answer }) => {
      d.server.missing = answer.id;
    },
  );
  await d.done(ref);
  assert.doesNotMatch(
    JSON.stringify(await d.rows()),
    /on Tuesday|Earlier answers are historical/,
  );
  assert.ok(d.store.retries.checkpoints.redacted(root.id).has(answer.id));
  assert.equal(
    d.store.retries.checkpoints.read(root.id).saved.revisedHistory,
    undefined,
  );
});

test("an edit fact from a stale live prompt fails before injection", async (t) => {
  const { d, ref } = await editedImport(t, "codex", ({ d, prompt }) => {
    d.server.onPrepare = () => {
      prompt.replayPromptKey = "9".repeat(64);
    };
  });
  await d.done(ref, "failed");
  assert.ok(
    !(await d.rows()).some((r) =>
      ["input", "thread/inject_items"].includes(r.method),
    ),
  );
});

test("manual compaction keeps the private history qualification across a new full input", async (t) => {
  const { d, root, ref, answer } = await editedImport(t, "codex");
  d.synced(await d.done(ref));
  const id = root.id;
  const pending = await d.cmd("compact", {
    threadId: id,
    requestId: randomUUID(),
  });
  const result = await until(async () =>
    (await d.cmd("read", { threadId: id })).compactions.find(
      (c) => c.id === pending.id && c.state !== "running",
    ),
  );
  assert.equal(result.state, "completed", result.error);
  const before = (await d.rows()).length;
  process.env.WS_CONTEXT_MODE = "reject";
  await d.reply(id, "Read after compaction");
  const text = JSON.stringify((await d.rows()).slice(before));
  assert.equal(count(text, "Earlier answers are historical."), 1);
  assert.equal(count(text, answer.body), 1);
});

test("an older server can retain a proven history warning without attributing an edit to a specific prompt", async (t) => {
  const { d, root, prompt, answer, ref } = await editedImport(t, "work-system");
  d.synced(await d.done(ref));
  delete prompt.replayPromptEdited;
  await d.restart();
  const before = (await d.rows()).length;
  await d.reply(root.id, "Use the same history");
  const text = JSON.stringify((await d.rows()).slice(before));
  assert.equal(count(text, "Earlier answers are historical."), 1);
  assert.doesNotMatch(text, /Edited prompt/);
  assert.equal(count(text, answer.body), 1);
});

test("an edited answer flag or an unmarked question cannot create an edit warning", async (t) => {
  const { d, root, ref } = await editedImport(
    t,
    "codex",
    ({ prompt, answer }) => {
      delete prompt.replayPromptEdited;
      answer.replayPromptEdited = true;
    },
  );
  await d.done(ref);
  assert.doesNotMatch(
    JSON.stringify(await d.rows()),
    /Edited prompt|Earlier answers are historical/,
  );
  assert.equal(
    d.store.retries.checkpoints.read(root.id).saved.revisedHistory,
    undefined,
  );
});

for (const condition of [
  "intact",
  "missing source",
  "changed version",
  "denied proof",
  "child redaction",
]) {
  test(`isolated parent filter on a cold side with ${condition}`, async (t) => {
    const { d, root, prompt, answer, first, last, send } =
      await restartDelivery(t, "codex", { side: true });
    const state = d.store.retries.checkpoints;
    const parent = d.server.side.parentAiThreadId;
    state.scrub(parent, [answer.id, randomUUID()]);
    d.server.sources = condition === "missing source" ? [] : [answer.id];
    if (condition === "changed version") d.server.side.history[0].revision++;
    if (condition === "denied proof") d.server.deniedRuns.add(first.id);
    if (condition === "child redaction") state.hide(root.id, last.answerId);
    const rows = await send("Continue the sealed child");
    assert.ok(state.redacted(parent).has(answer.id));
    if (condition === "intact") {
      assertTurn(
        rows,
        prompt.body,
        answer.body,
        sideMarker,
        first.prompt,
        first.answer,
        last.prompt,
        last.answer,
        "Continue the sealed child",
      );
      assert.equal(state.redacted(root.id).size, 0);
      assert.deepEqual(
        d.server.checks.map((c) => c.checkContextAccess.runId),
        [first.id, last.id],
      );
      assert.deepEqual(d.server.checks[0].checkContextAccess.sourceThreadIds, [
        answer.id,
      ]);
      assert.deepEqual(
        (await send("Next child turn")).map((m) => m.method),
        ["thread/resume", "input"],
      );
    } else {
      const text = JSON.stringify(rows);
      for (const value of [answer.body, first.answer, last.answer])
        assert.ok(!text.includes(value), value);
    }
  });
}

for (const condition of [
  "empty",
  "sent",
  "output",
  "uncertain",
  "revoked",
  "tool",
]) {
  test(`undelivered revised prompt followed by a separate request with ${condition} evidence`, async (t) => {
    const { d, root, prompt, answer, first, last, send } =
      await restartDelivery(t, "codex", { echoes: true });
    const state = d.store.retries.checkpoints;
    const saved = state.read(root.id);
    prompt.body = "First revision before delivery";
    d.server.onPrepare = () => {
      prompt.body = "Second revision at preflight";
    };
    const stopped = await send("Check the first revision", "failed");
    assert.ok(
      !stopped.some((m) => ["thread/inject_items", "input"].includes(m.method)),
    );
    assert.deepEqual(state.read(root.id), saved);
    assert.equal(d.store.retries.checkpoints.redacted(root.id).size, 0);
    const failed = d.store.runs(root.id).at(-1);
    assert.equal(failed.state, "failed");
    assert.equal(failed.answer, "");
    delete d.server.onPrepare;
    if (condition === "sent")
      d.store.delivery.contextAccess(failed.id, accessId);
    if (condition === "output")
      d.store.saveRun({ ...failed, answer: "A partial output" });
    if (condition === "uncertain") state.invalidate(root.id);
    if (condition === "revoked") d.server.deniedRuns.add(last.id);
    if (condition === "tool")
      d.store.db
        .prepare("INSERT INTO context_tool_runs VALUES(?)")
        .run(failed.id);
    await d.restart();
    const before = d.server.prepared.length;
    const rows = await send("Check current wording");
    const text = JSON.stringify(rows);
    assert.ok(
      !text.includes("First revision before delivery") &&
        !text.includes("A partial output"),
    );
    if (condition === "empty") {
      assertTurn(
        rows,
        prompt.body,
        answer.body,
        first.answer,
        last.answer,
        "Check current wording",
      );
      assert.deepEqual(
        d.server.checks.at(-1).checkContextAccess.sourceThreadIds,
        [answer.id, first.answerId],
      );
      assert.equal(d.server.checks.at(-1).checkContextAccess.runId, last.id);
      assert.ok(d.server.prepared.length > before);
      assert.equal(d.store.retries.checkpoints.redacted(root.id).size, 0);
      assert.deepEqual(
        (await send("Continue normally")).map((m) => m.method),
        ["thread/resume", "input"],
      );
    } else {
      for (const value of [answer.body, first.answer, last.answer])
        assert.ok(!text.includes(value), value);
    }
  });
}

for (const outcome of [
  "refused",
  "empty",
  "partial",
  "no edit",
  "revoked",
  "incomplete",
  "tools",
  "uncommitted",
]) {
  test(`interrupted replay after dispatch with ${outcome}`, async (t) => {
    const { d, root, prompt, answer, first, last, send } =
      await restartDelivery(t, "codex", { echoes: true });
    const saved = d.store.retries.checkpoints.read(root.id).saved;
    if (outcome !== "no edit") prompt.body = "Current private schedule";
    process.env.WS_CONTEXT_MODE = outcome === "refused" ? "refuse" : "fail";
    process.env.WS_CONTEXT_ANSWER =
      outcome === "empty" ? "" : "Never carry partial output";
    const failedInput = await send(
      "Never repeat this attempted instruction",
      "failed",
    );
    const failed = d.store.runs(root.id).at(-1);
    assert.ok(failedInput.some((r) => r.method === "input"));
    assert.equal(d.store.thread(root.id).sessionId, null);
    const lost = d.store.retries.checkpoints.read(root.id);
    assert.equal(lost.uncertain, true);
    assert.deepEqual(lost.saved, saved);
    assert.equal(
      d.store.db
        .prepare("SELECT 1 FROM context_log WHERE run_id=?")
        .get(failed.id),
      undefined,
    );
    if (outcome === "revoked") d.server.deniedRuns.add(last.id);
    if (outcome === "incomplete") d.server.sources = [answer.id];
    if (outcome === "tools")
      d.store.db
        .prepare("INSERT OR IGNORE INTO context_tool_runs VALUES(?)")
        .run(failed.id);
    if (outcome === "uncommitted")
      d.store.db.prepare("DELETE FROM context_log WHERE run_id=?").run(last.id);
    process.env.WS_CONTEXT_MODE = "";
    process.env.WS_CONTEXT_ANSWER = "Successful new reply";
    await d.restart();
    const next = await send("A different new instruction");
    assert.equal(next[0].method, "thread/start");
    assert.notEqual(next[0].session, failedInput[0].session);
    assert.ok(!next.some((r) => r.method === "thread/resume"));
    assert.doesNotMatch(JSON.stringify(next), /Never repeat|Never carry/);
    if (["refused", "empty", "partial", "no edit"].includes(outcome)) {
      assertTurn(
        next,
        prompt.body,
        answer.body,
        first.answer,
        last.answer,
        "A different new instruction",
      );
      assert.equal(d.server.checks.at(-1).checkContextAccess.runId, last.id);
      assert.deepEqual(
        d.server.checks.at(-1).checkContextAccess.sourceThreadIds,
        [answer.id, first.answerId],
      );
      assert.deepEqual(
        d.store.retries.checkpoints.read(root.id).saved.excludedAttempts,
        [failed.id],
      );
      assert.equal(
        count(JSON.stringify(next), "Earlier answers are historical."),
        outcome === "no edit" ? 0 : 1,
      );
      process.env.WS_CONTEXT_MODE = "reject";
      const restored = await send("Recover again");
      assert.doesNotMatch(JSON.stringify(restored), /Never repeat|Never carry/);
      assertTurn(
        restored,
        answer.body,
        first.answer,
        last.answer,
        "Successful new reply",
      );
    } else {
      for (const value of [answer.body, first.answer, last.answer])
        assert.ok(!JSON.stringify(next).includes(value), value);
    }
  });
}

test("history injection followed by cancellation detaches the native session without advancing delivery", async (t) => {
  const { d, root, prompt, answer, last, send } = await restartDelivery(
    t,
    "codex",
    { echoes: true },
  );
  const previous = d.store.retries.checkpoints.read(root.id);
  prompt.body = "Revised wording for cancellation";
  const ready = Promise.withResolvers(),
    release = Promise.withResolvers();
  let checks = 0;
  d.server.onPrepare = async () => {
    if (++checks === 2) {
      ready.resolve();
      await release.promise;
    }
  };
  const n = (await d.rows()).length;
  const ref = await d.cmd("reply", {
    threadId: root.id,
    prompt: "Cancelled intent",
  });
  await ready.promise;
  const written = (await d.rows()).slice(n);
  try {
    assert.deepEqual(
      written.map((m) => m.method),
      ["thread/start", "thread/inject_items"],
    );
    await d.cmd("stop", ref);
    await d.done(ref, "interrupted");
  } finally {
    release.resolve();
  }
  delete d.server.onPrepare;
  assert.equal(d.store.thread(root.id).sessionId, null);
  assert.deepEqual(d.store.retries.checkpoints.read(root.id), previous);
  await d.restart();
  assert.equal(d.store.thread(root.id).sessionId, null);
  assert.deepEqual(d.store.retries.checkpoints.read(root.id), previous);
  const rows = await send("Independent after cancellation");
  assert.equal(rows[0].method, "thread/start");
  assert.notEqual(rows[0].session, written[0].session);
  assertTurn(
    rows,
    prompt.body,
    answer.body,
    last.answer,
    "Independent after cancellation",
  );
  assert.doesNotMatch(JSON.stringify(rows), /Cancelled intent/);
});

for (const cause of [
  "partial",
  "refused",
  "denied",
  "tools",
  "missing log",
  "lost source",
  "missing dispatch",
  "wrong anchor",
  "missing producer",
  "partial projection",
]) {
  test(`failed regrant followed by a new request with ${cause}`, async (t) => {
    const { d, root, answer, first, last, send } = await restartDelivery(
      t,
      "codex",
      { echoes: true },
    );
    const all = d.server.posts;
    for (const r of [first, last]) {
      all.find((p) => p.id === r.promptId).replayPromptKey = createHash(
        "sha256",
      )
        .update(r.id)
        .digest("hex");
    }
    d.server.posts = all.filter((p) => !p.authorAgent);
    d.server.accessId = randomUUID();
    process.env.WS_CONTEXT_ANSWER = "Kept reduced reply";
    const reduced = await d.reply(root.id, "Separate reduced question");
    synchronize(d, reduced);
    d.server.root = root;
    d.server.posts = [...all, ...d.server.posts];
    d.server.restart = false;
    const prior = d.store.retries.checkpoints.read(root.id).saved;
    assert.equal(prior.regrant.size, 2);
    assert.notEqual(prior.historyProof.accessId, prior.cursor.accessId);
    assert.deepEqual(prior.replay, []);
    let count = 0;
    d.server.onPrepare = () => {
      if (++count === 2 && cause === "denied") d.server.denied = true;
    };
    process.env.WS_CONTEXT_MODE = cause === "refused" ? "refuse" : "fail";
    process.env.WS_CONTEXT_ANSWER = "Unfinished return output";
    // An older delivered prompt may have exactly the same text.
    const repeat = cause === "refused";
    const interrupted = await send(
      repeat ? first.prompt : "Do not replay this request",
      "failed",
    );
    const failed = d.store.runs(root.id).at(-1);
    assert.deepEqual(
      interrupted.map((r) => r.method),
      [
        "thread/start",
        "thread/inject_items",
        ...(cause === "denied" ? [] : ["input"]),
      ],
    );
    assert.ok(JSON.stringify(interrupted).includes(first.answer));
    assert.deepEqual(d.store.retries.checkpoints.read(root.id).saved, prior);
    assert.equal(d.store.thread(root.id).sessionId, null);
    if (cause === "tools")
      d.store.db
        .prepare("INSERT INTO context_tool_runs VALUES(?)")
        .run(failed.id);
    if (cause === "missing log")
      d.store.db
        .prepare("DELETE FROM context_log WHERE run_id=?")
        .run(reduced.id);
    if (cause === "lost source") d.server.deniedRuns.add(reduced.id);
    if (cause === "missing dispatch")
      d.store.db
        .prepare("DELETE FROM run_context_access WHERE run_id=?")
        .run(failed.id);
    if (cause === "wrong anchor")
      d.store.db
        .prepare("UPDATE context_receipts SET anchor_id=? WHERE run_id=?")
        .run(randomUUID(), reduced.id);
    if (cause === "missing producer") d.server.deniedRuns.add(first.id);
    if (cause === "partial projection") d.server.sources = [answer.id];
    d.server.denied = false;
    delete d.server.onPrepare;
    process.env.WS_CONTEXT_MODE = "";
    process.env.WS_CONTEXT_ANSWER = "A separate answer";
    await d.restart();
    const next = await send("Independent request");
    const text = JSON.stringify(next);
    assert.doesNotMatch(
      text,
      /Do not replay this request|Unfinished return output/,
    );
    assert.equal(next[0].method, "thread/start");
    assert.notEqual(next[0].session, interrupted[0].session);
    assert.ok(
      !text.includes(failed.promptId) && !text.includes(failed.answerId),
    );
    if (repeat) {
      assert.equal(text.split(first.prompt).length - 1, 1);
      assert.ok(text.includes(first.promptId));
    }
    assert.deepEqual(
      d.store.retries.checkpoints.read(root.id).saved.excludedAttempts,
      [failed.id],
    );
    if (cause === "partial" || cause === "refused") {
      assertTurn(
        next,
        answer.body,
        first.answer,
        reduced.answer,
        "Independent request",
      );
      assert.ok(!text.includes(last.answer));
      const completed = d.store.runs(root.id).at(-1);
      d.synced(completed);
      assert.deepEqual(
        (await send("Follow up")).map((m) => m.method),
        ["thread/resume", "input"],
      );
    } else assert.ok(!text.includes(first.answer));
  });
}
