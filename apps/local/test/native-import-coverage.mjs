import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { agentInstructions } from "../src/agent-instructions.ts";
import { characterBudget } from "../src/context-budget.ts";
import { nativeImportGap } from "../src/context-checkpoints.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { Runtime } from "../src/runtime.ts";
import { conversationSnapshot } from "./fixtures/conversation-snapshot.mjs";

const original = "GOAL17 Who checks this repair?";
const response = "HOLD39 Mei checks it.";
const external = "Read the current repair notes.";
const follow = "Who is responsible now?";
const asOf = "2026-12-28T00:00:00.000Z";

// Vary the live request, never the model allowance or the two remote posts.
function tight(left) {
  const budget = characterBudget(
    8192,
    "",
    agentInstructions(undefined, false),
    "",
  );
  const prefix = "Initial inspection ";
  return (
    prefix + "p".repeat(budget - Buffer.byteLength(external + prefix) - left)
  );
}

async function device(t, harness) {
  const dir = await mkdtemp(join(tmpdir(), "native-import-"));
  const binary = fileURLToPath(
    new URL("./fixtures/side-harness.mjs", import.meta.url),
  );
  const trace = join(dir, "wire.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CLAUDE_PATH: binary,
    WORK_SYSTEM_CODEX_PATH: binary,
    WS_SIDE_TRACE: trace,
    WS_SIDE_FIXED_ANSWER: "Local check finished",
    WS_FAIL_SIDE_MARKER: "",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  const owner = randomUUID(),
    workspaceId = randomUUID(),
    channelId = randomUUID(),
    id = randomUUID(),
    parent = randomUUID(),
    answer = randomUUID(),
    accessId = randomUUID();
  const root = {
    id,
    channelId,
    parentThreadId: parent,
    projectId: null,
    createdAt: asOf,
    body: original,
  };
  const source = { list: () => [root], runs: () => [] };
  const server = {
    calls: [],
    checks: [],
    missing: false,
    root,
    external,
    response,
  };
  async function post(name, input) {
    if (name === "me.get")
      return { member: { id: owner }, workspace: { id: workspaceId } };
    if (name === "thread.listAgentRoots") return { threads: [root] };
    if (name === "thread.get")
      return conversationSnapshot(source, name, input, owner, channelId);
    if (name === "cache.exportChannel") {
      const view = conversationSnapshot(source, name, input, owner, channelId);
      const [head] = view.posts;
      view.posts.push({
        ...head,
        post: {
          ...head.post,
          id: answer,
          parent_id: id,
          agent: "Assistant",
          posted_at: "2026-12-28T00:00:01.000Z",
          body: server.response,
        },
      });
      return view;
    }
    if (name === "aiThread.getSideHistory") return { side: null };
    if (name === "context.getChannel") return {};
    if (name === "context.assemble") {
      server.calls.push(input);
      assert.equal(input.threadId, parent);
      const full = !input.cursor || input.requireFull;
      const context = full ? server.external : "";
      const missing = server.missing && input.replayAnswerIds?.includes(answer);
      return {
        context,
        asOf,
        cursor: { sequence: 1, asOf, receipt: "receipt-1", accessId },
        composition: {
          mode: full ? "full" : "delta",
          sensitive: true,
          characters: context.length,
          threadIds: full ? [parent] : [],
          eventCount: full ? 1 : 0,
          omitted: [],
          coveredUntil: null,
        },
        unavailableAnswerIds: missing ? [answer] : [],
      };
    }
    if (name === "agentRun.get" && server.confirm) {
      const check = input.checkContextAccess;
      assert.equal(check.accessId, accessId);
      assert.equal(check.threadId, parent);
      assert.equal(check.channelId, channelId);
      return {
        run: null,
        items: [],
        nextCursor: 0,
        hasMore: false,
        contextAccessAllowed: server.confirm(check),
      };
    }
    if (name === "agentRun.checkPreparedContext") {
      server.checks.push(input);
      server.onPrepare?.(root);
      assert.equal(input.cursor.accessId, accessId);
      assert.equal(input.threadId, parent);
      return { allowed: true };
    }
    throw Error(name);
  }
  let rt;
  const binding = {
    type: "bind",
    accountId: owner,
    workspaceId,
    serverOrigin: "https://fixture.invalid",
  };
  const model = "fixture-model";
  async function open() {
    rt = new Runtime();
    await rt.parent(binding);
    rt.agents.cache = new ConversationCache(
      rt.projects.dir,
      owner,
      post,
      workspaceId,
    );
    t.mock.method(rt.agents, "scheduleCacheRefresh", () => {});
    rt.agents.rememberWindows(rt.agents.connection(harness), [
      { model, contextWindow: 8192 },
    ]);
  }
  t.after(async () => {
    await rt?.shutdown();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await open();
  const cmd = (name, input) =>
    rt.command(`local.agent.${name}`, {
      ...input,
      expectedMemberId: owner,
      expectedWorkspaceId: workspaceId,
    });
  let offset = 0;
  const checkpoint = () => rt.agents.store.retries.checkpoints.read(id);
  const send = async (prompt, { retry, fail = false } = {}) => {
    server.calls.length = 0;
    server.checks.length = 0;
    const ref = retry
      ? await cmd("retry", {
          threadId: id,
          runId: retry.id,
          answerId: retry.answerId,
          requestId: randomUUID(),
        })
      : offset
        ? await cmd("reply", { threadId: id, prompt })
        : await cmd("start", {
            channelId,
            harness,
            model,
            connectionId: rt.agents.connection(harness),
            remoteThreadId: id,
            prompt,
          });
    for (let i = 0; i < 400; i++) {
      const run = rt.agents.store
        .runs(id)
        .find((r) => r.id === ref.runId && r.endedAt);
      if (!run) {
        await wait(20);
        continue;
      }
      assert.equal(run.state, fail ? "failed" : "completed", run.error);
      if (!fail)
        rt.agents.store.db
          .prepare(
            "UPDATE run_delivery SET bound=1,done=1,last_state='completed' WHERE run_id=?",
          )
          .run(run.id);
      const rows = (await readFile(trace, "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse);
      const wire = rows.slice(offset);
      offset = rows.length;
      const inputs = wire.filter((e) =>
        ["turn/start", "claude"].includes(e.method),
      );
      assert.equal(inputs.length, fail ? 0 : 1);
      const history = wire.find((e) => e.method === "thread/inject_items")
        ?.params.items;
      const text = JSON.stringify([
        history,
        inputs[0]?.params?.input ?? inputs[0]?.content,
      ]);
      assert.ok(!text.includes("nativeImport"));
      if (!fail) assert.equal(text.split(prompt).length - 1, 1);
      return {
        text,
        run,
        session: inputs[0]?.session,
        resumed: wire.some(
          (e) => e.method === "thread/resume" || e.args?.includes("--resume"),
        ),
        saved: checkpoint()?.saved,
      };
    }
    assert.fail("Native turn timed out");
  };
  return {
    send,
    answer,
    id,
    server,
    checkpoint,
    restart: async () => {
      await rt.shutdown();
      await open();
    },
    window(contextWindow) {
      rt.agents.rememberWindows(rt.agents.connection(harness), [
        { model, contextWindow },
      ]);
    },
    get db() {
      return rt.agents.store.db;
    },
  };
}
test("coverage protects the exact key rows and accepts a missing correction at equal size", () => {
  const row = (at, role, labelled = false, createdAt = asOf) => ({
    at,
    role,
    labelled,
    createdAt,
  });
  // Position 1 was filtered. Positions are absolute in the verified import.
  const visible = [
    row(0, "user", false, "2026-12-27T00:00:00.000Z"),
    row(2, "assistant"),
    row(3, "user", true),
    row(4, "user"),
    row(5, "assistant"),
  ];
  const prior = {
    version: 1,
    externalBytes: 29,
    rows: [
      [0, false],
      [4, false],
      [5, false],
    ],
  };
  const gap = nativeImportGap(visible, prior);
  assert.ok(gap(new Set([0, 3, 5])));
  assert.ok(!gap(new Set([0, 2, 4, 5])));
  assert.ok(
    !gap(new Set([0, 2, 3, 4])),
    "more rows cannot displace a covered reply",
  );
  assert.ok(!gap(new Set([2, 3, 4, 5])), "more rows cannot displace the goal");
  assert.equal(
    nativeImportGap(visible, {
      ...prior,
      rows: [
        [0, false],
        [3, true],
        [5, false],
      ],
    }),
    undefined,
  );
  assert.ok(
    nativeImportGap(visible, {
      ...prior,
      rows: [
        [0, false],
        [3, false],
        [5, false],
      ],
    })(new Set([0, 3, 5])),
  );
  const later = [...visible, row(6, "user", false, "2026-12-28T00:00:01.000Z")];
  const decision = nativeImportGap(later, {
    ...prior,
    rows: [
      [0, false],
      [3, true],
      [4, false],
      [5, false],
    ],
  });
  assert.ok(decision(new Set([0, 3, 5, 6])));
  assert.ok(
    !decision(new Set([0, 2, 4, 5, 6])),
    "a new decision cannot drop the current correction",
  );
});

for (const kind of ["codex", "claude"]) {
  for (const [label, left] of [
    ["an empty", 190],
    ["a notice-only", 446],
  ]) {
    test(`${kind} starts once after ${label} import, then resumes without repeating any history`, async (t) => {
      const d = await device(t, kind);
      const first = await d.send(tight(left));
      assert.doesNotMatch(first.text, /GOAL17|HOLD39/);
      assert.equal(first.text.includes("omitted or excerpted"), left === 446);
      assert.ok(first.saved.replay.includes(d.answer));
      await d.restart();
      const second = await d.send(follow);
      assert.equal(second.resumed, false);
      assert.notEqual(second.session, first.session);
      for (const marker of [original, response, first.run.answer, external])
        assert.equal(second.text.split(marker).length - 1, 1, marker);
      assert.equal(d.server.calls.length, 1);
      const [call] = d.server.calls;
      assert.equal(call.requireFull, true);
      assert.deepEqual(call.cursor, first.saved.cursor);
      assert.ok(call.replayAnswerIds.includes(d.answer));
      assert.ok(call.replayAnswerIds.includes(first.run.answerId));
      assert.ok(d.server.checks.length > 0);
      assert.ok(first.saved.historyProof);
      assert.deepEqual(second.saved.historyProof, first.saved.historyProof);
      assert.deepEqual(first.saved.nativeImport.rows, []);
      assert.deepEqual(second.saved.nativeImport.rows, [
        [0, false],
        [1, false],
      ]);
      assert.doesNotMatch(
        JSON.stringify(second.saved.nativeImport),
        /GOAL17|HOLD39|[0-9a-f]{8}-/,
      );
      await d.restart();
      const third = await d.send("One more thing");
      assert.ok(third.resumed);
      assert.equal(third.session, second.session);
      assert.doesNotMatch(third.text, /GOAL17|HOLD39|Initial inspection/);
      assert.equal(d.server.calls.length, 1);
      assert.equal(d.server.calls[0].requireFull, undefined);
    });
  }
  test(`${kind} does not rebuild for unchanged pressure or revive denied evidence`, async (t) => {
    const d = await device(t, kind);
    const first = await d.send(tight(160));
    const repeat = await d.send(tight(165));
    assert.equal(repeat.session, first.session);
    assert.ok(repeat.resumed);
    assert.equal(d.server.calls.length, 1);
    assert.equal(d.server.calls[0].requireFull, undefined);
    d.server.missing = true;
    const current = await d.send(follow);
    assert.ok(!current.resumed && current.session !== repeat.session);
    assert.ok(d.server.calls[0].replayAnswerIds.includes(d.answer));
    for (const word of [response, first.run.answer, repeat.run.answer])
      assert.ok(!current.text.includes(word), word);
  });
}
test("an injection error preserves the last completed proof and the retry recovers the still missing import", async (t) => {
  const d = await device(t, "codex");
  const first = await d.send(tight(190));
  process.env.WS_FAIL_SIDE_MARKER = "1";
  const failed = await d.send(follow, { fail: true });
  assert.deepEqual(d.checkpoint().saved, first.saved);
  process.env.WS_FAIL_SIDE_MARKER = "";
  const repeated = await d.send(follow, { retry: failed.run });
  assert.ok(!repeated.resumed);
  assert.match(repeated.text, /HOLD39/);
  assert.notEqual(first.session, repeated.session);
  assert.deepEqual(repeated.saved.nativeImport.rows, [
    [0, false],
    [1, false],
  ]);
});

for (const version of ["legacy", "unknown"]) {
  test(
    version +
      " checkpoint keeps the proof and recovers an unrecorded import only once",
    async (t) => {
      const d = await device(t, "codex");
      const first = await d.send(tight(190));
      d.db
        .prepare(
          version === "legacy"
            ? "UPDATE device_context SET checkpoint=json_remove(checkpoint,'$.nativeImport') WHERE thread_id=?"
            : "UPDATE device_context SET checkpoint=json_set(checkpoint,'$.nativeImport.version',99) WHERE thread_id=?",
        )
        .run(d.id);
      await d.restart();
      const prior = d.checkpoint();
      assert.equal(prior.uncertain, false);
      assert.equal(prior.saved.nativeImport, undefined);
      assert.deepEqual(prior.saved.historyProof, first.saved.historyProof);
      const next = await d.send(follow);
      assert.match(next.text, /GOAL17/);
      assert.match(next.text, /HOLD39/);
      assert.equal(next.resumed, false);
      assert.equal(d.server.calls.length, 1);
      assert.equal(d.server.calls[0].requireFull, true);
      assert.deepEqual(d.server.calls[0].cursor, first.saved.cursor);
      const stable = await d.send("Finish the inspection");
      assert.ok(stable.resumed);
      assert.equal(stable.session, next.session);
      assert.equal(d.server.calls.length, 1);
      assert.doesNotMatch(stable.text, /GOAL17|HOLD39/);
    },
  );
}

test("a changed owner prompt after assembly prevents injecting the recovered input", async (t) => {
  const d = await device(t, "codex");
  const first = await d.send(tight(190));
  d.server.onPrepare = (root) => {
    root.body = "Updated question";
  };
  const failed = await d.send(follow, { fail: true });
  assert.equal(d.server.calls.length, 1);
  assert.equal(d.server.calls[0].requireFull, true);
  assert.equal(failed.text, "[null,null]");
  assert.deepEqual(d.checkpoint().saved, first.saved);
});

// Instruction text includes installation-specific skill paths. Size the
// ASCII snapshot against this follow-up so the remaining bytes stay fixed.
function enlargedSnapshot(left) {
  const budget = characterBudget(
    8192,
    follow,
    agentInstructions(undefined, false),
    "",
  );
  const bytes = budget - left;
  assert.ok(bytes > Buffer.byteLength(external));
  const chunk = "extended context ";
  return chunk.repeat(Math.ceil(bytes / chunk.length)).slice(0, bytes);
}

test("a larger authenticated snapshot cannot trigger a loop or mark missing evidence as delivered", async (t) => {
  const d = await device(t, "codex");
  const first = await d.send(tight(190));
  d.server.external = enlargedSnapshot(190);
  const second = await d.send(follow);
  assert.equal(second.session, first.session);
  assert.deepEqual(
    d.server.calls.map((c) => !!c.requireFull),
    [true, false],
  );
  assert.deepEqual(second.saved.nativeImport.rows, []);
  assert.deepEqual(second.saved.historyProof, first.saved.historyProof);
  assert.doesNotMatch(second.text, /extended context|HOLD39|GOAL17/);
  await d.restart();
  const next = await d.send("Follow up on the same repair");
  assert.equal(next.session, first.session);
  assert.deepEqual(
    d.server.calls.map((c) => !!c.requireFull),
    [false],
  );
  assert.deepEqual(next.saved.nativeImport.rows, []);
  d.window(32768);
  const recovered = await d.send("Now give the final answer");
  assert.ok(!recovered.resumed);
  assert.deepEqual(
    d.server.calls.map((c) => !!c.requireFull),
    [true],
  );
  assert.match(recovered.text, /HOLD39/);
  assert.match(recovered.text, /GOAL17/);
});

test("a larger authenticated snapshot that fits both posts recovers them once on this turn", async (t) => {
  const d = await device(t, "codex");
  const first = await d.send(tight(190));
  assert.ok(first.saved.historyProof);
  assert.deepEqual(first.saved.nativeImport.rows, []);
  assert.doesNotMatch(first.text, /GOAL17|HOLD39/);
  d.server.external = enlargedSnapshot(707);
  const second = await d.send(follow);
  assert.equal(second.resumed, false);
  assert.notEqual(second.session, first.session);
  for (const marker of [original, response, d.server.external])
    assert.equal(second.text.split(marker).length - 1, 1);
  assert.equal(d.server.calls.length, 1);
  const [call] = d.server.calls;
  assert.equal(call.requireFull, true);
  assert.deepEqual(call.cursor, first.saved.cursor);
  assert.ok(call.replayAnswerIds.includes(d.answer));
  assert.ok(call.replayAnswerIds.includes(first.run.answerId));
  assert.ok(d.server.checks.length > 0);
  assert.deepEqual(second.saved.historyProof, first.saved.historyProof);
  assert.equal(
    second.saved.nativeImport.externalBytes,
    Buffer.byteLength(d.server.external),
  );
  assert.deepEqual(second.saved.nativeImport.rows, [
    [0, false],
    [1, false],
  ]);
  await d.restart();
  const next = await d.send("Follow up on the same repair");
  assert.ok(next.resumed);
  assert.equal(next.session, second.session);
  assert.deepEqual(
    d.server.calls.map((c) => !!c.requireFull),
    [false],
  );
  assert.doesNotMatch(next.text, /extended context|HOLD39|GOAL17/);
});

test("a shortened opening is never counted as a full post even if both ends were quoted", async (t) => {
  const d = await device(t, "codex");
  const full = `GOAL17 ${"Inspection log. ".repeat(125)}END77`;
  d.server.root.body = full;
  const first = await d.send("Check the initial goal.");
  assert.ok(!first.text.includes(full));
  assert.deepEqual(first.saved.nativeImport.rows, [[1, false]]);
  const tightAgain = await d.send(follow);
  assert.ok(tightAgain.resumed);
  assert.deepEqual(
    d.server.calls.map((c) => !!c.requireFull),
    [false],
  );
  assert.deepEqual(tightAgain.saved.nativeImport.rows, [[1, false]]);
  await d.restart();
  d.window(32768);
  const second = await d.send("Recover the entire opening request");
  assert.ok(!second.resumed);
  assert.ok(second.text.includes(full));
  assert.ok(second.text.includes(response));
  assert.deepEqual(second.saved.nativeImport.rows, [
    [0, false],
    [1, false],
  ]);
  const steady = await d.send("Confirm.");
  assert.equal(steady.session, second.session);
  assert.equal(d.server.calls.length, 1);
  assert.doesNotMatch(steady.text, /GOAL17|HOLD39/);
});

for (const denied of [false, true]) {
  test(
    "a partial regrant rechecks the original proof before recovery" +
      (denied ? " and stops on its loss" : ""),
    async (t) => {
      const d = await device(t, "codex");
      d.server.response = response + " Scope remains limited.".repeat(80);
      d.window(32768);
      const first = await d.send("Who owns verification?");
      assert.ok(first.text.includes(d.server.response));
      d.server.missing = true;
      const blocked = await d.send("Check current status.");
      assert.doesNotMatch(blocked.text, /HOLD39/);
      d.server.missing = false;
      d.server.confirm = (check) => {
        assert.equal(check.runId, first.run.id);
        return true;
      };
      await d.restart();
      const partial = await d.send(tight(810));
      assert.equal(partial.saved.historyProof.restored, true);
      assert.deepEqual(partial.saved.nativeImport.rows, [[0, false]]);
      await d.restart();
      d.window(32768);
      let checks = 0;
      d.server.confirm = (check) => {
        assert.equal(check.runId, first.run.id);
        checks++;
        return !denied || checks === 1;
      };
      const next = await d.send(follow);
      assert.equal(checks, 2);
      assert.equal(d.server.calls[1].requireFull, true);
      assert.ok(d.server.calls[1].replayAnswerIds.includes(d.answer));
      if (denied) {
        assert.doesNotMatch(next.text, /HOLD39/);
        assert.deepEqual(next.saved.nativeImport.rows, [[0, false]]);
        return;
      }
      assert.equal(next.resumed, false);
      assert.ok(next.text.includes(d.server.response));
      assert.deepEqual(next.saved.historyProof, partial.saved.historyProof);
      const stable = await d.send("Confirm the conclusion.");
      assert.equal(stable.session, next.session);
      assert.equal(d.server.calls.length, 1);
      assert.equal(d.server.calls[0].requireFull, undefined);
      assert.doesNotMatch(stable.text, /HOLD39/);
    },
  );
}
