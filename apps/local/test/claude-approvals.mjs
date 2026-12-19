import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { claudeTurn } from "../src/claude.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { HarnessExecutables } from "../src/harness-executable.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { openRunMcp } from "../src/run-mcp.ts";
import { Runtime } from "../src/runtime.ts";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await wait(30);
  }
  assert.fail("Timed out waiting for fixture");
}

// Stands in for Claude Code's stream-json protocol. After the prompt it sends the
// messages from WS_CLAUDE_SCRIPT at once, logs every control_response, sends the
// tool_result of each allowed tool call, and ends the turn only after the test allows it.
// The result is the receipt for all responses: the host can finish writing stdin before
// the fixture reads it, so check the final response log only after the run completes.
// It first writes WS_CLAUDE_FILES into its working folder (.png bodies as base64) and reads $CWD in the script
// as that folder. A request's applied field becomes its tool_result's tool_use_result, and its
// parent field the tool_result's parent_tool_use_id, as for a subagent's tool call.
// A host interrupt is logged and answered like Claude Code 2.1.330: success, then the
// interrupted marker and an error_during_execution result.
// Like --replay-user-messages, the prompt is echoed with isReplay. A Send now message
// (priority "next") is logged and echoed at the next tool_result, or after the result
// when no tool runs again, which is where Claude Code would start a new turn with it.
// set_permission_mode succeeds with the requested mode unless WS_CLAUDE_MODE_ERROR is set,
// and each prompt is logged as {type:"prompt"} so a test can see what came first.
// WS_CLAUDE_MODE_HOLD holds the mode answer until an interrupt arrives, which Claude Code
// then answers 100 ms after the held answer. WS_CLAUDE_INTERRUPT_EXIT exits on an interrupt
// without answering it.
// --help prints WS_CLAUDE_HELP, or nothing like a Claude Code whose help can't be read. An option
// in WS_CLAUDE_UNKNOWN is rejected as an older Claude Code would, and with WS_CLAUDE_HELP set
// the arguments of the run are logged as {type:"argv"}.
// With WS_CLAUDE_COMMANDS set, initialize is answered with those slash commands, and a /compact
// prompt is logged as {type:"compact"} with the run's arguments and answered like Claude Code
// 2.1.330: a compact_boundary, then a successful result.
// set_model and apply_flag_settings succeed unless WS_CLAUDE_SETTING_ERROR names the subtype,
// in which case it is refused with that error. cancel_async_message answers cancelled: true,
// get_context_usage answers WS_CLAUDE_CONTEXT when it is set, and rewind_files answers
// WS_CLAUDE_REWIND (a dry run) or WS_CLAUDE_REWIND_APPLY, each a JSON control response body.
// With WS_CLAUDE_MODELS set, initialize also reports a signed-in account and those models.
const fixture = `#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = process.env.WS_CLAUDE_RESPONSES;
if (process.argv.includes("--help")) {
  writeFileSync(1, process.env.WS_CLAUDE_HELP ?? "");
  process.exit(0);
}
if (process.argv.includes("--version")) process.exit(0);
const unknown = (process.env.WS_CLAUDE_UNKNOWN ?? "")
  .split(",")
  .find((flag) => flag && process.argv.includes(flag));
if (unknown) {
  process.stderr.write("error: unknown option '" + unknown + "'\\n");
  process.exit(1);
}
if (process.env.WS_CLAUDE_HELP)
  appendFileSync(log, JSON.stringify({ type: "argv", args: process.argv.slice(2) }) + "\\n");
for (const [name, body] of Object.entries(JSON.parse(process.env.WS_CLAUDE_FILES)))
  writeFileSync(name, name.endsWith(".png") ? Buffer.from(body, "base64") : body);
const script = JSON.parse(
  process.env.WS_CLAUDE_SCRIPT.replaceAll("$CWD", JSON.stringify(process.cwd()).slice(1, -1)),
);
const requests = script.filter((m) => m.type === "control_request");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const answered = new Set();
const steers = [];
let held;
const replaySteers = () => {
  for (const m of steers.splice(0)) send({ ...m, session_id: "claude-approvals", isReplay: true });
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "user" && m.priority === "next") {
    appendFileSync(log, JSON.stringify(m) + "\\n");
    steers.push(m);
    return;
  }
  if (m.type === "user" && m.message.content === "/compact") {
    appendFileSync(log, JSON.stringify({ type: "compact", message: m, args: process.argv.slice(2) }) + "\\n");
    send({ type: "system", subtype: "compact_boundary", session_id: m.session_id });
    send({ type: "result", is_error: false, result: "", session_id: m.session_id });
    return;
  }
  if (m.type === "user") {
    appendFileSync(log, JSON.stringify({ type: "prompt", message: m.message, uuid: m.uuid }) + "\\n");
    send({ type: "system", subtype: "init", session_id: "claude-approvals" });
    send({ ...m, session_id: "claude-approvals", uuid: m.uuid ?? "prompt-replay", isReplay: true });
    for (const message of script) send(message);
  }
  if (m.type === "control_request") {
    appendFileSync(log, JSON.stringify(m) + "\\n");
    const answer = (body) => send({ type: "control_response", response: { request_id: m.request_id, ...body } });
    if (m.request.subtype === "set_model" || m.request.subtype === "apply_flag_settings")
      answer(
        process.env.WS_CLAUDE_SETTING_ERROR?.startsWith(m.request.subtype + ":")
          ? { subtype: "error", error: process.env.WS_CLAUDE_SETTING_ERROR.slice(m.request.subtype.length + 1) }
          : { subtype: "success", response: m.request.subtype === "set_model" ? { model: m.request.model } : {} },
      );
    if (m.request.subtype === "cancel_async_message")
      answer({ subtype: "success", response: { cancelled: true, message_uuid: m.request.message_uuid } });
    if (m.request.subtype === "get_context_usage" && process.env.WS_CLAUDE_CONTEXT)
      answer(JSON.parse(process.env.WS_CLAUDE_CONTEXT));
    if (m.request.subtype === "rewind_files") {
      const body = m.request.dry_run ? process.env.WS_CLAUDE_REWIND : process.env.WS_CLAUDE_REWIND_APPLY;
      if (body) answer(JSON.parse(body));
    }
    if (m.request.subtype === "initialize" && (process.env.WS_CLAUDE_COMMANDS !== undefined || process.env.WS_CLAUDE_MODELS)) {
      const commands = (process.env.WS_CLAUDE_COMMANDS ?? "").split(",").filter(Boolean).map((entry) => {
        const [name, flag] = entry.split(":");
        return flag === "disabled" ? { name, disabled: true } : { name };
      });
      const models = process.env.WS_CLAUDE_MODELS
        ? { account: { email: "owner@example.com" }, models: JSON.parse(process.env.WS_CLAUDE_MODELS) }
        : {};
      send({
        type: "control_response",
        response: process.env.WS_CLAUDE_INIT_ERROR
          ? { subtype: "error", request_id: m.request_id, error: process.env.WS_CLAUDE_INIT_ERROR }
          : { subtype: "success", request_id: m.request_id, response: { commands, ...models } },
      });
    }
    if (m.request.subtype === "set_permission_mode") {
      const answer = {
        type: "control_response",
        response: process.env.WS_CLAUDE_MODE_ERROR
          ? { subtype: "error", request_id: m.request_id, error: process.env.WS_CLAUDE_MODE_ERROR }
          : { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } },
      };
      if (process.env.WS_CLAUDE_MODE_HOLD) held = answer;
      else send(answer);
    }
    if (m.request.subtype === "interrupt") {
      if (process.env.WS_CLAUDE_INTERRUPT_EXIT) process.exit(0);
      if (held) send(held);
      setTimeout(() => {
        send({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { still_queued: [] } } });
        send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
        send({ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming" });
      }, held ? 100 : 0);
    }
  }
  if (m.type === "control_response") {
    appendFileSync(log, JSON.stringify(m) + "\\n");
    const id = m.response.request_id;
    answered.add(id);
    const request = requests.find((r) => r.request_id === id);
    const toolUseId = request?.request.tool_use_id;
    if (m.response.response.behavior === "allow" && toolUseId) {
      send({
        type: "user",
        parent_tool_use_id: request.parent ?? null,
        message: { content: [{ type: "tool_result", tool_use_id: toolUseId, content: "read " + toolUseId }] },
        ...(request.applied && { tool_use_result: request.applied }),
      });
      replaySteers();
    }
    if (answered.size < requests.length) return;
    const done = setInterval(() => {
      if (!existsSync(log + ".go")) return;
      clearInterval(done);
      send({ type: "result", is_error: false, result: "All requests answered" });
      replaySteers();
    }, 20);
  }
});
`;

const canUseTool = (requestId, toolName, toolUseId, input) => ({
  type: "control_request",
  request_id: requestId,
  request: {
    subtype: "can_use_tool",
    tool_name: toolName,
    tool_use_id: toolUseId,
    input,
  },
});

