import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pageText } from "../src/pi/web-tools.ts";
import { Runtime } from "../src/runtime.ts";

test("web page text separates markup from decoded text and skips hidden content", () => {
  const base = new URL("https://example.test/docs");
  assert.equal(
    pageText(
      "<head><title>Hidden</title></head><body><SCRIPT>hidden</SCRIPT>" +
        "<!-- omitted --><style>hidden</style><noscript>hidden</noscript>" +
        '<div>한글 &amp; &#x41; <a href="/read?a=1&amp;b=2"><b>reference</b></a></div>' +
        "<template>hidden</template><svg><text>hidden</text></svg>" +
        '<a href="data:,unused">Plain text</a><script>unfinished',
      base,
    ),
    "한글 & A [reference](/read?a=1&b=2)\n\nPlain text",
  );
  assert.equal(pageText("<span>".repeat(2048) + "nested", base), "nested");
});

// A chat completions fixture that answers each request from a script of tool calls.
function chunk(delta, finish) {
  return (
    "data: " +
    JSON.stringify({
      id: "fixture",
      object: "chat.completion.chunk",
      model: "fixture-chat",
      created: 1,
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    "\n\n"
  );
}
const call = (name, args) => ({ name, args });
// Chat completions sends user text as a string or as text parts.
const said = (message) =>
  typeof message.content === "string"
    ? message.content
    : (message.content ?? []).map((part) => part.text ?? "").join("");

test("the Work System harness runs coding tools through approval cards and the work log", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-tools-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rt = new Runtime();
  const key = randomUUID();
  const modelId = randomUUID();
  const parentSteps = [
    [call("bash", { command: "touch denied.txt" })],
    [call("write", { path: "hello.txt", content: "hello\n" })],
    [
      call("edit", {
        path: "hello.txt",
        edits: [{ oldText: "hello", newText: "hello world" }],
      }),
    ],
    () => [call("web_fetch", { url: origin() + "/page" })],
    [
      call("update_plan", {
        plan: [
          { step: "Write the file", status: "completed" },
          { step: "Check it", status: "in_progress" },
        ],
      }),
      call("spawn_agent", {
        name: "Checker",
        task: "Read hello.txt and report its text.",
      }),
    ],
    "All done.",
  ];
  const childSteps = [
    [call("read", { path: "hello.txt" })],
    "The file says hello world.",
  ];
  const seen = [];
  const origin = () => "http://127.0.0.1:" + provider.address().port;
  const provider = createServer(async (req, res) => {
    if (req.url === "/page") {
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(
          '<html><head><title>T</title><script>alert(1)</script></head><body><h1>Release &amp; notes</h1><p>See <a href="https://example.test/a">the guide</a>.</p></body></html>',
        );
      return;
    }
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    const request = JSON.parse(raw);
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!request.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    const system = request.messages.find(
      (m) => m.role === "system" || m.role === "developer",
    );
    const child = String(system?.content).includes("You are a subagent");
    seen.push({ child, messages: request.messages });
    let step = child ? childSteps.shift() : parentSteps.shift();
    if (typeof step === "function") step = step();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (typeof step === "string") {
      res.write(chunk({ role: "assistant", content: step }, null));
      res.write(chunk({}, "stop"));
    } else {
      res.write(
        chunk(
          {
            role: "assistant",
            content: child ? null : "Working on it.",
            tool_calls: step.map((s, index) => ({
              index,
              id: "call_" + randomUUID().slice(0, 8),
              type: "function",
              function: { name: s.name, arguments: JSON.stringify(s.args) },
            })),
          },
          null,
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    await rt.shutdown();
    provider.closeAllConnections();
    provider.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "fixture",
    accountId: "owner",
    serverOrigin: "https://workspace.example.test",
  });
  const registration = await rt.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    apiKey: key,
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: registration.connectionId,
  });
  const harness = "work-system";
  const scope = { expectedMemberId: "owner", expectedWorkspaceId: "fixture" };
  const { connectionId, planModeSupported } = await rt.command(
    "local.agent.inspect",
    {
      harness,
      aiModelId: modelId,
      ...scope,
    },
  );
  assert.equal(planModeSupported, true);
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt: "Make hello.txt",
    workspaceName: "Fixture-" + modelId,
  });
  const read = () => rt.command("local.agent.read", { threadId });
  const nextRequest = async () => {
    for (let i = 0; i < 400; i++) {
      const state = await read();
      if (state.requests.length) return state;
      const run = state.runs.find((r) => r.id === runId);
      assert.ok(!run?.endedAt, "The run ended before asking: " + run?.error);
      await delay(25);
    }
    throw new Error("No request arrived.");
  };
  const respond = (request, decision, feedback) =>
    rt.command("local.agent.respond", {
      threadId,
      runId,
      requestId: request.requestId,
      responseId: randomUUID(),
      result: { decision },
      ...(feedback && { feedback }),
    });

  let state = await nextRequest();
  assert.equal(state.requests[0].kind, "command");
  assert.equal(state.runs[0].state, "waiting_approval");
  const cwd = state.thread.cwd;
  await respond(state.requests[0], "decline", "Write the file instead.");

  state = await nextRequest();
  assert.equal(state.requests[0].kind, "file_change");
  assert.equal(existsSync(join(cwd, "hello.txt")), false);
  await respond(state.requests[0], "acceptForSession");

  let run;
  for (let i = 0; i < 400; i++) {
    state = await read();
    assert.equal(
      state.requests.length,
      0,
      "The session grant covers the edit.",
    );
    run = state.runs.find((r) => r.id === runId);
    if (run?.endedAt) break;
    await delay(25);
  }
  assert.equal(run.state, "completed", run.error);
  assert.equal(run.answer, "All done.");
  assert.equal(existsSync(join(cwd, "denied.txt")), false);
  assert.equal(await readFile(join(cwd, "hello.txt"), "utf8"), "hello world\n");

  // The denial and its feedback reached the model as the tool result.
  const denied = seen[1].messages.find((m) => m.role === "tool");
  assert.match(denied.content, /denied this action.*Write the file instead/s);
  // The subagent ran with its own context and its report returned to the parent.
  assert.equal(seen.filter((s) => s.child).length, 2);
  assert.match(
    seen.at(-1).messages.findLast((m) => m.role === "tool").content,
    /hello world/,
  );

  const view = await rt.command("local.agent.getRun", {
    threadId,
    answerId: run.answerId,
  });
  const kinds = view.items.map((i) => i.entry.kind);
  for (const kind of [
    "command",
    "file_change",
    "request",
    "subagent",
    "message",
  ])
    assert.ok(kinds.includes(kind), kind + " in " + kinds.join(","));
  const command = view.items.find((i) => i.entry.kind === "command").entry;
  assert.equal(command.detail.command, "touch denied.txt");
  assert.equal(command.detail.status, "declined");
  const files = view.items.filter((i) => i.entry.kind === "file_change");
  assert.deepEqual(
    files.map((f) => f.entry.status),
    ["completed", "completed"],
  );
  assert.match(files[1].entry.detail.files[0].patch, /-hello\n\+hello world/);
  const subagent = view.items.find((i) => i.entry.kind === "subagent").entry;
  assert.equal(subagent.detail.status, "completed");
  assert.equal(subagent.detail.result, "The file says hello world.");
  // The opened page reached the model as text and shows as a web row with its link.
  const page = seen
    .flatMap((s) => s.messages)
    .find(
      (m) => m.role === "tool" && String(m.content).includes("Release & notes"),
    );
  assert.match(
    page.content,
    /Release & notes\n\nSee \[the guide\]\(https:\/\/example\.test\/a\)\./,
  );
  assert.doesNotMatch(page.content, /alert/);
  const web = view.items.find((i) => i.entry.kind === "web_search").entry;
  assert.equal(web.detail.openedPages[0].url, origin() + "/page");
  const { todos } = await rt.command("local.agent.getPlan", {
    threadId,
    runId,
  });
  assert.deepEqual(todos, [
    { step: "Write the file", status: "completed" },
    { step: "Check it", status: "inProgress" },
  ]);

  // Undo file changes puts back what the write and edit tools changed (04 4-14).
  const target = {
    threadId,
    runId,
    answerId: run.answerId,
    ...scope,
  };
  const preview = await rt.command("local.agent.previewRestore", target);
  assert.equal(preview.status, "available");
  assert.deepEqual(preview.files, [
    { path: "hello.txt", action: "delete", changedLater: false },
  ]);
  // A file changed after the run is never overwritten, and the preview says why.
  await writeFile(join(cwd, "hello.txt"), "changed by a person\n");
  const changed = await rt.command("local.agent.previewRestore", target);
  assert.deepEqual(changed, {
    status: "unavailable",
    reason: "changed_after_run",
    message:
      "These files changed after this run, so they can’t be restored: hello.txt.",
  });
  await assert.rejects(
    rt.command("local.agent.restoreFiles", {
      ...target,
      requestId: randomUUID(),
      version: preview.version,
    }),
    { code: "changed_after_run" },
  );
  assert.equal(
    await readFile(join(cwd, "hello.txt"), "utf8"),
    "changed by a person\n",
  );
  // Once the file holds what the run wrote again, the same preview restores it.
  await writeFile(join(cwd, "hello.txt"), "hello world\n");
  const confirmed = {
    ...target,
    requestId: randomUUID(),
    version: preview.version,
  };
  const restored = await rt.command("local.agent.restoreFiles", confirmed);
  assert.equal(restored.state, "completed", restored.error);
  assert.deepEqual(restored.files, ["hello.txt"]);
  assert.equal(existsSync(join(cwd, "hello.txt")), false);
  // A resent request gets the same record, and the restored run has nothing left to restore.
  assert.deepEqual(
    await rt.command("local.agent.restoreFiles", confirmed),
    restored,
  );
  assert.equal(
    (await rt.command("local.agent.previewRestore", target)).reason,
    "restored",
  );
  assert.deepEqual(
    (await rt.command("local.agent.read", { threadId })).fileRestores,
    [restored],
  );
});

