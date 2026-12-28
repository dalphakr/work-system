import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { registeredPermissionMode } from "../src/agent-registrations.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { LocalError } from "../src/http.ts";
import { Runtime } from "../src/runtime.ts";

const owner = randomUUID(),
  workspace = randomUUID(),
  channelId = randomUUID();
const bind = {
  type: "bind",
  serverOrigin: "https://fixture.invalid",
  accountId: owner,
  workspaceId: workspace,
};
const planText = "Exact decision 137\nKeep <request> literal.\nDo not publish.";
const implement = "Implement the approved plan.";
const stale = { code: "plan_changed" };
const count = (text, part) => text.split(part).length - 1;

async function fixture(t, harness = "codex") {
  const dir = await mkdtemp(join(tmpdir(), "ws plan "));
  const trace = join(dir, "turns.jsonl");
  await writeFile(trace, "");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/plan-authority.mjs", import.meta.url),
    ),
    CODEX_HOME: dir,
    WS_PLAN_TRACE: trace,
    WS_PLAN_MODE: "",
    WS_PLAN_TEXT: planText,
  };
  const before = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  let rt;
  const provider = [];
  const server = { version: 1, assembled: [], checks: 0 };
  const accessId = randomUUID(),
    source = randomUUID(),
    modelId = randomUUID();
  const asOf = "2026-12-28T00:00:00.000Z";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://provider.invalid/v1/chat/completions");
    const body = JSON.parse(options.body);
    provider.push({ method: "turn/start", input: body.messages });
    if (server.refuseProvider) {
      const { retry } = server.refuseProvider;
      server.refuseProvider = undefined;
      if (retry) server.deny = true;
      return Response.json(
        {
          error: { message: retry ? "Request timed out" : "Permission denied" },
        },
        { status: retry ? 400 : 403 },
      );
    }
    const content =
      provider.length === 1
        ? `<proposed_plan>\n${planText}\n</proposed_plan>`
        : "Finished.";
    const chunk = (delta, finish_reason) =>
      "data: " +
      JSON.stringify({
        id: "fixture",
        object: "chat.completion.chunk",
        model: "fixture",
        created: 1,
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    return new Response(
      chunk({ role: "assistant", content }, null) +
        chunk({}, "stop") +
        "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  t.after(async () => {
    await rt?.shutdown();
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(dir, { recursive: true, force: true });
  });
  async function post(name, input) {
    if (name === "me.get")
      return { member: { id: owner }, workspace: { id: workspace } };
    if (name === "agentRun.checkPreparedContext") {
      server.checks++;
      await server.atCheck?.();
      return {
        allowed: !server.deny && input.cursor.sequence === server.version,
      };
    }
    if (name === "context.assemble") {
      server.assembled.push(input);
      server.beforeAssembly?.(input);
      if (server.offline) throw new TypeError("Synthetic disconnect");
      if (server.revoked)
        throw new LocalError("forbidden", "Access revoked", 403);
      const sequence = server.version;
      const mode =
        input.cursor && input.cursor.sequence !== sequence
          ? "rebuild"
          : input.cursor && !input.requireFull
            ? "delta"
            : "full";
      const context = mode === "delta" ? "" : "Synthetic shared project";
      return {
        context,
        asOf,
        cursor: { sequence, asOf, receipt: `fixture_${sequence}`, accessId },
        composition: {
          mode,
          characters: context.length,
          coveredUntil: null,
          eventCount: 0,
          threadIds: context ? [source] : [],
          omitted: [],
          sensitive: true,
        },
        ...(!server.legacy && {
          unavailableAnswerIds: (input.replayAnswerIds ?? []).filter(
            (id) => id === server.missing,
          ),
        }),
      };
    }
    throw Error(name);
  }
  let scope;
  const reopen = async (changes = {}) => {
    await rt?.shutdown();
    rt = new Runtime();
    const identity = { ...bind, ...changes };
    scope = {
      expectedMemberId: identity.accountId,
      expectedWorkspaceId: identity.workspaceId,
    };
    await rt.parent(identity);
    rt.agents.cache = new ConversationCache(
      rt.projects.dir,
      identity.accountId,
      post,
      identity.workspaceId,
    );
    t.mock.method(rt.agents, "scheduleCacheRefresh", () => {});
    rt.agents.piConnection = async (_, model) => ({
      apiKey: "fixture",
      model: {
        id: model,
        name: "Fixture",
        api: "openai-completions",
        provider: "openai",
        baseUrl: "https://provider.invalid/v1",
        input: ["text"],
        reasoning: false,
        contextWindow: 120000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    });
  };
  await reopen();
  const agent = {
    harness,
    connectionId: rt.agents.connection(harness),
    model: "fixture",
    ...(harness === "work-system" && { aiModelId: modelId }),
  };
  const cmd = (name, body) =>
    rt.command(`local.agent.${name}`, { ...scope, ...body });
  const rows = async () =>
    harness === "work-system"
      ? provider
      : (await readFile(trace, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map(JSON.parse);
  async function done(ref, state = "completed") {
    for (let i = 0; i < 300; i++) {
      const run = rt.agents.store
        .runs(ref.threadId)
        .find((r) => r.id === ref.runId);
      if (run?.endedAt) {
        assert.equal(run.state, state, run.error ?? "Unexpected run state");
        return run;
      }
      await wait(20);
    }
    assert.fail("Timed out waiting for the synthetic turn");
  }
  const start = (options = {}) =>
    cmd("start", {
      ...agent,
      channelId,
      prompt: "Plan our project",
      ...options,
    });
  async function plan() {
    const ref = await start({ planMode: true, parentThreadId: randomUUID() });
    const first = await done(ref);
    const { plan } = await cmd("getPlan", ref);
    assert.ok(plan?.canReview);
    assert.equal(plan.text, planText);
    // Simulate a completed source sync. Its replay requires a server decision.
    rt.agents.store.db
      .prepare(
        "UPDATE run_delivery SET bound=1,done=1,last_state='completed' WHERE run_id=?",
      )
      .run(first.id);
    const review = {
      ...ref,
      itemId: plan.itemId,
      revision: plan.revision,
      requestId: randomUUID(),
      action: "implement",
    };
    return { ref, first, review, offset: (await rows()).length };
  }
  const retry = (run) =>
    cmd("retry", {
      threadId: run.threadId,
      runId: run.id,
      answerId: run.answerId,
      requestId: randomUUID(),
    });
  return {
    cmd,
    start,
    done,
    retry,
    agent,
    rows,
    plan,
    server,
    reopen,
    get store() {
      return rt.agents.store;
    },
  };
}

test("An edit opens a new private side with the current registration, including at a side root", async (t) => {
  const d = await fixture(t);
  const profile = {
    ...d.agent,
    prefix: "Synthetic",
    alias: "Agent",
    efforts: ["high"],
    permissionMode: "ask",
    actionApprovals: { posts: "ask" },
  };
  await d.cmd("registrations.get", {
    legacy: { agents: [profile], selected: null },
  });
  const first = await d.done(await d.start({ permissionMode: "full-access" }));
  const threadId = first.threadId;
  await d.done(
    await d.cmd("reply", {
      threadId,
      prompt: "Later discussion",
      permissionMode: "ask",
    }),
  );
  const edit = (run, prompt, options = {}) => ({
    threadId: run.threadId,
    promptId: run.promptId,
    requestId: randomUUID(),
    prompt,
    ...options,
  });
  const request = edit(first, "Edited question");
  const childRef = await d.cmd("editAndResend", request);
  assert.deepEqual(await d.cmd("editAndResend", request), childRef);
  const child = await d.done(childRef);
  assert.equal(child.settings.permissionMode, "ask");
  assert.equal(child.promptId, child.threadId);
  assert.equal(
    d.store.runs(threadId)[0].settings.permissionMode,
    "full-access",
  );
  const direct = await d.done(
    await d.cmd("startSide", {
      ...d.agent,
      channelId,
      parentAiThreadId: threadId,
      parentThreadId: threadId,
      prompt: "Ordinary side",
    }),
  );
  assert.equal(direct.settings.permissionMode, "ask");
  const explicit = await d.done(
    await d.cmd(
      "editAndResend",
      edit(child, "Explicit selection", { permissionMode: "full-access" }),
    ),
  );
  const nested = await d.done(
    await d.cmd("editAndResend", edit(explicit, "Nested question")),
  );
  assert.equal(nested.settings.permissionMode, "ask");
  assert.equal(
    d.store.thread(nested.threadId).side.parentAiThreadId,
    explicit.threadId,
  );
  assert.deepEqual(
    (await d.rows())
      .filter((r) => r.method === "turn/start")
      .map((r) => r.policy),
    ["never", "on-request", "on-request", "on-request", "never", "on-request"],
  );
  d.store.retries.checkpoints.hide(first.threadId, first.promptId);
  await assert.rejects(d.cmd("editAndResend", edit(first, "Deleted input")), {
    code: "prompt_unavailable",
  });
});

test("Only the matching agent supplies a grant. Legacy and removed registrations default to ask", async (t) => {
  const d = await fixture(t);
  const profile = {
    ...d.agent,
    prefix: "Synthetic",
    alias: "Agent",
    efforts: [],
  };
  const first = await d.done(await d.start({ permissionMode: "full-access" }));
  const edit = (options = {}) =>
    d.cmd("editAndResend", {
      threadId: first.threadId,
      promptId: first.promptId,
      requestId: randomUUID(),
      prompt: "Edited question",
      ...options,
    });
  assert.equal((await d.done(await edit())).settings.permissionMode, "ask");
  await d.cmd("registrations.get", {
    legacy: { agents: [profile], selected: null },
  });
  assert.equal((await d.done(await edit())).settings.permissionMode, "ask");
  const id = randomUUID();
  const grant = { ...profile, permissionMode: "full-access", aiModelId: id };
  d.store.db
    .prepare("UPDATE agent_registrations SET data=? WHERE id=1")
    .run(JSON.stringify({ agents: [profile, grant], selected: null }));
  assert.equal(registeredPermissionMode(d.store.db, grant), "full-access");
  for (const override of [
    { aiModelId: randomUUID() },
    { model: "other" },
    { connectionId: "other" },
    { harness: "claude" },
  ])
    assert.equal(
      registeredPermissionMode(d.store.db, { ...grant, ...override }),
      "ask",
    );
  d.store.db.prepare("UPDATE agent_registrations SET data=? WHERE id=1").run(
    JSON.stringify({
      agents: [{ ...profile, permissionMode: "full-access" }],
      selected: null,
    }),
  );
  assert.equal(
    (await d.done(await edit())).settings.permissionMode,
    "full-access",
  );
  assert.equal(
    (await d.done(await edit({ permissionMode: "ask" }))).settings
      .permissionMode,
    "ask",
  );
  await d.cmd("registrations.remove", d.agent);
  assert.equal((await d.done(await edit())).settings.permissionMode, "ask");
});

function assertFresh(rows, review, action) {
  const sent = rows.filter((r) => r.method === "turn/start");
  assert.equal(sent.length, 1);
  const wire = JSON.stringify(rows);
  assert.equal(count(wire, "Exact decision 137"), 1);
  assert.equal(count(wire, action), 1);
  assert.doesNotMatch(wire, /Superseded draft 390/);
  const current = sent[0].input.at(-1);
  const prompt = Array.isArray(current.content)
    ? current.content.map((c) => c.text).join("")
    : (current.text ?? current.content);
  if (current.role) assert.equal(current.role, "user");
  assert.ok(prompt.indexOf("<reviewed_plan>") >= 0);
  assert.ok(prompt.indexOf("</reviewed_plan>") < prompt.indexOf(action));
  assert.equal(count(prompt, "</reviewed_plan>"), 1);
  const payload = prompt.match(
    /<reviewed_plan>\n[^\n]+\n([^\n]+)\n<\/reviewed_plan>/,
  );
  assert.ok(payload);
  assert.deepEqual(JSON.parse(payload[1]), {
    itemId: review.itemId,
    revision: review.revision,
    text: planText,
  });
}

for (const mode of ["unchanged", "refuse", "continue", "pi"]) {
  test(`A review binds one exact item and version on ${mode}`, async (t) => {
    const d = await fixture(t, mode === "pi" ? "work-system" : "codex");
    const { ref, review, first, offset } = await d.plan();
    const feedback = "Revise just the introduction";
    const continuing = mode === "continue";
    if (continuing) Object.assign(review, { action: "continue", feedback });
    if (mode === "refuse" || continuing) process.env.WS_PLAN_MODE = "refuse";
    for (const change of [
      { revision: review.revision - 1 },
      { itemId: "draft" },
      { threadId: randomUUID() },
    ])
      await assert.rejects(
        d.cmd("reviewPlan", { ...review, ...change }),
        stale,
      );
    const [next, duplicate] = await Promise.all([
      d.cmd("reviewPlan", review),
      d.cmd("reviewPlan", review),
    ]);
    assert.deepEqual(next, duplicate);
    const run = await d.done(next);
    assert.ok(
      d.server.assembled.some((p) =>
        p.replayAnswerIds?.includes(first.answerId),
      ),
    );
    assert.equal(run.planMode, continuing);
    assert.equal(run.prompt, continuing ? feedback : implement);
    assert.deepEqual(await d.cmd("reviewPlan", review), next);
    await assert.rejects(
      d.cmd("reviewPlan", { ...review, requestId: randomUUID() }),
      stale,
    );
    await assert.rejects(
      d.cmd("reviewPlan", { ...review, feedback: "Other text" }),
      stale,
    );
    assert.equal(
      (await d.cmd("getPlan", ref)).plan.decision.nextRunId,
      next.runId,
    );
    const rows = (await d.rows()).slice(offset);
    if (mode === "unchanged") {
      assert.deepEqual(
        rows.map((r) => r.method),
        ["thread/resume", "turn/start"],
      );
      assert.equal(count(JSON.stringify(rows), implement), 1);
      assert.doesNotMatch(
        JSON.stringify(rows),
        /Exact decision 137|reviewed_plan/,
      );
    } else {
      if (mode !== "pi")
        assert.ok(rows.some((r) => r.method === "thread/start"));
      assertFresh(rows, review, run.prompt);
    }
    assert.equal(
      d.store.db
        .prepare("SELECT state FROM plan_dispatches WHERE next_run_id=?")
        .get(run.id).state,
      "sent",
    );
    assert.throws(() => d.store.plans.forDelivery(run, [first], true), stale);
    assert.throws(() => d.store.plans.dispatched(run), stale);
    assert.throws(() => d.store.plans.assertRetryable(run), stale);
    const data = d.store.db
      .prepare(
        "SELECT data FROM run_events WHERE run_id=? UNION ALL SELECT context AS data FROM run_inputs WHERE run_id=?",
      )
      .all(run.id, run.id);
    assert.doesNotMatch(JSON.stringify(data), /reviewed_plan/);
    assert.equal(d.store.runs(ref.threadId).length, 2);
  });
}

for (const loss of [
  "answer",
  "external",
  "authority",
  "disconnected",
  "legacy",
  "late denial",
  "superseded",
  "same revision",
  "revoked on recovery",
  "pi",
]) {
  test(`A discarded plan cannot dispatch or retry after ${loss}`, async (t) => {
    const d = await fixture(t, loss === "pi" ? "work-system" : "codex");
    const { first, review, ref, offset } = await d.plan();
    const server = d.server;
    if (loss === "answer" || loss === "pi") server.missing = first.answerId;
    if (loss === "external") server.version++;
    if (loss === "revoked on recovery") {
      process.env.WS_PLAN_MODE = "refuse";
      server.beforeAssembly = (input) => {
        if (input.requireFull) server.missing = first.answerId;
      };
    }
    if (loss === "authority") server.revoked = true;
    if (loss === "disconnected") server.offline = true;
    if (loss === "legacy") server.legacy = true;
    if (loss === "late denial") server.deny = true;
    if (loss === "superseded" || loss === "same revision") {
      server.atCheck = () => {
        server.atCheck = undefined;
        if (loss === "superseded")
          d.store.events.append(
            first,
            "notification",
            "item/completed",
            { item: { type: "plan", id: review.itemId, text: "New revision" } },
            { threadId: null },
          );
        else
          d.store.db
            .prepare(
              "UPDATE run_events SET data=json_set(data,'$.payload.item.text','Replaced') WHERE run_id=? AND seq=?",
            )
            .run(first.id, review.revision);
      };
    }
    const next = await d.cmd("reviewPlan", review);
    const failed = await d.done(next, "failed");
    if (loss === "superseded" || loss === "same revision") {
      assert.equal(server.atCheck, undefined);
      assert.match(failed.error, /plan is no longer available/);
    }
    const blocked = (await d.rows()).slice(offset);
    if (loss === "revoked on recovery") {
      assert.ok(blocked.some((row) => row.method === "thread/resume"));
      assert.ok(blocked.some((row) => row.method === "thread/start"));
      assert.equal(server.missing, first.answerId);
    }
    assert.ok(
      !blocked.some(
        (r) => r.method === "turn/start" || r.method === "thread/inject_items",
      ),
    );
    assert.equal(
      d.store.retries.checkpoints.redacted(first.threadId).has(failed.promptId),
      true,
    );
    assert.ok(!(await d.cmd("getPlan", ref)).plan?.decision);
    assert.equal(
      d.store.db
        .prepare("SELECT state FROM plan_dispatches WHERE next_run_id=?")
        .get(failed.id).state,
      "discarded",
    );
    Object.assign(server, {
      missing: null,
      revoked: false,
      offline: false,
      deny: false,
      legacy: false,
      version: 1,
    });
    await assert.rejects(d.retry(failed), stale);
    await assert.rejects(d.cmd("reviewPlan", review), stale);
    await assert.rejects(
      d.cmd("reviewPlan", { ...review, requestId: randomUUID() }),
      stale,
    );
    await d.reopen();
    await assert.rejects(d.retry(failed), stale);
    await assert.rejects(d.cmd("reviewPlan", review), stale);
    assert.equal(d.store.runs(ref.threadId).length, 2);
    assert.deepEqual((await d.rows()).slice(offset), blocked);
  });
}

test("A failed adapter cannot replay a consumed review, but an ordinary retry keeps its own policy", async (t) => {
  const d = await fixture(t);
  const { review, offset } = await d.plan();
  process.env.WS_PLAN_MODE = "fail";
  const next = await d.cmd("reviewPlan", review);
  const failed = await d.done(next, "failed");
  await assert.rejects(d.retry(failed), stale);
  await d.reopen();
  assert.deepEqual(await d.cmd("reviewPlan", review), next);
  await assert.rejects(d.retry(failed), stale);
  assert.equal(
    count(JSON.stringify((await d.rows()).slice(offset)), implement),
    1,
  );
  const ordinary = await d.done(
    await d.start({ permissionMode: "full-access", prompt: "Other request" }),
    "failed",
  );
  process.env.WS_PLAN_MODE = "";
  const retry = await d.done(await d.retry(ordinary));
  assert.equal(retry.settings.permissionMode, "full-access");
  assert.equal(retry.promptId, ordinary.promptId);
});

test("A sign-out during the final check cannot convert a review into a reusable grant on another account or site", async (t) => {
  const d = await fixture(t);
  const { review, ref, offset } = await d.plan();
  let entered, release;
  const waiting = new Promise((resolve) => {
    entered = resolve;
  });
  const proceed = new Promise((resolve) => {
    release = resolve;
  });
  d.server.atCheck = async () => {
    entered();
    await proceed;
  };
  const next = await d.cmd("reviewPlan", review);
  try {
    await Promise.race([
      waiting,
      wait(3000, null, { ref: false }).then(() =>
        assert.fail("No final check"),
      ),
    ]);
    await d.cmd("cacheClear", { redownload: false });
  } finally {
    release();
  }
  d.server.atCheck = undefined;
  const failed = await d.done(next, "interrupted");
  for (const identity of [
    { accountId: randomUUID() },
    { workspaceId: randomUUID() },
    { serverOrigin: "https://different.invalid" },
  ]) {
    await d.reopen(identity);
    await assert.rejects(d.cmd("getPlan", ref), { code: "not_found" });
    await assert.rejects(d.cmd("reviewPlan", review), stale);
    assert.equal(d.store.hasThread(ref.threadId), false);
  }
  await d.reopen();
  await assert.rejects(d.retry(failed), stale);
  await assert.rejects(d.cmd("reviewPlan", review), stale);
  assert.doesNotMatch(
    JSON.stringify((await d.rows()).slice(offset)),
    /Implement the approved plan|Exact decision 137/,
  );
});

test("A side cannot use the parent's review, thread tool allowance or earlier action settings", async (t) => {
  const d = await fixture(t);
  const profile = {
    ...d.agent,
    prefix: "This",
    alias: "Agent",
    efforts: [],
    permissionMode: "ask",
    actionApprovals: { posts: "always_allow" },
  };
  await d.cmd("registrations.get", {
    legacy: { agents: [profile], selected: null },
  });
  const { first, review } = await d.plan();
  assert.equal(first.settings.actionApprovals.posts, "always_allow");
  const db = d.store.db;
  db.prepare("INSERT INTO thread_allowed_plugin_tools VALUES(?,?,?)").run(
    first.threadId,
    "demo",
    "publish",
  );
  db.prepare(
    "UPDATE agent_registrations SET data=json_set(data,'$.agents[0].actionApprovals.posts','ask') WHERE id=1",
  ).run();
  const child = await d.done(
    await d.cmd("editAndResend", {
      threadId: first.threadId,
      promptId: first.promptId,
      prompt: "Ask about a different plan",
      requestId: randomUUID(),
    }),
  );
  assert.equal(child.settings.actionApprovals.posts, "ask");
  assert.equal(
    db
      .prepare("SELECT 1 FROM thread_allowed_plugin_tools WHERE thread_id=?")
      .get(child.threadId),
    undefined,
  );
  assert.equal(d.store.plans.reviewSource(child), undefined);
  await assert.rejects(
    d.cmd("reviewPlan", { ...review, threadId: child.threadId }),
    stale,
  );
  const accepted = await d.done(await d.cmd("reviewPlan", review));
  assert.equal(accepted.threadId, first.threadId);
  assert.equal(count(JSON.stringify(await d.rows()), implement), 1);
});

test("Pre-upgrade decisions and retries without their own review event cannot be dispatched again", async (t) => {
  const d = await fixture(t);
  const { review, ref } = await d.plan();
  process.env.WS_PLAN_MODE = "fail";
  const next = await d.cmd("reviewPlan", review);
  const failed = await d.done(next, "failed");
  const { db } = d.store;
  // Seed the seven-column review table and retry lineage recorded by an older device.
  db.exec("DROP TABLE plan_dispatches");
  const olderRetry = { ...failed, id: randomUUID() };
  d.store.saveRun(olderRetry);
  db.prepare("UPDATE run_delivery SET retired=1 WHERE run_id=?").run(failed.id);
  d.store.delivery.create(olderRetry, d.store.thread(ref.threadId));
  db.prepare("INSERT INTO run_retries VALUES(?,?,?)").run(
    failed.id,
    randomUUID(),
    olderRetry.id,
  );
  const before = await d.rows();
  await d.reopen();
  assert.deepEqual(await d.cmd("reviewPlan", review), next);
  assert.throws(() => d.store.plans.assertRetryable(failed), stale);
  await assert.rejects(d.retry(olderRetry), stale);
  d.store.db.prepare("DELETE FROM plan_reviews WHERE run_id=?").run(ref.runId);
  // Partial legacy data still has the historical review event.
  await assert.rejects(d.retry(olderRetry), stale);
  assert.deepEqual(await d.rows(), before);
});

test("Restart discards a recorded but unsent decision, including its bare implementation prompt", async (t) => {
  const d = await fixture(t);
  const { review, first, ref, offset } = await d.plan();
  const store = d.store;
  const thread = store.thread(ref.threadId);
  const input = { ...review, feedback: "" };
  const run = store.transaction(() => {
    store.plans.verify(input, first);
    const next = store.newRun(
      { ...thread, planMode: false },
      implement,
      false,
      { ...first.settings, planMode: false },
    );
    store.plans.record(input, next);
    return next;
  });
  assert.equal(store.plans.forDelivery(run, [first], false), undefined);
  await d.reopen();
  const interrupted = d.store.runs(ref.threadId).at(-1);
  assert.equal(interrupted.state, "interrupted");
  assert.equal(
    d.store.retries.checkpoints
      .redacted(ref.threadId)
      .has(interrupted.promptId),
    true,
  );
  await assert.rejects(d.retry(interrupted), stale);
  await assert.rejects(d.cmd("reviewPlan", review), stale);
  assert.throws(() => d.store.plans.forDelivery(run, [first], true), stale);
  assert.equal((await d.rows()).length, offset);
  d.store.deleteThread(ref.threadId);
  assert.equal(
    d.store.db.prepare("SELECT count(*) AS n FROM plan_dispatches").get().n,
    0,
  );
});

test("An incomplete replacement invalidates the last completed version, even with no text yet", async (t) => {
  const d = await fixture(t);
  const { review, first, offset } = await d.plan();
  const emit = (item, native) =>
    d.store.events.append(
      first,
      "notification",
      "item/started",
      { item },
      { threadId: null, ...native },
    );
  emit(
    { type: "plan", id: "child", text: "Subagent" },
    { parentItemId: "nested" },
  );
  assert.equal(d.store.plans.read(first, true).plan.itemId, review.itemId);
  emit({ type: "plan", id: "replacement" });
  assert.ok(!d.store.plans.read(first, true).plan?.canReview);
  await assert.rejects(d.cmd("reviewPlan", review), stale);
  assert.equal((await d.rows()).length, offset);
});

test("An oversized proposal cannot be partly restored on a fresh run", async (t) => {
  const d = await fixture(t);
  const { first, review, offset } = await d.plan();
  d.store.events.append(
    first,
    "notification",
    "item/completed",
    {
      item: {
        type: "plan",
        id: review.itemId,
        text: "Long proposal ".repeat(7000),
      },
    },
    { threadId: null },
  );
  const latest = d.store.plans.read(first, true).plan;
  process.env.WS_PLAN_MODE = "refuse";
  const next = await d.cmd("reviewPlan", {
    ...review,
    revision: latest.revision,
  });
  const failed = await d.done(next, "failed");
  await assert.rejects(d.retry(failed), stale);
  const tail = (await d.rows()).slice(offset);
  assert.ok(tail.some((row) => row.method === "thread/resume"));
  assert.ok(!tail.some((row) => row.method === "turn/start"));
});

for (const retry of [false, true]) {
  test(
    retry
      ? "Pi rechecks access after a failed first provider dispatch and stops on denial"
      : "Pi consumes a refused provider dispatch even after new permission is granted",
    async (t) => {
      const d = await fixture(t, "work-system");
      const { review, ref, offset, first } = await d.plan();
      d.server.refuseProvider = { retry };
      const checks = d.server.checks;
      const next = await d.cmd("reviewPlan", review);
      const failed = await d.done(next, "failed");
      assert.equal(failed.settings.permissionMode, "ask");
      assert.equal(d.server.refuseProvider, undefined);
      if (retry) assert.ok(d.server.checks >= checks + 2);
      assert.equal(
        d.store.db
          .prepare("SELECT state FROM plan_dispatches WHERE next_run_id=?")
          .get(failed.id).state,
        "sent",
      );
      assertFresh((await d.rows()).slice(offset), review, implement);
      await assert.rejects(d.retry(failed), stale);
      d.server.deny = false;
      await d.reopen();
      // The same account grants broader permission to the registered Agent later.
      const grant = {
        ...d.agent,
        prefix: "Synthetic",
        alias: "Agent",
        efforts: [],
        permissionMode: "full-access",
      };
      await d.cmd("registrations.get", {
        legacy: { agents: [grant], selected: null },
      });
      assert.equal(
        registeredPermissionMode(d.store.db, d.agent),
        "full-access",
      );
      assert.deepEqual(await d.cmd("reviewPlan", review), next);
      await assert.rejects(
        d.cmd("reviewPlan", { ...review, requestId: randomUUID() }),
        stale,
      );
      await assert.rejects(d.retry(failed), stale);
      assert.equal((await d.rows()).length, offset + 1);
      const child = await d.done(
        await d.cmd("editAndResend", {
          threadId: ref.threadId,
          promptId: first.promptId,
          requestId: randomUUID(),
          prompt: "Ask an independent question",
          planMode: false,
        }),
      );
      assert.equal(child.settings.permissionMode, "full-access");
      assert.equal(
        d.store.runs(ref.threadId).at(-1).settings.permissionMode,
        "ask",
      );
      assert.doesNotMatch(
        JSON.stringify((await d.rows()).at(-1)),
        /reviewed_plan|Implement the approved plan|Exact decision 137/,
      );
    },
  );
}