// openCards is how many cards the run waits on once started, every control_request by default.
async function startRun(
  t,
  script,
  files = {},
  start = {},
  openCards = script.filter((m) => m.type === "control_request").length,
) {
  const dir = await mkdtemp(join(tmpdir(), "Claude approvals "));
  const claude = join(dir, "claude");
  const responses = join(dir, "responses.jsonl");
  await writeFile(claude, fixture);
  await chmod(claude, 0o755);
  await writeFile(responses, "");
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CLAUDE_PATH = claude;
  process.env.WS_CLAUDE_RESPONSES = responses;
  process.env.WS_CLAUDE_SCRIPT = JSON.stringify(script);
  process.env.WS_CLAUDE_FILES = JSON.stringify(files);
  t.after(async () => {
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    delete process.env.WORK_SYSTEM_CLAUDE_PATH;
    delete process.env.WS_CLAUDE_RESPONSES;
    delete process.env.WS_CLAUDE_SCRIPT;
    delete process.env.WS_CLAUDE_FILES;
    // The session cache may still be finishing an atomic write when the run
    // stops, so the directory can briefly refill (ENOTEMPTY).
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });
  const rt = new Runtime();
  await rt.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "workspace",
    serverOrigin: "https://workspace.invalid",
  });
  t.after(() => rt.close());
  const threadId = randomUUID();
  const root = {
    id: threadId,
    channelId: "channel",
    projectId: null,
    body: "Earlier answer",
    createdAt: "2026-01-01",
  };
  rt.agents.attachCache(
    new ConversationCache(rt.projects.dir, "owner", async (name) => {
      if (name === "me.get") return { member: { id: "owner" } };
      if (name === "thread.listAgentRoots") return { threads: [root] };
      if (name === "thread.get")
        return {
          thread: {
            ...root,
            parentThreadId: null,
            authorId: "owner",
            authorAgent: "Claude",
            isPrivate: true,
            replyCount: 0,
            deletedAt: null,
          },
        };
      throw Error(name);
    }),
  );
  await rt.agents.refreshCache();
  const options = typeof start === "function" ? await start(rt) : start;
  await rt.command("local.agent.start", {
    channelId: "channel",
    harness: "claude",
    connectionId: rt.agents.connection("claude"),
    remoteThreadId: threadId,
    prompt: "Build the CRM plugin",
    ...options,
  });
  const read = () => rt.command("local.agent.read", { threadId });
  const detail = await until(async () => {
    const d = await read();
    return d.requests.length === openCards && d;
  });
  const [run] = detail.runs;
  const journal = () =>
    rt.command("local.agent.getRun", { threadId, answerId: run.answerId });
  return {
    detail,
    run,
    rt,
    threadId,
    read,
    journal,
    cards: async () =>
      (await journal()).items.filter((i) => i.entry.kind === "request"),
    respond: (requestId, responseId, decision, feedback) =>
      rt.command("local.agent.respond", {
        threadId,
        runId: run.id,
        requestId,
        responseId,
        result: { decision },
        ...(feedback && { feedback }),
      }),
    answer: (requestId, responseId, answers) =>
      rt.command("local.agent.respond", {
        threadId,
        runId: run.id,
        requestId,
        responseId,
        result: { answers },
      }),
    sent: async () =>
      (await readFile(responses, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((m) => m.type === "control_response")
        .map((m) => m.response),
    hostRequests: async () =>
      (await readFile(responses, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((m) => m.type === "control_request")
        .map((m) => m.request),
    stop: () => rt.command("local.agent.stop", { threadId, runId: run.id }),
    steer: (promptId, prompt) =>
      rt.command("local.agent.steer", {
        threadId,
        runId: run.id,
        promptId,
        prompt,
      }),
    notDelivered: async () =>
      (await rt.command("local.agent.queueList", { threadId })).notDelivered,
    steersSent: async () =>
      (await readFile(responses, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((m) => m.type === "user"),
    finish: () => writeFile(`${responses}.go`, ""),
    settings: () => rt.command("local.agent.promptSettings", { threadId }),
    hostLog: async () =>
      (await readFile(responses, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test("Claude permission requests become journaled cards answered with their own control_response", async (t) => {
  const { detail, run, read, journal, cards, respond, sent, finish } =
    await startRun(t, [
      canUseTool("read-skill", "Read", "toolu_read", {
        file_path: "/outside/SKILL.md",
      }),
      canUseTool("list-files", "Bash", "toolu_bash", {
        command: "git ls-files",
        description: "List repository files",
      }),
    ]);
  assert.equal(run.state, "waiting_approval");
  assert.deepEqual(
    detail.requests.map((r) => [r.requestId, r.method, r.kind, r.choices]),
    [
      ["read-skill", "claude/canUseTool", "tool", ["allow", "deny"]],
      ["list-files", "claude/canUseTool", "command", ["allow", "deny"]],
    ],
  );
  assert.equal(detail.requests[0].params.tool, "Read");
  assert.deepEqual(detail.requests[1].params, {
    command: "git ls-files",
    cwd: detail.thread.cwd,
    reason: "List repository files",
  });
  assert.equal(detail.approvals.length, 2);

  const pending = await cards();
  assert.deepEqual(
    pending.map((i) => [
      i.entry.nativeRequestId,
      i.entry.itemId,
      i.entry.request.kind,
      i.resolution.status,
    ]),
    [
      ["read-skill", "toolu_read", "tool", "pending"],
      ["list-files", "toolu_bash", "command", "pending"],
    ],
  );
  assert.equal((await journal()).run.pendingApprovals, 2);

  const allowId = randomUUID();
  assert.deepEqual(await respond("list-files", allowId, "allow"), { ok: true });
  // A retried delivery of the same answer is accepted without a second control_response.
  assert.deepEqual(await respond("list-files", allowId, "allow"), { ok: true });
  await assert.rejects(respond("list-files", randomUUID(), "deny"), {
    code: "request_expired",
  });
  const afterAllow = await read();
  assert.equal(afterAllow.runs[0].state, "waiting_approval");
  assert.deepEqual(
    afterAllow.requests.map((r) => r.requestId),
    ["read-skill"],
  );

  assert.deepEqual(
    await respond("read-skill", randomUUID(), "deny", "Use the project copy"),
    { ok: true, feedback: "sent" },
  );
  const answered = await until(async () => {
    const d = await read();
    return d.runs[0].state === "running" && d;
  });
  assert.deepEqual(answered.requests, []);
  assert.deepEqual(answered.approvals, []);
  assert.deepEqual(
    (await cards())
      .map((i) => [
        i.entry.nativeRequestId,
        i.resolution.outcome,
        i.resolution.choiceId,
      ])
      .sort(),
    [
      ["list-files", "allowed", "allow"],
      ["read-skill", "denied", "deny"],
    ],
  );

  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
  assert.deepEqual(await sent(), [
    {
      subtype: "success",
      request_id: "list-files",
      response: {
        behavior: "allow",
        updatedInput: {
          command: "git ls-files",
          description: "List repository files",
        },
      },
    },
    {
      subtype: "success",
      request_id: "read-skill",
      response: { behavior: "deny", message: "Use the project copy" },
    },
  ]);
  await assert.rejects(respond("read-skill", randomUUID(), "allow"), {
    code: "request_expired",
  });
  assert.equal((await sent()).length, 2);
});

test("Parallel Read calls in one Claude message each get a card and their own control_response", async (t) => {
  const files = ["ui/app.js", "ui/bridge.js", "ui/index.html"];
  const reads = files.map((file, i) => ({
    requestId: `read-${i}`,
    toolUseId: `toolu_read_${i}`,
    input: {
      file_path: `skill://claude/work-system-plugin/examples/crm/${file}`,
    },
  }));
  const { detail, run, read, cards, respond, sent, finish } = await startRun(
    t,
    [
      // Claude Code sends one assistant message with every parallel tool_use, then asks for each.
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id: "msg_parallel",
          content: reads.map((r) => ({
            type: "tool_use",
            id: r.toolUseId,
            name: "Read",
            input: r.input,
          })),
        },
      },
      ...reads.map((r) =>
        canUseTool(r.requestId, "Read", r.toolUseId, r.input),
      ),
    ],
  );
  assert.equal(run.state, "waiting_approval");
  assert.deepEqual(
    detail.requests.map((r) => [
      r.requestId,
      JSON.parse(r.params.argumentsSummary),
    ]),
    reads.map((r) => [r.requestId, r.input]),
  );
  assert.equal(detail.approvals.length, 3);
  // Answered cards move after the tool's result in the journal, so compare by request.
  const states = async () =>
    (await cards())
      .map((i) => [
        i.entry.nativeRequestId,
        i.entry.itemId,
        i.resolution.status,
      ])
      .sort();
  assert.deepEqual(
    await states(),
    reads.map((r) => [r.requestId, r.toolUseId, "pending"]),
  );

  // Answering one card leaves the other two pending, whatever the order.
  const order = [0, 2, 1];
  for (const [step, index] of order.entries()) {
    assert.deepEqual(
      await respond(reads[index].requestId, randomUUID(), "allow"),
      {
        ok: true,
      },
    );
    const answered = new Set(order.slice(0, step + 1));
    assert.deepEqual(
      await states(),
      reads.map((r, i) => [
        r.requestId,
        r.toolUseId,
        answered.has(i) ? "resolved" : "pending",
      ]),
    );
    const now = await read();
    assert.deepEqual(
      now.requests.map((r) => r.requestId),
      reads.filter((_, i) => !answered.has(i)).map((r) => r.requestId),
    );
    if (step < order.length - 1)
      assert.equal(now.runs[0].state, "waiting_approval");
  }
  await until(async () => (await read()).runs[0].state === "running");

  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
  assert.deepEqual(
    await sent(),
    order.map((i) => ({
      subtype: "success",
      request_id: reads[i].requestId,
      response: { behavior: "allow", updatedInput: reads[i].input },
    })),
  );
});

test("Stop asks Claude Code to interrupt the turn and records the run as interrupted", async (t) => {
  const { read, hostRequests, stop } = await startRun(t, [
    {
      type: "assistant",
      uuid: "partial",
      parent_tool_use_id: null,
      message: {
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: "Counting" }],
      },
    },
  ]);
  await until(async () => (await read()).runs[0].answer === "Counting");
  await stop();
  assert.deepEqual(await hostRequests(), [{ subtype: "interrupt" }]);
  const [run] = (await read()).runs;
  assert.equal(run.state, "interrupted");
  assert.equal(run.error, null);
});

test("Claude file edits show the planned diff on their card and the applied diff in the work log", async (t) => {
  const edit = {
    file_path: "$CWD/notes.md",
    old_string: "hello",
    new_string: "world",
  };
  const write = { file_path: "$CWD/added.md", content: "new\n" };
  const outside = { file_path: "/outside/notes.md", content: "x\n" };
  const { detail, run, read, journal, respond, finish } = await startRun(
    t,
    [
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id: "msg_files",
          content: [
            { type: "tool_use", id: "toolu_edit", name: "Edit", input: edit },
            {
              type: "tool_use",
              id: "toolu_write",
              name: "Write",
              input: write,
            },
            {
              type: "tool_use",
              id: "toolu_outside",
              name: "Write",
              input: outside,
            },
          ],
        },
      },
      {
        ...canUseTool("edit", "Edit", "toolu_edit", edit),
        // Claude Code 2.1.330 reports an Edit like this after it runs.
        applied: {
          filePath: "$CWD/notes.md",
          oldString: "hello",
          newString: "world",
          originalFile: "hello\nkeep\n",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-hello", "+world"],
            },
          ],
        },
      },
      canUseTool("write", "Write", "toolu_write", write),
      canUseTool("outside", "Write", "toolu_outside", outside),
    ],
    { "notes.md": "hello\nkeep\n" },
  );
  assert.deepEqual(detail.requests.map((r) => [r.requestId, r.kind]).sort(), [
    ["edit", "file_change"],
    ["outside", "tool"],
    ["write", "file_change"],
  ]);
  const files = async () =>
    Object.fromEntries(
      (await journal()).items
        .filter((i) => i.entry.kind === "file_change")
        .map((i) => [
          i.entry.itemId,
          [
            i.entry.nativeTurnId,
            i.entry.status,
            i.entry.detail.files.map((f) => [f.path, f.kind, f.patch]),
          ],
        ]),
    );
  // The card and its file item share the turn and item ID the run view joins them by.
  const cardTurns = (await journal()).items
    .filter((i) => i.entry.kind === "request")
    .map((i) => [i.entry.itemId, i.entry.nativeTurnId])
    .sort();
  assert.deepEqual(cardTurns, [
    ["toolu_edit", run.id],
    ["toolu_outside", run.id],
    ["toolu_write", run.id],
  ]);
  assert.deepEqual(await files(), {
    toolu_edit: [
      run.id,
      undefined,
      [["notes.md", "update", "@@ -1,2 +1,2 @@\n-hello\n+world\n keep\n"]],
    ],
    toolu_write: [
      run.id,
      undefined,
      [["added.md", "add", "@@ -0,0 +1 @@\n+new\n"]],
    ],
  });

  await respond("edit", randomUUID(), "allow");
  await respond("write", randomUUID(), "deny");
  await respond("outside", randomUUID(), "allow");
  const applied = await until(async () => {
    const now = await files();
    return now.toolu_edit[2][0][2].startsWith("@@ -1,1 ") && now;
  });
  // A denied write keeps the planned diff its card showed, marked as declined.
  assert.deepEqual(applied, {
    toolu_edit: [
      run.id,
      "completed",
      [["notes.md", "update", "@@ -1,1 +1,1 @@\n-hello\n+world\n"]],
    ],
    toolu_write: [
      run.id,
      "declined",
      [["added.md", "add", "@@ -0,0 +1 @@\n+new\n"]],
    ],
  });
  const calls = (await journal()).items
    .filter((i) => i.entry.kind === "tool_call")
    .map((i) => i.entry.itemId);
  assert.deepEqual(calls, ["toolu_outside"]);

  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
});

test("stopping a run with an unanswered file card leaves its change unapplied", async (t) => {
  const write = { file_path: "$CWD/added.md", content: "new\n" };
  const { journal, stop } = await startRun(t, [
    canUseTool("write", "Write", "toolu_write", write),
  ]);
  await stop();
  const items = (await journal()).items;
  const file = items.find((i) => i.entry.kind === "file_change");
  assert.equal(file.entry.status, "declined");
  assert.deepEqual(
    file.entry.detail.files.map((f) => [f.path, f.kind]),
    [["added.md", "add"]],
  );
  const card = items.find((i) => i.entry.kind === "request");
  assert.equal(card.resolution.status, "expired");
});

test("Claude Code's task and TodoWrite tools become the run's todo list instead of tool rows (04 3-18)", async (t) => {
  const assistant = (uuid, content) => ({
    type: "assistant",
    uuid,
    parent_tool_use_id: null,
    message: { model: "claude-sonnet-5-5", content },
  });
  const call = (id, name, input) => ({ type: "tool_use", id, name, input });
  const result = (id, content) => ({
    type: "tool_result",
    tool_use_id: id,
    content,
  });
  const user = (content, toolUseResult) => ({
    type: "user",
    parent_tool_use_id: null,
    message: { content },
    ...(toolUseResult && { tool_use_result: toolUseResult }),
  });
  const { run, threadId, read, journal, rt, stop } = await startRun(t, [
    // Two results in one message leave the ID to the result text.
    assistant("create", [
      call("toolu_c1", "TaskCreate", { subject: "Say hi", description: "" }),
      call("toolu_c2", "TaskCreate", { subject: "Say bye", description: "" }),
    ]),
    user([
      result("toolu_c1", "Task #1 created successfully: Say hi"),
      result("toolu_c2", "Task #2 created successfully: Say bye"),
    ]),
    assistant("start", [
      call("toolu_u1", "TaskUpdate", { taskId: "1", status: "in_progress" }),
    ]),
    user([result("toolu_u1", "Updated task #1 status")], {
      success: true,
      taskId: "1",
    }),
    assistant("list", [call("toolu_l", "TaskList", {})]),
    user([result("toolu_l", "#1 [in_progress] Say hi")]),
    // A task from before this run is known only by its ID.
    assistant("earlier", [
      call("toolu_u7", "TaskUpdate", { taskId: "7", status: "completed" }),
    ]),
    user([result("toolu_u7", "Updated task #7 status")]),
    assistant("write", [
      call("toolu_w", "TodoWrite", {
        todos: [
          { content: "Write the summary", status: "completed" },
          { content: "Send it", status: "in_progress" },
        ],
      }),
    ]),
    user([result("toolu_w", "Todos have been modified successfully.")]),
    assistant("answer", [{ type: "text", text: "Done." }]),
  ]);
  await until(async () => (await read()).runs[0].answer === "Done.");
  const entries = (await journal()).items.map((i) => i.entry);
  assert.deepEqual(
    entries.filter((e) => e.kind === "tool_call"),
    [],
  );
  const plans = entries
    .filter((e) => e.method === "turn/plan/updated")
    .map((e) => e.detail.plan);
  assert.deepEqual(plans.at(-2), [
    { step: "Say hi", status: "inProgress" },
    { step: "Say bye", status: "pending" },
    { step: "Task #7", status: "completed" },
  ]);
  const { todos } = await rt.command("local.agent.getPlan", {
    threadId,
    runId: run.id,
  });
  assert.deepEqual(todos, [
    { step: "Write the summary", status: "completed" },
    { step: "Send it", status: "inProgress" },
  ]);
  await stop();
});

test("Claude Code's Agent calls become subagent rows holding the child's own work, and child text never becomes the answer (04 3-6, 3-18)", async (t) => {
  const assistant = (uuid, content, parent = null) => ({
    type: "assistant",
    uuid,
    parent_tool_use_id: parent,
    message: { model: "claude-sonnet-5-5", content },
  });
  const user = (content, parent = null, extra = {}) => ({
    type: "user",
    parent_tool_use_id: parent,
    message: { content },
    ...extra,
  });
  const call = (id, name, input) => ({ type: "tool_use", id, name, input });
  const prompt = "Read note.txt and return its exact content.";
  const { read, journal, stop } = await startRun(t, [
    assistant("delegate", [
      call("toolu_a", "Agent", {
        description: "Read note.txt content",
        subagent_type: "general-purpose",
        prompt,
      }),
    ]),
    {
      type: "system",
      subtype: "task_started",
      tool_use_id: "toolu_a",
      description: "Read note.txt content",
    },
    user([{ type: "text", text: prompt }], "toolu_a"),
    {
      type: "system",
      subtype: "task_progress",
      tool_use_id: "toolu_a",
      description: "Reading note.txt",
    },
    assistant(
      "child-call",
      [
        { type: "thinking", thinking: "Open the note." },
        call("toolu_r", "Read", { file_path: "$CWD/note.txt" }),
      ],
      "toolu_a",
    ),
    user(
      [{ type: "tool_result", tool_use_id: "toolu_r", content: "1\tkiwi 42" }],
      "toolu_a",
    ),
    assistant("child-text", [{ type: "text", text: "kiwi 42" }], "toolu_a"),
    {
      type: "system",
      subtype: "task_notification",
      tool_use_id: "toolu_a",
      status: "completed",
      summary: "kiwi 42",
    },
    user(
      [
        {
          type: "tool_result",
          tool_use_id: "toolu_a",
          content: [{ type: "text", text: "[Subagent hand-back] kiwi 42" }],
        },
      ],
      null,
      { tool_use_result: { status: "completed" } },
    ),
    // A subagent that could not start fails with the tool's error.
    assistant("delegate-2", [
      call("toolu_b", "Agent", { description: "Check", prompt: "Check." }),
    ]),
    user([
      {
        type: "tool_result",
        tool_use_id: "toolu_b",
        is_error: true,
        content: "Agent type not found",
      },
    ]),
    assistant("answer", [{ type: "text", text: "The note says kiwi 42." }]),
    // The answer is read after a subagent's text arrived last.
    assistant("late-delegate", [
      call("toolu_c", "Agent", { description: "Recheck", prompt: "Recheck." }),
    ]),
    assistant("late-child", [{ type: "text", text: "kiwi 43" }], "toolu_c"),
  ]);
  await until(async () =>
    (await journal()).items.some(
      (i) => i.entry.parentItemId === "subagent:toolu_c",
    ),
  );
  assert.equal((await read()).runs[0].answer, "The note says kiwi 42.");
  const entries = (await journal()).items.map((i) => i.entry);
  const rows = entries.filter((e) => e.kind === "subagent");
  assert.deepEqual(
    rows.map((e) => [e.itemId, e.parentItemId, e.detail]),
    [
      [
        "subagent:toolu_a",
        undefined,
        {
          agentThreadId: "toolu_a",
          name: "Read note.txt content",
          status: "completed",
          prompt,
          result: "kiwi 42",
          progress: ["Reading note.txt"],
        },
      ],
      [
        "subagent:toolu_b",
        undefined,
        {
          agentThreadId: "toolu_b",
          name: "Check",
          status: "failed",
          prompt: "Check.",
          result: "Agent type not found",
        },
      ],
      [
        "subagent:toolu_c",
        undefined,
        {
          agentThreadId: "toolu_c",
          name: "Recheck",
          status: "running",
          prompt: "Recheck.",
        },
      ],
    ],
  );
  // The Agent calls themselves are not tool rows.
  assert.deepEqual(
    entries
      .filter((e) => e.kind === "tool_call")
      .map((e) => [e.itemId, e.parentItemId, e.nativeThreadId]),
    [["toolu_r", "subagent:toolu_a", "toolu_a"]],
  );
  assert.deepEqual(
    entries
      .filter((e) => e.parentItemId === "subagent:toolu_a")
      .map((e) => [e.kind, e.nativeThreadId]),
    [
      ["reasoning", "toolu_a"],
      ["tool_call", "toolu_a"],
      ["message", "toolu_a"],
    ],
  );
  await stop();
});

test("a subagent's file card and its applied change stay in one row under the subagent, and every subagent ends with the turn (04 3-6)", async (t) => {
  const assistant = (uuid, content, parent = null) => ({
    type: "assistant",
    uuid,
    parent_tool_use_id: parent,
    message: { model: "claude-sonnet-5-5", content },
  });
  const call = (id, name, input) => ({ type: "tool_use", id, name, input });
  const edit = {
    file_path: "$CWD/notes.md",
    old_string: "hello",
    new_string: "world",
  };
  const { journal, respond, finish, read } = await startRun(
    t,
    [
      assistant("delegate", [
        call("toolu_a", "Agent", { description: "Edit", prompt: "Edit." }),
        call("toolu_bg", "Agent", {
          description: "Watch",
          prompt: "Watch.",
          run_in_background: true,
        }),
        call("toolu_s", "Agent", {
          description: "",
          subagent_type: "",
          prompt: "Stop.",
        }),
      ]),
      // A stopped subagent's later result does not turn it into a completed one.
      {
        type: "system",
        subtype: "task_notification",
        tool_use_id: "toolu_s",
        status: "stopped",
        summary: "Stopped",
      },
      {
        type: "user",
        parent_tool_use_id: null,
        message: {
          content: [
            { type: "tool_result", tool_use_id: "toolu_s", content: "Done" },
          ],
        },
      },
      assistant("child-edit", [call("toolu_edit", "Edit", edit)], "toolu_a"),
      {
        ...canUseTool("edit", "Edit", "toolu_edit", edit),
        parent: "toolu_a",
        applied: {
          filePath: "$CWD/notes.md",
          oldString: "hello",
          newString: "world",
          originalFile: "hello\nkeep\n",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-hello", "+world"],
            },
          ],
        },
      },
    ],
    { "notes.md": "hello\nkeep\n" },
  );
  await respond("edit", randomUUID(), "allow");
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
  const entries = (await journal()).items.map((i) => i.entry);
  // The card's planned diff and the applied change are one finished row in the child's thread.
  assert.deepEqual(
    entries
      .filter((e) => e.kind === "file_change")
      .map((e) => [e.itemId, e.parentItemId, e.nativeThreadId, !!e.finishedAt]),
    [["toolu_edit", "subagent:toolu_a", "toolu_a", true]],
  );
  assert.deepEqual(
    entries
      .filter((e) => e.kind === "subagent")
      .map((e) => [e.itemId, e.detail.name, e.detail.status])
      .sort(),
    [
      ["subagent:toolu_a", "Edit", "interrupted"],
      // A background subagent the turn never heard back from ends with it.
      ["subagent:toolu_bg", "Watch", "interrupted"],
      ["subagent:toolu_s", undefined, "stopped"],
    ],
  );
});

