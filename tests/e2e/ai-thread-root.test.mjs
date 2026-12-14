import { fixtureConnection } from "../../apps/server/test/model-connection.fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { startReadHarness } from "../../apps/local/test/fixtures/run-data-reader.mjs";
import { makeRegistry } from "../../apps/server/src/commands.ts";
import { listenToCommands } from "../../apps/server/test/command-http.fixture.mjs";
import { signup } from "../../apps/server/test/directory-session.fixture.mjs";
import { openDatabase } from "../../packages/db/src/connection.ts";
import {
  members,
  models,
  workspaces,
} from "../../packages/db/src/schema/account.ts";
import {
  channelMembers,
  channels,
} from "../../packages/db/src/schema/conversations.ts";

const { eq } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

async function until(read, ready) {
  let last;
  for (let i = 0; i < 200; i++) {
    last = await read().catch((error) => {
      if (error.status === 404) return undefined;
      throw error;
    });
    if (ready(last)) return last;
    await delay(50);
  }
  assert.fail(`The expected state did not arrive (${JSON.stringify(last)})`);
}

test("04 2-5, 2-8, 2-9: the first Agent run owns the AI thread body", {
  timeout: 120_000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ai-root-"));
  const trace = join(dir, "trace.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_DATA_DIR: join(dir, "server"),
    WS_FIXTURE_TURN_TRACE: trace,
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const host = await openDatabase(join(dir, "server"), undefined, {
    release: "b".repeat(40),
  });
  const runtime = new Runtime();
  t.after(async () => {
    await runtime.shutdown();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const start = await startReadHarness(t, dir);
  const { db } = host;
  const workspaceId = randomUUID();
  const channelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "AI QA" });
  const a = await signup(host, "Writer", workspaceId, secret);
  const b = await signup(host, "Reader", workspaceId, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Local",
    ...(await fixtureConnection(join(dir, "server"))),
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    creatorId: a.id,
    type: "workspace",
    name: "General",
    visibility: "public",
  });
  await db.insert(channelMembers).values([
    { channelId, userId: a.id },
    { channelId, userId: b.id },
  ]);
  const registry = makeRegistry();
  const transport = await listenToCommands(t, db, registry, secret);
  const { invoke, origin } = transport;
  await runtime.parent({
    type: "bind",
    accountId: a.id,
    workspaceId,
    serverOrigin: origin,
    sessionCookie: a.state.headers.get("cookie"),
  });
  const context = {
    expectedWorkspaceId: workspaceId,
    expectedMemberId: a.id,
  };
  const read = (threadId) =>
    runtime.command("local.agent.read", { ...context, threadId });
  const get = (threadId, who = a) => invoke(who, "thread.get", { threadId });
  const open = async (prompt, input = {}, name) => {
    const { token } = await invoke(a, "auth.delegate", {
      agentId: runtime.agents.connection("codex"),
    });
    return start(runtime, channelId, null, "workspace", token, "QA Agent", {
      name,
      input: { ...context, ...input, prompt },
    }).catch(async (error) => {
      t.diagnostic(
        JSON.stringify({
          name,
          recentHarnessCalls: (await readFile(trace, "utf8").catch(() => ""))
            .trim()
            .split("\n")
            .filter(Boolean)
            .slice(-5)
            .map((line) => JSON.parse(line).method),
        }),
      );
      throw error;
    });
  };
  const body = async (threadId, expected) =>
    until(
      () => get(threadId),
      (row) => row?.thread.body === expected,
    );
  const finished = (threadId, state) =>
    until(
      () => read(threadId),
      (result) => result?.runs.at(-1)?.state === state,
    );
  const update = async (agent, text) => {
    const { tools } = await agent.rpc("tools/list");
    assert.ok(tools.some(({ name }) => name === "thread_update"));
    const result = await agent.rpc("tools/call", {
      name: "thread_update",
      arguments: { threadId: agent.threadId, body: text },
    });
    assert.ok(!result.isError, JSON.stringify(result.content));
  };

  const prompt = "Draft a thread about the December release.";
  const agent = await open(prompt);
  const first = await read(agent.threadId);
  assert.equal(first.thread.body, "");
  assert.equal(first.runs.length, 1);
  assert.equal(first.runs[0].prompt, prompt);
  assert.equal(first.runs[0].answer, "");
  const sameThread = await body(agent.threadId, "");
  assert.equal(sameThread.thread.isPrivate, true);
  const replies = await until(
    () => invoke(a, "thread.listReplies", { threadId: agent.threadId }),
    (value) => value?.threads?.length === 2,
  );
  assert.deepEqual(
    replies.threads.map((p) => [p.agentPostKind, p.body]),
    [
      ["prompt", prompt],
      ["answer", ""],
    ],
  );
  await assert.rejects(get(agent.threadId, b), { status: 404 });
  const traceLines = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const instructions = traceLines.find(
    (turn) => turn.method === "thread/start",
  )?.developerInstructions;
  assert.match(
    instructions,
    new RegExp(`thread_update with threadId ${agent.threadId}`),
  );
  assert.match(instructions, /put the draft in its body/);

  const search = await invoke(a, "search.threads", {
    query: "December release",
    channel: channelId,
  });
  assert.equal(
    search.results.find((row) => row.id === first.runs[0].promptId)?.parent
      ?.bodyPending,
    true,
  );
  const draft = "December release notes are ready for review.";
  const browserDriver = process.env.WORK_SYSTEM_QA_AI_ROOT_DRIVER;
  const publish = () =>
    invoke(a, "thread.publish", {
      threadId: agent.threadId,
      scope: "thread_only",
    });
  await assert.rejects(publish(), { status: 409 });
  if (browserDriver) {
    const { verifyAiRoot } = await import(browserDriver);
    await verifyAiRoot({
      origin,
      transport,
      registry,
      host,
      secret,
      runtime,
      a,
      b,
      channelId,
      threadId: agent.threadId,
      prompt,
      draft,
      write: () => update(agent, draft),
      finish: () => agent.finish(),
      finished: () => finished(agent.threadId, "completed"),
      publish,
    });
  } else {
    await update(agent, draft);
    await body(agent.threadId, draft);
    agent.finish();
    await finished(agent.threadId, "completed");
    await publish();
  }
  assert.equal((await get(agent.threadId, b)).thread.body, draft);
  assert.equal(
    (await invoke(b, "thread.listReplies", { threadId: agent.threadId }))
      .threads.length,
    0,
  );
  const own = "December release notes edited by Writer.";
  await invoke(a, "thread.update", { threadId: agent.threadId, body: own });
  const next = await open(
    "Continue the work.",
    { threadId: agent.threadId },
    "local.agent.reply",
  );
  // A public edit still uses the existing approval flow; a plain answer never replaces it.
  next.finish();
  await finished(agent.threadId, "completed");
  assert.equal((await get(agent.threadId, b)).thread.body, own);

  const readerThread = await invoke(b, "thread.create", {
    id: randomUUID(),
    channelId,
    body: "Reader's public thread",
  });
  const long = `First line ${"가😀".repeat(48)}\nsecond line stays private`;
  for (const state of ["completed", "failed", "interrupted"]) {
    const run = await open(long, { parentThreadId: readerThread.id });
    assert.equal((await read(run.threadId)).thread.body, "");
    if (state === "completed") run.finish();
    else if (state === "failed")
      await run.notify("turn/completed", {
        turn: {
          id: "turn",
          status: "failed",
          error: { message: "Fixture failure." },
        },
      });
    else
      await runtime.command("local.agent.stop", {
        ...context,
        threadId: run.threadId,
      });
    const local = await finished(run.threadId, state);
    const expected = [...long.split("\n")[0]].slice(0, 80).join("");
    assert.equal(local.thread.body, expected);
    await body(run.threadId, expected);
    assert.equal(local.runs[0].prompt, long);
  }

  const race = await open("This fallback must not overwrite the owner's edit.");
  await body(race.threadId, "");
  await invoke(a, "thread.update", {
    threadId: race.threadId,
    body: "Owner already wrote this.",
  });
  await invoke(a, "thread.publish", {
    threadId: race.threadId,
    scope: "thread_only",
  });
  race.finish();
  await finished(race.threadId, "completed");
  await until(
    () => read(race.threadId),
    (local) => local?.thread.body === "Owner already wrote this.",
  );
  assert.equal(
    (await get(race.threadId)).thread.body,
    "Owner already wrote this.",
  );

  const legacy = await open("Original prompt used as the root body.");
  await body(legacy.threadId, "");
  await invoke(a, "thread.syncPrivate", {
    id: legacy.threadId,
    channelId,
    body: "Legacy runtime saved answer",
    kind: "thread",
    revision: 2,
  });
  legacy.finish();
  await finished(legacy.threadId, "completed");
  await until(
    () => read(legacy.threadId),
    (local) => local?.thread.body === "Legacy runtime saved answer",
  );
  const continuation = await open(
    "Continue an older thread.",
    { threadId: legacy.threadId },
    "local.agent.reply",
  );
  continuation.finish();
  await finished(legacy.threadId, "completed");
  assert.equal(
    (await get(legacy.threadId)).thread.body,
    "Legacy runtime saved answer",
  );

  const edited = await open(
    "Please revise the older thread's body.",
    { threadId: legacy.threadId },
    "local.agent.reply",
  );
  const revised = "Updated by a later Agent run.";
  await update(edited, revised);
  edited.finish();
  await finished(legacy.threadId, "completed");
  assert.equal((await get(legacy.threadId)).thread.body, revised);
  assert.equal((await read(legacy.threadId)).thread.body, revised);
});