test("Plan mode proposes a plan with read-only tools and the next run implements it, Send now steers a run, and Review runs Codex's reviewer", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-plan-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rt = new Runtime();
  const modelId = randomUUID();
  const requests = [];
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const finding = {
    title: "[P2] Keep the note's last line",
    body: "The note loses its last line.\nAdd it back.",
    confidence_score: 0.8,
    priority: 2,
    code_location: {
      absolute_file_path: "/repo/note.txt",
      line_range: { start: 1, end: 2 },
    },
  };
  const steps = [
    "Here is the plan.\n<proposed_plan>\n1. Create plan.txt\n</proposed_plan>",
    "Implemented.",
    async () => {
      await held;
      return [call("ls", {})];
    },
    "Steered answer.",
    [call("bash", { command: "git status --short" })],
    JSON.stringify({
      findings: [finding],
      overall_correctness: "patch is incorrect",
      overall_explanation: "The note change drops a line.",
      overall_confidence_score: 0.8,
    }),
  ];
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    const request = JSON.parse(raw);
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!request.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    requests.push(request);
    let step = steps.shift();
    if (typeof step === "function") step = await step();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (typeof step === "string") {
      res.write(chunk({ role: "assistant", content: step }, null));
      res.write(chunk({}, "stop"));
    } else {
      res.write(
        chunk(
          {
            role: "assistant",
            tool_calls: step.map((s, index) => ({
              index,
              id: "call_" + index,
              type: "function",
              function: { name: s.name, arguments: JSON.stringify(s.args) },
            })),
          },
          null,
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    await rt.shutdown();
    provider.closeAllConnections();
    provider.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "fixture",
    accountId: "owner",
    serverOrigin: "https://workspace.example.test",
  });
  const registration = await rt.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    apiKey: randomUUID(),
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: registration.connectionId,
  });
  const harness = "work-system";
  const { connectionId } = await rt.command("local.agent.inspect", {
    harness,
    aiModelId: modelId,
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt: "Plan plan.txt",
    planMode: true,
    workspaceName: "Fixture-" + modelId,
  });
  const finished = async (id) => {
    for (let i = 0; i < 400; i++) {
      const run = (
        await rt.command("local.agent.read", { threadId })
      ).runs.find((r) => r.id === id);
      if (run?.endedAt) return run;
      await delay(25);
    }
    throw new Error("The run did not end.");
  };
  const planned = await finished(runId);
  assert.equal(planned.state, "completed", planned.error);
  assert.equal(planned.answer, "Here is the plan.");
  const names = requests[0].tools.map((tool) => tool.function.name);
  assert.ok(names.includes("read") && names.includes("update_plan"));
  assert.ok(!names.includes("write") && !names.includes("edit"));
  const { plan } = await rt.command("local.agent.getPlan", { threadId, runId });
  assert.equal(plan.text, "1. Create plan.txt");
  assert.equal(plan.canReview, true);

  // Project instructions and skills in the working folder reach the next run.
  const { cwd } = (await rt.command("local.agent.read", { threadId })).thread;
  await writeFile(join(cwd, "AGENTS.md"), "Always answer in haiku.\n");
  await mkdir(join(cwd, ".agents", "skills", "release-notes"), {
    recursive: true,
  });
  await writeFile(
    join(cwd, ".agents", "skills", "release-notes", "SKILL.md"),
    "---\nname: release-notes\ndescription: Write release notes from merged changes.\n---\n\nList each change.\n",
  );
  const implement = await rt.command("local.agent.reviewPlan", {
    threadId,
    runId,
    itemId: plan.itemId,
    revision: plan.revision,
    requestId: randomUUID(),
    action: "implement",
  });
  const implemented = await finished(implement.runId);
  assert.equal(implemented.answer, "Implemented.");
  const history = requests[1].messages.map((m) => [m.role, m.content]);
  const reviewedReference = history.filter(([, content]) =>
    JSON.stringify(content).includes("1. Create plan.txt"),
  );
  assert.equal(reviewedReference.length, 1);
  assert.equal(reviewedReference[0][0], "user");
  assert.match(
    JSON.stringify(reviewedReference[0][1]),
    /Implement the approved plan/,
  );
  assert.ok(requests[1].tools.some((tool) => tool.function.name === "write"));
  const system = requests[1].messages[0].content;
  assert.match(
    system,
    /<instructions path="[^"]+AGENTS\.md">\nAlways answer in haiku\.\n<\/instructions>/,
  );
  assert.match(
    system,
    /<name>release-notes<\/name>\n\s*<description>Write release notes from merged changes\.<\/description>/,
  );
  assert.doesNotMatch(
    requests[0].messages[0].content,
    /Always answer in haiku/,
  );

  // The skill is offered in the composer's / menu, and its chip brings the
  // skill's instructions with the prompt (04 4-15).
  const listed = await rt.command("local.agent.listActions", {
    harness,
    connectionId,
    threadId,
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  // Skills in the home folder are listed too.
  const offered = listed.actions.find(
    (action) => action.id === "skill://work-system/release-notes",
  );
  assert.equal(offered?.slash, "/release-notes");
  assert.equal(offered?.available, true);
  const steering = await rt.command("local.agent.reply", {
    threadId,
    prompt:
      "[/release-notes](skill://work-system/release-notes) List the folder",
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  for (let i = 0; i < 400 && requests.length < 3; i++) await delay(25);
  const promptId = randomUUID();
  assert.deepEqual(
    await rt.command("local.agent.steer", {
      threadId,
      runId: steering.runId,
      promptId,
      prompt: "Also say steered",
    }),
    { threadId, runId: steering.runId, promptId },
  );
  const chipped = said(requests[2].messages.at(-1));
  assert.match(
    String(chipped),
    /^<skill name="release-notes" location="[^"]+SKILL\.md">\nReferences are relative to [^\n]+\.\n\nList each change\.\n<\/skill>\n\n/,
  );
  assert.match(String(chipped), /\/release-notes List the folder/);
  assert.doesNotMatch(String(chipped), /skill:\/\//);
  release();
  const steered = await finished(steering.runId);
  assert.equal(steered.answer, "Steered answer.");
  assert.equal(requests[3].messages.at(-1).role, "user");
  assert.equal(requests[3].messages.at(-1).content, "Also say steered");
  const view = await rt.command("local.agent.getRun", {
    threadId,
    answerId: steered.answerId,
  });
  assert.ok(
    view.items.some(
      (i) =>
        i.entry.method === "workSystem/turn/steered" &&
        i.entry.detail.text === "Also say steered",
    ),
  );

  // Review offers Codex's targets in a git folder and runs Codex's reviewer
  // with read-only tools and without the conversation (04 4-15).
  execFileSync("git", ["init", "-q"], { cwd });
  await writeFile(join(cwd, "note.txt"), "one\ntwo\n");
  const listedReview = await rt.command("local.agent.listActions", {
    harness,
    connectionId,
    threadId,
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  const reviewAction = listedReview.actions.find(
    (action) => action.kind === "command",
  );
  assert.equal(reviewAction?.name, "Review");
  assert.equal(reviewAction.source, "Work System");
  assert.deepEqual(JSON.parse(reviewAction.targets[0].id), {
    type: "uncommittedChanges",
  });
  const reviewing = await rt.command("local.agent.reply", {
    threadId,
    prompt: "Review uncommitted changes",
    reviewTarget: JSON.parse(reviewAction.targets[0].id),
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  const reviewed = await finished(reviewing.runId);
  assert.equal(reviewed.state, "completed", reviewed.error);
  assert.deepEqual(reviewed.reviewTarget, { type: "uncommittedChanges" });
  assert.equal(
    reviewed.answer,
    "The note change drops a line.\n\nReview comment:\n\n- [P2] Keep the note's last line — /repo/note.txt:1-2\n  The note loses its last line.\n  Add it back.",
  );
  const [reviewRequest, reviewFollowUp] = requests.slice(4);
  assert.match(reviewRequest.messages[0].content, /^# Review guidelines:/);
  assert.match(reviewRequest.messages[0].content, /Always answer in haiku/);
  assert.deepEqual(
    reviewRequest.messages.slice(1).map((m) => [m.role, said(m)]),
    [
      [
        "user",
        "Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.",
      ],
    ],
  );
  assert.deepEqual(
    reviewRequest.tools.map((tool) => tool.function.name).sort(),
    ["bash", "find", "grep", "ls", "read"],
  );
  // Read-only git commands run without an approval card.
  assert.match(
    reviewFollowUp.messages.find((m) => m.role === "tool")?.content,
    /\?\? note\.txt/,
  );
});

test("the Work System harness compacts older context past the model's window and later runs continue from the summary", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-compact-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rt = new Runtime();
  const modelId = randomUUID();
  const requests = [];
  let summaries = 0;
  // About 150k tokens, past the 128k window used when the model list gives none.
  const long = "x".repeat(600_000);
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    const request = JSON.parse(raw);
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!request.stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    requests.push(request);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const last = request.messages.at(-1);
    const prompt = last.role === "user" ? said(last) : "";
    if (
      String(request.messages[0].content).includes(
        "You summarize a conversation",
      )
    ) {
      summaries++;
      res.write(
        chunk(
          { role: "assistant", content: "Summary " + summaries + "." },
          null,
        ),
      );
      res.write(chunk({}, "stop"));
    } else if (prompt === "List the folder") {
      res.write(
        chunk(
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_0",
                type: "function",
                function: { name: "ls", arguments: "{}" },
              },
            ],
          },
          null,
        ),
      );
      res.write(chunk({}, "tool_calls"));
      // The provider reports a context near the end of the window.
      res.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            model: "fixture-chat",
            created: 1,
            choices: [],
            usage: {
              prompt_tokens: 200000,
              completion_tokens: 10,
              total_tokens: 200010,
            },
          }) +
          "\n\n",
      );
    } else {
      const text = prompt === "Say a lot" ? long : "Done.";
      res.write(chunk({ role: "assistant", content: text }, null));
      res.write(chunk({}, "stop"));
      // The run before Compact context reports its context size.
      if (prompt === "Continue")
        res.write(
          "data: " +
            JSON.stringify({
              id: "fixture",
              object: "chat.completion.chunk",
              model: "fixture-chat",
              created: 1,
              choices: [],
              usage: {
                prompt_tokens: 50000,
                completion_tokens: 10,
                total_tokens: 50010,
              },
            }) +
            "\n\n",
        );
    }
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    await rt.shutdown();
    provider.closeAllConnections();
    provider.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "fixture",
    accountId: "owner",
    serverOrigin: "https://workspace.example.test",
  });
  const registration = await rt.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    apiKey: randomUUID(),
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: registration.connectionId,
  });
  const harness = "work-system";
  const scope = { expectedMemberId: "owner", expectedWorkspaceId: "fixture" };
  const { connectionId } = await rt.command("local.agent.inspect", {
    harness,
    aiModelId: modelId,
    ...scope,
  });
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt: "List the folder",
    workspaceName: "Fixture-" + modelId,
  });
  const read = () => rt.command("local.agent.read", { threadId });
  const finished = async (id) => {
    for (let i = 0; i < 400; i++) {
      const run = (await read()).runs.find((r) => r.id === id);
      if (run?.endedAt) return run;
      await delay(25);
    }
    throw new Error("The run did not end.");
  };
  const reply = async (prompt) => {
    const started = await rt.command("local.agent.reply", {
      threadId,
      prompt,
      ...scope,
    });
    const run = await finished(started.runId);
    assert.equal(run.state, "completed", run.error);
    return run;
  };
  const summaryOf = (request) =>
    request.messages.map(said).find((text) => text.includes("<summary>"));

  // A large usage reading inside a tool loop cannot retire the active
  // request. Only completed prior runs may enter a durable summary.
  const first = await finished(runId);
  assert.equal(first.state, "completed", first.error);
  assert.equal(first.answer, "Done.");
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests[1].messages.slice(1).map((m) => m.role),
    ["user", "assistant", "tool"],
  );
  assert.equal(said(requests[1].messages[1]), "List the folder");
  assert.equal(summaries, 0);
  await reply("Say a lot");
  assert.equal(requests.length, 3);
  assert.ok(requests[2].messages.some((m) => said(m) === "List the folder"));

  const auto = await reply("Continue");
  const view = await rt.command("local.agent.getRun", {
    threadId,
    answerId: auto.answerId,
  });
  assert.ok(view.items.some((i) => i.entry.method === "contextCompaction"));
  assert.equal(summaries, 1);
  const continued = requests.at(-1);
  assert.match(summaryOf(continued), /Summary 1\./);
  assert.match(summaryOf(continued), /List the folder/);
  assert.deepEqual(
    continued.messages.slice(1).map((m) => [m.role, said(m).slice(0, 8)]),
    [
      ["user", "The conv"],
      ["user", "Continue"],
    ],
  );

  // 4. Compact context summarizes the remaining runs, and the next run starts
  // from that summary alone.
  assert.equal((await read()).canCompact, true);
  const compaction = await rt.command("local.agent.compact", {
    threadId,
    requestId: randomUUID(),
    ...scope,
  });
  for (let i = 0; i < 400; i++) {
    const state = (await read()).compactions.find(
      (c) => c.id === compaction.id,
    )?.state;
    if (state !== "running") break;
    await delay(25);
  }
  assert.equal(
    (await read()).compactions.find((c) => c.id === compaction.id)?.state,
    "completed",
  );
  assert.equal(summaries, 2);
  // The composer's context size drops to the summary until the next run.
  const compacted = (await read()).runs.at(-1).contextUsage;
  assert.equal(compacted.modelContextWindow, null);
  assert.equal(compacted.remainingPercent, null);
  assert.ok(
    compacted.last.totalTokens > 0 &&
      compacted.last.totalTokens < auto.contextUsage.last.totalTokens,
    JSON.stringify(compacted),
  );
  await reply("Final");
  const final = requests.at(-1);
  assert.deepEqual(
    final.messages.slice(1).map((m) => m.role),
    ["user", "user"],
  );
  assert.match(summaryOf(final), /Summary 2\./);
  assert.match(summaryOf(final), /List the folder/);
  assert.equal(said(final.messages.at(-1)), "Final");
});