test("Claude's AskUserQuestion opens a question card and sends the answers Claude reads", async (t) => {
  const questions = [
    {
      question: "Which fruits do you like?",
      header: "Fruits",
      options: [
        { label: "Apple", description: "Red" },
        { label: "Banana", description: "Yellow" },
        { label: "Cherry", description: "Small" },
      ],
      multiSelect: true,
    },
    {
      question: "Which color?",
      header: "Color",
      options: [
        { label: "Red", description: "Warm" },
        { label: "Blue", description: "Cool" },
      ],
      multiSelect: false,
    },
  ];
  const { read, cards, journal, answer, respond, sent, finish } =
    await startRun(t, [
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id: "msg_ask",
          content: [
            {
              type: "tool_use",
              id: "toolu_ask",
              name: "AskUserQuestion",
              input: { questions },
            },
          ],
        },
      },
      canUseTool("ask", "AskUserQuestion", "toolu_ask", { questions }),
    ]);
  await until(async () => (await read()).runs[0].state === "waiting_input");
  const [card] = await cards();
  assert.equal(card.entry.request.kind, "question");
  assert.deepEqual(card.entry.request.choices, []);
  assert.deepEqual(card.entry.request.params.questions[1], {
    id: "Which color?",
    header: "Color",
    question: "Which color?",
    options: [
      { label: "Red", description: "Warm" },
      { label: "Blue", description: "Cool" },
    ],
    multiSelect: false,
    isOther: true,
    isSecret: false,
  });
  assert.deepEqual((await read()).approvals, []);

  // A single-choice question takes one answer, every question needs one, and allow is not offered.
  await assert.rejects(
    answer("ask", randomUUID(), {
      "Which fruits do you like?": { answers: ["Apple"] },
      "Which color?": { answers: ["Red", "Blue"] },
    }),
    /choices it allows/,
  );
  await assert.rejects(
    answer("ask", randomUUID(), { "Which color?": { answers: ["Red"] } }),
  );
  await assert.rejects(respond("ask", randomUUID(), "allow"));
  assert.deepEqual(await sent(), []);

  const responseId = randomUUID();
  const answers = {
    "Which fruits do you like?": { answers: ["Apple", "Cherry"] },
    "Which color?": { answers: ["Teal"] },
  };
  await answer("ask", responseId, answers);
  // A retried response with the same answers is the same answer.
  await answer("ask", responseId, answers);
  // The fixture logs what it read from stdin after the answer returns.
  const delivered = await until(async () => {
    const responses = await sent();
    return responses.length > 0 && responses;
  });
  assert.deepEqual(delivered, [
    {
      subtype: "success",
      request_id: "ask",
      response: {
        behavior: "allow",
        updatedInput: {
          questions,
          answers: {
            "Which fruits do you like?": "Apple, Cherry",
            "Which color?": "Teal",
          },
        },
      },
    },
  ]);
  const [answered] = await cards();
  assert.equal(answered.resolution.outcome, "answered");
  assert.deepEqual(answered.resolution.answer, { answers });
  await until(async () => (await read()).runs[0].state === "running");
  // The answered card is the record, so the tool result adds no separate tool call.
  const calls = (await journal()).items.filter(
    (i) => i.entry.kind === "tool_call",
  );
  assert.deepEqual(calls, []);

  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
});