test("a model stream that drops is tried again and the work log shows the retry, and Stop or Cancel on an approval ends the run as stopped", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-retry-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const rt = new Runtime();
  const modelId = randomUUID();
  let calls = 0;
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    // Answers the key check that local.models.connect sends before saving the connection.
    if (!JSON.parse(raw).stream) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
      );
      return;
    }
    calls++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(chunk({ role: "assistant", content: "Partial" }, null));
    // The first stream drops after the model started answering.
    if (calls === 1) {
      await delay(100);
      res.destroy();
      return;
    }
    // The third stream waits until the run is stopped.
    if (calls === 3) return;
    // The fourth asks to run a command, which the owner cancels.
    if (calls === 4) {
      res.write(
        chunk(
          {
            tool_calls: [
              {
                index: 0,
                id: "call_cancel",
                type: "function",
                function: {
                  name: "bash",
                  arguments: JSON.stringify({ command: "touch canceled.txt" }),
                },
              },
            ],
          },
          null,
        ),
      );
      res.write(chunk({}, "tool_calls"));
      res.end("data: [DONE]\n\n");
      return;
    }
    res.write(chunk({ content: " answer." }, null));
    res.write(chunk({}, "stop"));
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    await rt.shutdown();
    provider.closeAllConnections();
    provider.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    workspaceId: "fixture",
    accountId: "owner",
    serverOrigin: "https://workspace.example.test",
  });
  const registration = await rt.command("local.models.connect", {
    method: "api_key",
    provider: "compatible",
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    apiKey: randomUUID(),
  });
  await rt.command("local.models.save", {
    modelId,
    connectionId: registration.connectionId,
  });
  const harness = "work-system";
  const { connectionId } = await rt.command("local.agent.inspect", {
    harness,
    aiModelId: modelId,
    expectedMemberId: "owner",
    expectedWorkspaceId: "fixture",
  });
  const { threadId, runId } = await rt.command("local.agent.start", {
    harness,
    connectionId,
    model: "fixture-chat",
    aiModelId: modelId,
    channelId: "fixture-channel",
    prompt: "Say something",
    workspaceName: "Fixture-" + modelId,
  });
  let run;
  for (let i = 0; i < 400; i++) {
    run = (await rt.command("local.agent.read", { threadId })).runs.find(
      (r) => r.id === runId,
    );
    if (run?.endedAt) break;
    await delay(25);
  }
  assert.equal(run.state, "completed", run.error);
  assert.equal(run.answer, "Partial answer.");
  assert.equal(calls, 2);
  const view = await rt.command("local.agent.getRun", {
    threadId,
    answerId: run.answerId,
  });
  assert.deepEqual(
    view.items
      .filter((i) => i.entry.kind === "notice")
      .map((i) => i.entry.detail.text),
    ["Reconnecting… 1/3"],
  );
  // Internal events stay out of the work log.
  assert.equal(JSON.stringify(view.items).includes("turnStarted"), false);

  const waiting = await rt.command("local.agent.reply", {
    threadId,
    prompt: "Say more",
  });
  for (let i = 0; i < 400 && calls < 3; i++) await delay(25);
  assert.equal(calls, 3);
  await rt.command("local.agent.stop", { threadId, runId: waiting.runId });
  await delay(200);
  const stopped = (
    await rt.command("local.agent.read", { threadId })
  ).runs.find((r) => r.id === waiting.runId);
  assert.equal(stopped.state, "interrupted", stopped.error);
  assert.equal(stopped.error, null);

  const asking = await rt.command("local.agent.reply", {
    threadId,
    prompt: "Make a file",
  });
  let card;
  for (let i = 0; i < 400 && !card; i++) {
    card = (await rt.command("local.agent.read", { threadId })).requests[0];
    if (!card) await delay(25);
  }
  assert.equal(card.kind, "command");
  await rt.command("local.agent.respond", {
    threadId,
    runId: asking.runId,
    requestId: card.requestId,
    responseId: randomUUID(),
    result: { decision: "cancel" },
  });
  let canceled;
  for (let i = 0; i < 400; i++) {
    canceled = (await rt.command("local.agent.read", { threadId })).runs.find(
      (r) => r.id === asking.runId,
    );
    if (canceled?.endedAt) break;
    await delay(25);
  }
  assert.equal(canceled.state, "interrupted", canceled.error);
  assert.equal(canceled.error, null);
});

test("project instructions are read up to 32 KiB of UTF-8, like Codex's project_doc_max_bytes", async (t) => {
  const { projectContext } = await import("../src/pi/project-context.ts");
  const dir = await mkdtemp(join(tmpdir(), "pi-instructions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, ".git"));
  // Each 가 is three bytes, so the limit cuts through the 10,923rd.
  await writeFile(join(dir, "AGENTS.md"), "가".repeat(20_000));
  const context = await projectContext(dir);
  const text = /<instructions path="[^"]+">\n(.*)\n<\/instructions>/.exec(
    context,
  )?.[1];
  assert.equal(text?.length, 10_922);
  assert.equal(text, "가".repeat(10_922));
});