test("Claude reads a Send now instruction after the current tool and the work log records it once (04 3-9, 41)", async (t) => {
  const { read, journal, respond, finish, steer, steersSent, notDelivered } =
    await startRun(t, [
      canUseTool("list-files", "Bash", "toolu_bash", {
        command: "git ls-files",
      }),
    ]);
  assert.equal((await read()).canSteer, true);
  const promptId = randomUUID();
  const [one, two] = await Promise.all([
    steer(promptId, "Also list the tests"),
    steer(promptId, "Also list the tests"),
  ]);
  assert.deepEqual(one, two);
  const delivered = await until(async () => {
    const messages = await steersSent();
    return messages.length >= 1 && messages;
  });
  assert.deepEqual(delivered, [
    {
      type: "user",
      message: { role: "user", content: "Also list the tests" },
      parent_tool_use_id: null,
      session_id: "",
      priority: "next",
      uuid: promptId,
    },
  ]);
  const steered = async () =>
    (await journal()).items.filter(
      (x) => x.entry.method === "workSystem/turn/steered",
    );
  // Queued in Claude Code but not read before the Bash call finishes.
  assert.deepEqual(await steered(), []);
  assert.deepEqual(await steer(promptId, "Also list the tests"), one);
  assert.equal((await steersSent()).length, 1);

  await respond("list-files", randomUUID(), "allow");
  const [entry] = await until(async () => {
    const items = await steered();
    return items.length && items;
  });
  assert.equal(entry.entry.detail.text, "Also list the tests");
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
  assert.equal((await steered()).length, 1);
  assert.deepEqual(await notDelivered(), []);
  assert.deepEqual(await steer(promptId, "Also list the tests"), one);
});

test("a Send now instruction Claude has not read when the turn ends returns as not delivered", async (t) => {
  const {
    read,
    journal,
    respond,
    finish,
    steer,
    steersSent,
    notDelivered,
    hostRequests,
  } = await startRun(t, [
    canUseTool("list-files", "Bash", "toolu_bash", {
      command: "git ls-files",
    }),
  ]);
  await respond("list-files", randomUUID(), "allow");
  await until(async () => (await read()).runs[0].state === "running");
  const promptId = randomUUID();
  const receipt = await steer(promptId, "Too late");
  assert.equal(receipt.promptId, promptId);
  // Claude Code echoes the instruction only after the result, as the start of a turn this run never shows.
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
  assert.equal((await steersSent()).length, 1);
  assert.deepEqual(
    (await journal()).items.filter(
      (x) => x.entry.method === "workSystem/turn/steered",
    ),
    [],
  );
  assert.deepEqual(await notDelivered(), [
    {
      promptId,
      runId: (await read()).runs[0].id,
      prompt: "Too late",
      state: "not_delivered",
    },
  ]);
  // The instruction still queued in Claude Code is withdrawn so no unwatched turn starts with it (04 4-17).
  assert.deepEqual(
    (await hostRequests()).filter((r) => r.subtype === "cancel_async_message"),
    [{ subtype: "cancel_async_message", message_uuid: promptId }],
  );
  assert.equal((await read()).canSteer, false);
  await assert.rejects(steer(promptId, "Too late"), {
    code: "steer_unavailable",
  });
});

test("a Plan mode prompt runs Claude in mode=plan and reviews each plan on a versioned card (04 4-17, 5-10, 5-11)", async (t) => {
  const planFilePath = "/plans/crm.md";
  const first = "1. Add the CRM plugin";
  const second = "1. Add the CRM plugin\n2. Add tests";
  const { read, cards, respond, sent, finish, settings, hostLog } =
    await startRun(
      t,
      [
        canUseTool("plan-1", "ExitPlanMode", "toolu_plan1", {
          plan: first,
          planFilePath,
        }),
        canUseTool("plan-2", "ExitPlanMode", "toolu_plan2", {
          plan: second,
          planFilePath,
        }),
      ],
      {},
      { planMode: true },
    );
  // Claude Code confirms mode=plan before it reads the prompt.
  const log = await hostLog();
  const modeAt = log.findIndex(
    (m) =>
      m.type === "control_request" &&
      m.request.subtype === "set_permission_mode" &&
      m.request.mode === "plan",
  );
  assert.ok(modeAt >= 0);
  assert.ok(modeAt < log.findIndex((m) => m.type === "prompt"));

  const detail = await read();
  assert.equal(detail.runs[0].state, "waiting_approval");
  assert.equal(detail.runs[0].planMode, true);
  assert.deepEqual(
    detail.requests.map((r) => [r.requestId, r.kind, r.choices, r.params]),
    [
      [
        "plan-1",
        "tool",
        ["allow", "deny"],
        {
          serverName: "Claude Code",
          tool: "ExitPlanMode",
          plan: first,
          version: 1,
        },
      ],
      [
        "plan-2",
        "tool",
        ["allow", "deny"],
        {
          serverName: "Claude Code",
          tool: "ExitPlanMode",
          plan: second,
          version: 2,
        },
      ],
    ],
  );

  // Continue planning sends the feedback and keeps the thread in Plan mode.
  assert.deepEqual(
    await respond("plan-1", randomUUID(), "deny", "Add tests too"),
    { ok: true, feedback: "sent" },
  );
  assert.equal((await settings()).planMode, true);
  // Start implementation lets Claude leave plan, and the next prompt is not planned.
  assert.deepEqual(await respond("plan-2", randomUUID(), "allow"), {
    ok: true,
  });
  assert.equal((await settings()).planMode, false);
  assert.deepEqual(
    (await cards()).map((i) => [i.entry.nativeRequestId, i.resolution.outcome]),
    [
      ["plan-1", "denied"],
      ["plan-2", "allowed"],
    ],
  );
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
  assert.deepEqual(await sent(), [
    {
      subtype: "success",
      request_id: "plan-1",
      response: { behavior: "deny", message: "Add tests too" },
    },
    {
      subtype: "success",
      request_id: "plan-2",
      response: {
        behavior: "allow",
        updatedInput: { plan: second, planFilePath },
      },
    },
  ]);
});

test("a Plan mode prompt fails without being sent when Claude Code refuses mode=plan", async (t) => {
  process.env.WS_CLAUDE_MODE_ERROR = "Unknown permission mode";
  t.after(() => {
    delete process.env.WS_CLAUDE_MODE_ERROR;
  });
  const { read, hostLog } = await startRun(t, [], {}, { planMode: true });
  const failed = await until(async () => {
    const run = (await read()).runs[0];
    return run.state === "failed" && run;
  });
  assert.equal(failed.error, "Plan mode is unavailable for this Agent.");
  assert.deepEqual(
    (await hostLog()).filter((m) => m.type === "prompt"),
    [],
  );
});

test("Stop records the run as interrupted when Claude Code exits instead of answering the interrupt (04 41)", async (t) => {
  process.env.WS_CLAUDE_INTERRUPT_EXIT = "1";
  t.after(() => {
    delete process.env.WS_CLAUDE_INTERRUPT_EXIT;
  });
  const { read, stop } = await startRun(t, [
    {
      type: "assistant",
      uuid: "partial",
      parent_tool_use_id: null,
      message: {
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: "Counting" }],
      },
    },
  ]);
  await until(async () => (await read()).runs[0].answer === "Counting");
  await stop();
  const [run] = (await read()).runs;
  assert.equal(run.state, "interrupted");
  assert.equal(run.error, null);
});

for (const modeError of [undefined, "Unknown permission mode"]) {
  test(`Stop before Claude Code confirms Plan mode never sends the prompt (${modeError ? "mode refused" : "mode accepted"}, 04 41, 4-17)`, async (t) => {
    process.env.WS_CLAUDE_MODE_HOLD = "1";
    if (modeError) process.env.WS_CLAUDE_MODE_ERROR = modeError;
    t.after(() => {
      delete process.env.WS_CLAUDE_MODE_HOLD;
      delete process.env.WS_CLAUDE_MODE_ERROR;
    });
    const { read, stop, hostLog } = await startRun(
      t,
      [],
      {},
      { planMode: true },
    );
    await until(async () =>
      (await hostLog()).some(
        (m) => m.request?.subtype === "set_permission_mode",
      ),
    );
    await stop();
    await wait(300);
    const [run] = (await read()).runs;
    assert.equal(run.state, "interrupted");
    assert.equal(run.error, null);
    assert.deepEqual(
      (await hostLog()).filter((m) => m.type === "prompt"),
      [],
    );
  });
}

test("a Send now instruction before Claude Code confirms Plan mode is refused and never sent (04 3-9, 4-17)", async (t) => {
  process.env.WS_CLAUDE_MODE_HOLD = "1";
  t.after(() => {
    delete process.env.WS_CLAUDE_MODE_HOLD;
  });
  const { steer, steersSent, hostLog } = await startRun(
    t,
    [],
    {},
    { planMode: true },
  );
  await until(async () =>
    (await hostLog()).some((m) => m.request?.subtype === "set_permission_mode"),
  );
  await assert.rejects(steer(randomUUID(), "Also add tests"), {
    code: "steer_unavailable",
  });
  assert.deepEqual(await steersSent(), []);
});

test("a file card left unanswered by a crashed runtime leaves its change unapplied after restart (04 3-7)", async (t) => {
  const write = { file_path: "$CWD/added.md", content: "new\n" };
  const { run, rt, threadId } = await startRun(t, [
    canUseTool("write", "Write", "toolu_write", write),
  ]);
  // Releasing the writer lease without finishing the run stands in for a crash,
  // so the next runtime recovers the run from storage.
  rt.writerLease.close();
  rt.writerLease = undefined;
  const next = new Runtime();
  t.after(() => next.close());
  await next.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "workspace",
    serverOrigin: "https://workspace.invalid",
  });
  const items = (
    await next.command("local.agent.getRun", {
      threadId,
      answerId: run.answerId,
    })
  ).items;
  const file = items.find((i) => i.entry.kind === "file_change");
  assert.equal(file.entry.status, "declined");
  const card = items.find((i) => i.entry.kind === "request");
  assert.equal(card.resolution.status, "expired");
});

test("Claude thinking becomes reasoning rows and an image Read becomes a viewed image (04 3-6, 3-18)", async (t) => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP438DA0PCfAUIBACnyBf0IfZg1AAAAAElFTkSuQmCC";
  const model = "claude-sonnet-5-5";
  const assistant = (uuid, content) => ({
    type: "assistant",
    uuid,
    parent_tool_use_id: null,
    message: { model, content },
  });
  const { run, read, journal, stop, rt } = await startRun(
    t,
    [
      assistant("think-1", [
        {
          type: "thinking",
          thinking: "Reading the chart first",
          signature: "s",
        },
      ]),
      // Claude Code can send thinking with only a signature, which stays hidden.
      assistant("think-2", [
        { type: "thinking", thinking: "", signature: "s" },
      ]),
      assistant("read", [
        {
          type: "tool_use",
          id: "toolu_image",
          name: "Read",
          input: { file_path: "$CWD/chart.png" },
        },
      ]),
      {
        type: "user",
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_image",
              content: [
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: "image/png",
                    data: png,
                  },
                },
              ],
            },
          ],
        },
        tool_use_result: { type: "image", file: { type: "image/png" } },
      },
      assistant("answer", [{ type: "text", text: "The chart rises." }]),
    ],
    { "chart.png": png },
  );
  await until(async () => (await read()).runs[0].answer === "The chart rises.");
  const entries = (await journal()).items.map((i) => i.entry);
  assert.deepEqual(
    entries.filter((e) => e.kind === "reasoning").map((e) => e.detail.text),
    ["Reading the chart first", ""],
  );
  const image = entries.filter((e) => e.itemId === "toolu_image");
  assert.deepEqual(
    image.map((e) => [e.kind, e.detail]),
    [["image", { kind: "view" }]],
  );
  const seen = await rt.command("local.agent.attachment.forLogImage", {
    runId: run.id,
    nativeThreadId: "claude-approvals",
    itemId: "toolu_image",
    expectedMemberId: "owner",
    expectedWorkspaceId: "workspace",
  });
  assert.equal(seen.name, "Viewed image.png");
  const bytes = await rt.command("local.agent.attachment.read", {
    id: seen.id,
    offset: 0,
    expectedMemberId: "owner",
    expectedWorkspaceId: "workspace",
  });
  assert.equal(bytes.data, png);
  await stop();
});

test("a Send now instruction sent before an older Claude Code rejects --fork-session reaches the fallback turn (04 3-9, 41)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws claude fallback steer "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = join(dir, "claude");
  const trace = join(dir, "trace.jsonl");
  // Stands in for a Claude Code without --resume-session-at: it rejects the option after
  // the host already wrote to stdin. The fallback turn logs every message it reads,
  // replays a Send now instruction like --replay-user-messages, then ends the turn.
  await writeFile(
    fake,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv.includes("--resume-session-at")) {
  setTimeout(() => {
    process.stderr.write("error: unknown option '--resume-session-at'\\n");
    process.exit(1);
  }, 200);
} else {
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
  const end = () => send({ type: "result", is_error: false, result: "done" });
  const idle = setTimeout(end, 1000);
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    appendFileSync(${JSON.stringify(trace)}, line + "\\n");
    if (m.type !== "user") return;
    if (!m.priority) return send({ type: "system", subtype: "init", session_id: "fallback" });
    send({ type: "user", uuid: m.uuid, message: m.message });
    clearTimeout(idle);
    end();
  });
}
`,
  );
  await chmod(fake, 0o755);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const executables = new HarnessExecutables(dir, db);
  executables.choose("claude", fake);
  const binary = await executables.resolve("claude");
  const turn = await new Promise((resolve, reject) => {
    const started = claudeTurn(
      binary,
      dir,
      null,
      null,
      "side question",
      undefined,
      undefined,
      "Fixture instructions",
      {
        session: () => {},
        text: () => {},
        approval: () => {},
        item: () => {},
        subagent: () => {},
        todos: () => {},
        confirmed: () => {},
        finish: (error) =>
          error ? reject(new Error(error)) : resolve(started),
      },
      {
        prefix: "Parent context",
        fallbackPrefix: "Parent transcript",
        parentSessionId: "parent",
        completedTurnId: "turn",
      },
    );
    assert.equal(started.steer("steer-1", "Also check the tests"), true);
  });
  turn.stop();
  const read = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((m) => m.type === "user");
  assert.deepEqual(
    read.filter((m) => m.priority).map((m) => [m.uuid, m.message.content]),
    [["steer-1", "Also check the tests"]],
  );
});

test("a Claude Code whose --help lacks --replay-user-messages and --forward-subagent-text runs without them and turns off only Send now (04 1-12, 3-9)", async (t) => {
  process.env.WS_CLAUDE_HELP = [
    "Usage: claude [options] [command] [prompt]",
    "",
    "Options:",
    "  --append-system-prompt <prompt>       Add text to the end of the default system prompt",
    "  --input-format <format>               Input format (only works with --print)",
    "  -p, --print                           Print response and exit",
    "  --system-prompt-snapshot <on|off>     Record the system prompt once per session",
    // A flag named only inside another option's description is not one this Claude Code takes.
    "  --verbose                             Override the verbose setting (see --replay-user-messages)",
  ].join("\n");
  process.env.WS_CLAUDE_UNKNOWN =
    "--replay-user-messages,--forward-subagent-text";
  t.after(() => {
    delete process.env.WS_CLAUDE_HELP;
    delete process.env.WS_CLAUDE_UNKNOWN;
  });
  const { read, respond, finish, steer, steersSent, hostLog } = await startRun(
    t,
    [
      canUseTool("list-files", "Bash", "toolu_bash", {
        command: "git ls-files",
      }),
    ],
  );
  const [{ args }] = (await hostLog()).filter((m) => m.type === "argv");
  assert.equal(args.includes("--replay-user-messages"), false);
  assert.equal(args.includes("--forward-subagent-text"), false);
  assert.equal(args[args.indexOf("--system-prompt-snapshot") + 1], "off");
  await respond("list-files", randomUUID(), "allow");
  assert.equal((await read()).canSteer, false);
  await assert.rejects(steer(randomUUID(), "Also add tests"), {
    code: "steer_unavailable",
  });
  assert.deepEqual(await steersSent(), []);
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
});

test("Compact context sends /compact to the Claude session and fails without sending it when Claude Code lacks the command (04 4-16, 4-17)", async (t) => {
  process.env.WS_CLAUDE_COMMANDS = "review,compact";
  t.after(() => {
    delete process.env.WS_CLAUDE_COMMANDS;
    delete process.env.WS_CLAUDE_INIT_ERROR;
  });
  const { rt, threadId, read, hostLog } = await startRun(t, [
    { type: "result", is_error: false, result: "Done" },
  ]);
  await until(async () => (await read()).runs[0].state === "completed");
  assert.equal((await read()).canCompact, true);
  const compact = async () => {
    const requestId = randomUUID();
    await rt.command("local.agent.compact", { threadId, requestId });
    return until(async () =>
      (await read()).compactions.find(
        (c) => c.id === requestId && c.state !== "running",
      ),
    );
  };

  assert.equal((await compact()).state, "completed");
  const [sent] = (await hostLog()).filter((m) => m.type === "compact");
  assert.equal(
    sent.args[sent.args.indexOf("--resume") + 1],
    "claude-approvals",
  );
  assert.equal(sent.message.session_id, "claude-approvals");

  process.env.WS_CLAUDE_COMMANDS = "review";
  const missing = await compact();
  assert.equal(missing.state, "failed");
  assert.equal(
    missing.error,
    "Claude Code on this device doesn't provide /compact.",
  );
  process.env.WS_CLAUDE_COMMANDS = "review,compact:disabled";
  const disabled = await compact();
  assert.equal(disabled.state, "failed");
  assert.equal(
    disabled.error,
    "Claude Code on this device doesn't provide /compact.",
  );
  // A refused initialize reports Claude Code's own reason.
  process.env.WS_CLAUDE_COMMANDS = "review,compact";
  process.env.WS_CLAUDE_INIT_ERROR = "Authentication required";
  const refused = await compact();
  assert.equal(refused.state, "failed");
  assert.equal(refused.error, "Authentication required");
  assert.equal((await hostLog()).filter((m) => m.type === "compact").length, 1);
});

test("Claude Code's streamed text, rate limits and hooks reach the reply and work log, and Full access asks for bypassPermissions first (04 1-12, 3-18, 5-1)", async (t) => {
  const delta = (text) => ({
    type: "stream_event",
    parent_tool_use_id: null,
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  });
  const { run, rt, threadId, read, hostLog, stop } = await startRun(
    t,
    [
      {
        type: "stream_event",
        parent_tool_use_id: null,
        event: { type: "message_start" },
      },
      delta("The plugin "),
      delta("is ready."),
      {
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed",
          rateLimitType: "five_hour",
          utilization: 0.42,
          resetsAt: 1890000000,
        },
      },
      {
        type: "system",
        subtype: "hook_started",
        hook_id: "hook-1",
        hook_name: "PreToolUse:Bash",
      },
      {
        type: "system",
        subtype: "hook_response",
        hook_id: "hook-1",
        hook_name: "PreToolUse:Bash",
        outcome: "success",
        output: "PRIVATE-HOOK-OUTPUT",
      },
    ],
    {},
    { permissionMode: "full-access" },
  );
  // The streamed deltas alone form the reply before any assistant message completes.
  await until(
    async () => (await read()).runs[0].answer === "The plugin is ready.",
  );
  const log = await hostLog();
  const modeAt = log.findIndex(
    (m) =>
      m.type === "control_request" &&
      m.request.subtype === "set_permission_mode" &&
      m.request.mode === "bypassPermissions",
  );
  assert.ok(modeAt >= 0);
  assert.ok(modeAt < log.findIndex((m) => m.type === "prompt"));
  const events = await until(async () => {
    const all = (
      await rt.command("local.agent.events", {
        threadId,
        runId: run.id,
        limit: 200,
      })
    ).events;
    return (
      all.filter((e) => e.method === "workSystem/hook").length === 2 && all
    );
  });
  assert.deepEqual(
    events
      .filter((e) => e.method === "workSystem/hook")
      .map((e) => e.payload.message),
    ["PreToolUse:Bash hook started", "PreToolUse:Bash hook succeeded"],
  );
  assert(!JSON.stringify(events).includes("PRIVATE-HOOK-OUTPUT"));
  const limits = events.find((e) => e.method === "account/rateLimits/updated");
  assert.equal(limits.payload.windows[0].usedPercent, 42);
  assert.equal(limits.payload.windows[0].resetsAt, 1890000000);
  await stop();
});

// Every optional flag, so a run's arguments are logged without turning any feature off.
const fullHelp = [
  "Usage: claude [options] [command] [prompt]",
  "  --input-format <format>               Input format",
  "  --replay-user-messages                Re-emit user messages",
  "  --forward-subagent-text               Forward subagent text",
  "  --system-prompt-snapshot <on|off>     Record the system prompt",
  "  --include-partial-messages            Include partial messages",
  "  --include-hook-events                 Include hook events",
  "  --allow-dangerously-skip-permissions  Allow bypassing permissions",
].join("\n");
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";

test("a Claude run applies its model and effort before the prompt, reads the session cache and attachment folders without asking, and passes attachments as request lines and image input (04 4-17, 8-15, 13-14)", async (t) => {
  process.env.WS_CLAUDE_HELP = fullHelp;
  process.env.WS_CLAUDE_MODELS = JSON.stringify([
    {
      value: "claude-sonnet",
      displayName: "Claude Sonnet",
      supportedEffortLevels: ["low", "high"],
    },
  ]);
  t.after(() => {
    delete process.env.WS_CLAUDE_HELP;
    delete process.env.WS_CLAUDE_MODELS;
  });
  const owner = { expectedMemberId: "owner", expectedWorkspaceId: "workspace" };
  const size = Buffer.from(pixel, "base64").length;
  let attachmentId;
  const { rt, read, hostLog, finish } = await startRun(
    t,
    [{ type: "result", is_error: false, result: "Matched" }],
    {},
    async (rt) => {
      const { id } = await rt.command("local.agent.attachment.begin", {
        ...owner,
        requestId: randomUUID(),
        name: "mockup.png",
        size,
      });
      await rt.command("local.agent.attachment.upload", {
        ...owner,
        id,
        name: "mockup.png",
        size,
        offset: 0,
        data: pixel,
      });
      attachmentId = id;
      return {
        model: "claude-sonnet",
        effort: "high",
        prompt: "Match this mockup\n\n![mockup](attachment://" + id + ")",
      };
    },
  );
  const log = await until(async () => {
    const all = await hostLog();
    return all.some((m) => m.type === "prompt") && all;
  });
  const run = log.find(
    (m) => m.type === "argv" && !m.args.includes("--no-session-persistence"),
  ).args;
  assert.equal(run.includes("--model"), false);
  assert.equal(run.includes("--effort"), false);
  const dirs = run.slice(run.indexOf("--add-dir") + 1);
  assert.equal(dirs[0], rt.agents.cache.dir);
  assert.equal(dirs[1], rt.agents.store.attachments.dir);
  assert.ok(dirs[2].endsWith("turn-downloads"));
  assert.ok(dirs[3].startsWith("--"));
  // The model, then the effort, are confirmed before Claude Code reads the prompt.
  const order = log
    .filter(
      (m) =>
        m.type === "prompt" ||
        (m.type === "control_request" &&
          ["set_model", "apply_flag_settings"].includes(m.request.subtype)),
    )
    .map((m) => (m.type === "prompt" ? "prompt" : m.request));
  assert.deepEqual(order, [
    { subtype: "set_model", model: "claude-sonnet" },
    { subtype: "apply_flag_settings", settings: { effortLevel: "high" } },
    "prompt",
  ]);
  const { message } = log.find((m) => m.type === "prompt");
  const [text, image] = message.content;
  const [, line] = text.text.split("\n\nWork System attachments:\n");
  const attached = JSON.parse(line);
  assert.equal(attached.uri, "attachment://" + attachmentId);
  assert.equal(attached.name, "mockup.png");
  assert.equal(attached.type, "image/png");
  assert.equal(attached.size, size);
  assert.ok(attached.path.startsWith(rt.agents.store.attachments.dir));
  assert.deepEqual(await readFile(attached.path), Buffer.from(pixel, "base64"));
  assert.match(text.text, new RegExp("attachment://" + attachmentId + "\\)"));
  assert.deepEqual(image, {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: pixel },
  });
  await until(async () => (await read()).runs[0].state === "completed");
});

test("a Claude run whose model Claude Code refuses fails with Claude Code's reason and never sends the prompt (04 4-17)", async (t) => {
  process.env.WS_CLAUDE_MODELS = JSON.stringify([
    { value: "claude-sonnet", displayName: "Claude Sonnet" },
  ]);
  process.env.WS_CLAUDE_SETTING_ERROR =
    "set_model:Model claude-sonnet is not available for your account.";
  t.after(() => {
    delete process.env.WS_CLAUDE_MODELS;
    delete process.env.WS_CLAUDE_SETTING_ERROR;
  });
  const { read, hostLog } = await startRun(
    t,
    [],
    {},
    {
      model: "claude-sonnet",
    },
  );
  const failed = await until(async () => {
    const run = (await read()).runs[0];
    return run.state === "failed" && run;
  });
  assert.equal(
    failed.error,
    "Model claude-sonnet is not available for your account.",
  );
  assert.equal((await hostLog()).filter((m) => m.type === "prompt").length, 0);
});

test("an MCP server's form elicitation opens an input card answered with Claude Code's {action, content} (04 5-8, 5-11)", async (t) => {
  const { detail, read, cards, rt, threadId, run, sent, finish } =
    await startRun(t, [
      {
        type: "control_request",
        request_id: "ask-name",
        request: {
          subtype: "elicitation",
          mcp_server_name: "crm",
          message: "Which account should the CRM use?",
          requested_schema: {
            type: "object",
            properties: {
              region: { type: "string" },
              account: { type: "string" },
            },
            required: ["account"],
          },
          property_order: ["account"],
        },
      },
    ]);
  assert.equal(run.state, "waiting_input");
  const [request] = detail.requests;
  assert.equal(request.kind, "elicitation");
  assert.deepEqual(request.choices, ["accept", "decline", "cancel"]);
  assert.equal(request.params.serverName, "crm");
  assert.equal(request.params.mode, "form");
  // property_order comes first and the remaining fields keep their order.
  assert.deepEqual(Object.keys(request.params.requestedSchema.properties), [
    "account",
    "region",
  ]);
  const answer = (result) =>
    rt.command("local.agent.respond", {
      threadId,
      runId: run.id,
      requestId: "ask-name",
      responseId: randomUUID(),
      result,
    });
  // A form answer that doesn't match the schema is refused without reaching Claude Code.
  await assert.rejects(
    answer({ action: "accept", content: { region: "EU" } }),
    { code: "invalid_response" },
  );
  assert.deepEqual(
    await answer({ action: "accept", content: { account: "Acme" } }),
    { ok: true },
  );
  assert.deepEqual(await until(async () => (await sent()).length && sent()), [
    {
      subtype: "success",
      request_id: "ask-name",
      response: { action: "accept", content: { account: "Acme" } },
    },
  ]);
  assert.equal((await cards())[0].resolution.status, "resolved");
  await until(async () => (await read()).runs[0].state === "running");
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
});

test("Claude Code's rule suggestions become choices naming what they allow and where, and suppress_always_allow_rule leaves only session rules (04 5-11)", async (t) => {
  const gitStatus = {
    type: "addRules",
    rules: [{ toolName: "Bash", ruleContent: "git status:*" }],
    behavior: "allow",
    destination: "localSettings",
  };
  const sessionEdits = {
    type: "setMode",
    mode: "acceptEdits",
    destination: "session",
  };
  const { detail, respond, sent, finish, read } = await startRun(t, [
    {
      ...canUseTool("status", "Bash", "toolu_status", {
        command: "git status",
      }),
      request: {
        ...canUseTool("status", "Bash", "toolu_status", {
          command: "git status",
        }).request,
        permission_suggestions: [gitStatus, sessionEdits],
      },
    },
    {
      ...canUseTool("diff", "Bash", "toolu_diff", { command: "git diff" }),
      request: {
        ...canUseTool("diff", "Bash", "toolu_diff", { command: "git diff" })
          .request,
        permission_suggestions: [gitStatus, sessionEdits],
        suppress_always_allow_rule: true,
      },
    },
  ]);
  const [status, diff] = detail.requests;
  assert.deepEqual(status.choices, [
    "allow",
    "deny",
    {
      permissionRule: {
        index: 0,
        label: "Always allow Bash(git status:*) in this project on this device",
      },
    },
    {
      permissionRule: {
        index: 1,
        label: "Allow file edits for this session",
      },
    },
  ]);
  assert.deepEqual(diff.choices, [
    "allow",
    "deny",
    {
      permissionRule: {
        index: 1,
        label: "Allow file edits for this session",
      },
    },
  ]);
  await respond("status", randomUUID(), status.choices[2]);
  await respond("diff", randomUUID(), diff.choices[2]);
  const delivered = await until(async () => {
    const responses = await sent();
    return responses.length >= 2 && responses;
  });
  assert.deepEqual(
    delivered.map((r) => [r.request_id, r.response]),
    [
      [
        "status",
        {
          behavior: "allow",
          updatedInput: { command: "git status" },
          updatedPermissions: [gitStatus],
        },
      ],
      [
        "diff",
        {
          behavior: "allow",
          updatedInput: { command: "git diff" },
          updatedPermissions: [sessionEdits],
        },
      ],
    ],
  );
  await finish();
  await until(async () => (await read()).runs[0].state === "completed");
});

test("control_cancel_request withdraws only the card with its request ID, which can then no longer be answered (04 5-11)", async (t) => {
  const {
    detail: open,
    cards,
    respond,
    sent,
    stop,
    read,
  } = await startRun(
    t,
    [
      canUseTool("first", "Bash", "toolu_first", { command: "ls" }),
      canUseTool("second", "Bash", "toolu_second", { command: "pwd" }),
      { type: "control_cancel_request", request_id: "first" },
    ],
    {},
    {},
    1,
  );
  assert.deepEqual(
    open.requests.map((r) => r.requestId),
    ["second"],
  );
  assert.deepEqual(
    (await cards())
      .map((c) => [c.entry.nativeRequestId, c.resolution.status])
      .sort(),
    [
      ["first", "expired"],
      ["second", "pending"],
    ],
  );
  await assert.rejects(respond("first", randomUUID(), "allow"), {
    code: "request_expired",
  });
  await respond("second", randomUUID(), "allow");
  assert.deepEqual(
    (await until(async () => (await sent()).length && sent())).map(
      (r) => r.request_id,
    ),
    ["second"],
  );
  // The withdrawn request never gets an answer, so the test ends the run itself.
  await stop();
  await until(async () => (await read()).runs[0].state === "interrupted");
});

test("a finished Claude turn records the context window get_context_usage reports (04 3-18)", async (t) => {
  process.env.WS_CLAUDE_CONTEXT = JSON.stringify({
    subtype: "success",
    response: { totalTokens: 50000, maxTokens: 200000, percentage: 25 },
  });
  t.after(() => delete process.env.WS_CLAUDE_CONTEXT);
  const { read, hostRequests, rt, threadId } = await startRun(t, [
    { type: "result", is_error: false, result: "Done" },
  ]);
  await until(async () => (await read()).runs[0].state === "completed");
  assert.deepEqual(
    (await hostRequests()).filter((r) => r.subtype === "get_context_usage"),
    [{ subtype: "get_context_usage", detail: "summary" }],
  );
  const [run] = rt.agents.store.runs(threadId);
  assert.equal(run.contextUsage.last.totalTokens, 50000);
  assert.equal(run.contextUsage.modelContextWindow, 200000);
  assert.equal(run.contextUsage.remainingPercent, 75);
});

test("a foreground Bash call becomes a command row that streams its elapsed time and ends with its output (04 3-18)", async (t) => {
  const { read, journal } = await startRun(t, [
    {
      type: "assistant",
      uuid: "assistant-bash",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_tests",
            name: "Bash",
            input: { command: "pnpm test" },
          },
        ],
      },
    },
    {
      type: "tool_progress",
      tool_use_id: "toolu_tests",
      elapsed_time_seconds: 1.5,
    },
    {
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_tests",
            content: "12 tests passed",
          },
        ],
      },
    },
    { type: "result", is_error: false, result: "Tests pass" },
  ]);
  const done = await until(async () =>
    (await journal()).items.find(
      (i) => i.entry.itemId === "toolu_tests" && i.entry.status === "completed",
    ),
  );
  assert.equal(done.entry.kind, "command");
  assert.deepEqual(done.entry.detail, {
    command: "pnpm test",
    output: "12 tests passed",
    status: "completed",
    durationMs: 1500,
  });
  // The command is one row, never a separate tool call.
  assert.deepEqual(
    (await journal()).items.filter((i) => i.entry.itemId === "toolu_tests")
      .length,
    1,
  );
  await until(async () => (await read()).runs[0].state === "completed");
});

test("Undo file changes previews, restores and records a Claude run's files (04 4-14)", async (t) => {
  const { rt, run, read, threadId, hostRequests } = await startRun(t, [
    { type: "result", is_error: false, result: "Edited files" },
  ]);
  await until(async () => (await read()).runs[0].endedAt);
  const detail = await read();
  // The prompt's replayed uuid is the point files can be restored to.
  const checkpoint = detail.runs[0].fileCheckpoint;
  assert.equal(checkpoint.sessionId, "claude-approvals");
  assert.match(checkpoint.userMessageId, /^[0-9a-f-]{36}$/);
  const cwd = detail.thread.cwd;
  const rewind = (body) =>
    JSON.stringify({ subtype: "success", response: body });
  for (const name of ["WS_CLAUDE_REWIND", "WS_CLAUDE_REWIND_APPLY"])
    t.after(() => delete process.env[name]);
  process.env.WS_CLAUDE_REWIND = rewind({
    canRewind: true,
    filesChanged: [join(cwd, "src", "a.ts"), join(cwd, "README.md")],
    insertions: 3,
    deletions: 1,
  });
  const ref = {
    threadId,
    runId: run.id,
    answerId: run.answerId,
    expectedMemberId: "owner",
    expectedWorkspaceId: "workspace",
  };
  const { version, ...plan } = await rt.command(
    "local.agent.previewRestore",
    ref,
  );
  // Claude Code tells neither which files it deletes nor which changed again later.
  assert.deepEqual(plan, {
    status: "available",
    files: [join("src", "a.ts"), "README.md"].map((path) => ({
      path,
      action: null,
      changedLater: null,
    })),
    insertions: 3,
    deletions: 1,
    laterRuns: 0,
  });
  const preview = (await hostRequests()).filter(
    (r) => r.subtype === "rewind_files",
  );
  assert.deepEqual(preview, [
    {
      subtype: "rewind_files",
      user_message_id: checkpoint.userMessageId,
      dry_run: true,
    },
  ]);
  // A preview that no longer matches the confirmed one is reviewed again first.
  await assert.rejects(
    rt.command("local.agent.restoreFiles", {
      ...ref,
      requestId: randomUUID(),
      version: "an earlier preview",
    }),
    { code: "restore_changed" },
  );
  process.env.WS_CLAUDE_REWIND_APPLY = rewind({ canRewind: true });
  const requestId = randomUUID();
  const restore = { ...ref, requestId, version };
  const done = await rt.command("local.agent.restoreFiles", restore);
  assert.equal(done.state, "completed");
  assert.deepEqual(done.files, [join("src", "a.ts"), "README.md"]);
  assert.equal(done.insertions, 3);
  // A resent request gets the same record without restoring again.
  assert.deepEqual(await rt.command("local.agent.restoreFiles", restore), done);
  const applied = (await hostRequests()).filter(
    (r) => r.subtype === "rewind_files" && r.dry_run === false,
  );
  assert.equal(applied.length, 1);
  assert.deepEqual((await read()).fileRestores, [done]);

  // A restore the tool refuses is kept as a failed record with its reason.
  process.env.WS_CLAUDE_REWIND_APPLY = JSON.stringify({
    subtype: "error",
    error: "File was modified outside Claude Code",
  });
  const failed = await rt.command("local.agent.restoreFiles", {
    ...restore,
    requestId: randomUUID(),
  });
  assert.equal(failed.state, "failed");
  assert.equal(failed.error, "File was modified outside Claude Code");
  assert.deepEqual(
    (await read()).fileRestores.map((r) => r.state),
    ["completed", "failed"],
  );

  // When Claude Code can't rewind, the preview gives its reason.
  process.env.WS_CLAUDE_REWIND = rewind({
    canRewind: false,
    error: "No file checkpoint found for this message.",
  });
  assert.deepEqual(await rt.command("local.agent.previewRestore", ref), {
    status: "unavailable",
    reason: "cannot_restore",
    message: "No file checkpoint found for this message.",
  });
  process.env.WS_CLAUDE_REWIND = rewind({ canRewind: true, filesChanged: [] });
  assert.equal(
    (await rt.command("local.agent.previewRestore", ref)).reason,
    "no_changes",
  );
});

test("04 9-7: MCP restores only the confirmed Claude checkpoint plan", async (t) => {
  const { rt, run, read, threadId, hostRequests } = await startRun(t, [
    { type: "result", is_error: false, result: "Edited files" },
  ]);
  await until(async () => (await read()).runs[0].endedAt);
  const detail = await read();
  const setPlan = (path) => {
    process.env.WS_CLAUDE_REWIND = JSON.stringify({
      subtype: "success",
      response: {
        canRewind: true,
        filesChanged: [join(detail.thread.cwd, path)],
      },
    });
  };
  t.after(() => {
    delete process.env.WS_CLAUDE_REWIND;
    delete process.env.WS_CLAUDE_REWIND_APPLY;
  });
  setPlan("first.txt");
  process.env.WS_CLAUDE_REWIND_APPLY = JSON.stringify({
    subtype: "success",
    response: { canRewind: true },
  });
  const actions = new IssueActions(
    rt.agents.store,
    detail.thread,
    run,
    {
      settings: {
        command: (name, input) =>
          rt.command(name, {
            ...input,
            expectedWorkspaceId: "workspace",
            expectedMemberId: "owner",
          }),
      },
    },
    () => {},
  );
  const proxy = await openRunMcp(undefined, actions);
  t.after(async () => {
    await proxy.close();
    actions.close();
  });
  const target = { threadId, runId: run.id, answerId: run.answerId };
  let id = 0;
  async function call(name, fields = {}) {
    const res = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${proxy.mcp.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: { name, arguments: { ...target, ...fields } },
      }),
    });
    const { result } = await res.json();
    return JSON.parse(result.content[0].text);
  }
  const preview = await call("run_preview_restore");
  assert.equal(preview.status, "available");
  const first = await call("run_restore_files");
  assert.equal(first.error.code, "confirmation_required");
  assert.equal(first.error.effect.preview.version, preview.version);
  setPlan("second.txt");
  const reason = "Restore the files I asked to undo.";
  const changed = await call("run_restore_files", {
    confirm_token: first.error.confirm_token,
    reason,
  });
  assert.equal(changed.error.code, "confirmation_required");
  assert.deepEqual((await read()).fileRestores, []);
  const confirm = { confirm_token: changed.error.confirm_token, reason };
  const restored = await call("run_restore_files", confirm);
  assert.equal(restored.state, "completed");
  assert.deepEqual(restored.files, ["second.txt"]);
  assert.equal(
    (await call("run_restore_files", confirm)).error.code,
    "confirmation_required",
  );
  assert.deepEqual((await read()).fileRestores, [restored]);
  assert.equal(
    (await hostRequests()).filter(
      (r) => r.subtype === "rewind_files" && r.dry_run === false,
    ).length,
    1,
  );
});
