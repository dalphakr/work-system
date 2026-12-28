import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { sendAgentPrompt } from "../src/features/local/composer.ts";

function setup(t) {
  for (const [name, value] of Object.entries({
    window: Object.assign(new EventTarget(), {
      workSystemLocal: {
        discovery: async () => ({
          baseUrl: "http://127.0.0.1:0",
          token: "fixture",
        }),
      },
    }),
    location: new URL("https://workspace.example.test"),
    localStorage: { getItem: () => null },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  return {
    connectionId: "device",
    harness: "codex",
    model: "test",
    alias: "Test",
    prefix: "Helper",
    efforts: ["high"],
  };
}

test("composer passes verified coverage unchanged and only falls back for an absent command", async (t) => {
  const registration = setup(t);
  const cursor = {
    sequence: 4,
    asOf: new Date().toISOString(),
    receipt: "opaque",
    accessId: randomUUID(),
  };
  const composition = {
    characters: 5,
    coveredUntil: null,
    eventCount: 0,
    threadIds: ["post"],
    summarizedThreadIds: ["post"],
    abridgedThreadIds: [],
    leftOutCount: 33,
    parts: { body: { asWritten: 0, summarized: 1 } },
    sharedOriginals: { included: 0 },
    mode: "full",
    sensitive: true,
    omitted: [],
  };
  const starts = [];
  let recoveries = 0;
  let assemblies = 0;
  let response;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const cmd = String(url).split("/api/commands/").at(-1);
    switch (cmd) {
      case "local.agent.registrations.get":
      case "local.agent.registrations.select":
        return Response.json({ agents: [registration], selected: null });
      case "auth.delegate":
        return Response.json({ token: "synthetic" });
      case "context.assemble":
        assemblies++;
        return response;
      case "thread.get":
        recoveries++;
        return Response.json({
          ancestors: [{ id: "root", body: `Purpose ${"x".repeat(120000)}` }],
          thread: { id: "post", body: "Chosen target" },
        });
      case "local.agent.start":
        starts.push(JSON.parse(options.body));
        return Response.json({ threadId: randomUUID(), runId: randomUUID() });
      default:
        throw new Error("Unexpected test command");
    }
  });
  const send = () =>
    sendAgentPrompt(
      { workspace: { id: "w", name: "Workspace" }, member: { id: "member" } },
      {
        ...registration,
        effort: "high",
        parentThreadId: "post",
        channelId: "channel",
        projectId: null,
        prompt: "Review",
      },
    );
  response = Response.json({ context: "hello", cursor, composition });
  await send();
  assert.equal(assemblies, 1);
  assert.equal(recoveries, 0);
  assert.deepEqual(starts[0].contextCursor, cursor);
  assert.deepEqual(starts[0].contextComposition, composition);
  response = Response.json(
    { error: { code: "not_found", message: "Thread not found." } },
    { status: 404 },
  );
  await assert.rejects(send(), { code: "not_found" });
  response = Response.json({
    context: "bad",
    cursor: { ...cursor, receipt: "<text>" },
  });
  await assert.rejects(send(), { code: "invalid_response" });
  assert.equal(recoveries, 0);
  assert.equal(starts.length, 1);
  response = Response.json(
    { error: { code: "not_found", message: "Command not found." } },
    { status: 404 },
  );
  await send();
  assert.equal(recoveries, 1);
  assert.ok(starts[1].context.length <= 100000);
  assert.match(starts[1].context, /Purpose[\s\S]*Chosen target/);
  assert.equal(starts[1].contextComposition.sensitive, true);
  assert.equal(starts[1].contextCursor, undefined);
});

test("a side is fixed before registration and a delayed delegation, with a private one-use handle", async (t) => {
  const registration = setup(t);
  const session = {
    workspace: { id: randomUUID(), name: "Test" },
    member: { id: randomUUID() },
  };
  const input = {
    connectionId: registration.connectionId,
    model: registration.model,
    effort: "high",
    parentAiThreadId: randomUUID(),
    parentThreadId: randomUUID(),
    projectId: null,
    channelId: randomUUID(),
    prompt: "Start the handover",
  };
  const calls = [];
  const handles = new Map();
  const parent = ["Completed before opening."];
  let prepare,
    wait,
    arrived,
    expired = false;
  const error = (code, message) =>
    Response.json({ error: { code, message } }, { status: 404 });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const name = String(url).split("/api/commands/").at(-1);
    const args = JSON.parse(options.body);
    calls.push({ name, args });
    if (name === "local.agent.prepareSide") {
      if (prepare) return prepare();
      const handle = randomUUID();
      handles.set(handle, [...parent]);
      return Response.json({ handle });
    }
    if (
      name === "local.agent.registrations.get" ||
      name === "local.agent.registrations.select"
    )
      return Response.json({ agents: [registration], selected: null });
    if (name === "auth.delegate") {
      arrived.resolve();
      await wait.promise;
      return Response.json({ token: "registered" });
    }
    if (name === "local.agent.startSide") {
      if (expired) return error("side_boundary_expired", "Expired.");
      return Response.json({ threadId: randomUUID(), runId: randomUUID() });
    }
    throw Error(name);
  });
  const begin = (signal) => {
    calls.length = 0;
    arrived = Promise.withResolvers();
    wait = Promise.withResolvers();
    return sendAgentPrompt(session, input, signal);
  };
  const sending = begin();
  await arrived.promise;
  assert.deepEqual(
    calls.map((x) => x.name),
    [
      "local.agent.prepareSide",
      "local.agent.registrations.get",
      "auth.delegate",
    ],
  );
  assert.deepEqual(calls[0].args, {
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
    parentAiThreadId: input.parentAiThreadId,
    threadId: input.parentAiThreadId,
    channelId: input.channelId,
  });
  parent.push("Later tool output.", "Later answer.");
  wait.resolve();
  const result = await sending;
  const start = calls.at(-1);
  assert.equal(start.name, "local.agent.startSide");
  assert.deepEqual(handles.get(start.args.sideHandle), [
    "Completed before opening.",
  ]);
  assert.equal(start.args.prompt, input.prompt);
  assert.ok(
    !JSON.stringify([input, calls.slice(0, -1), result]).includes(
      start.args.sideHandle,
    ),
  );
  assert.equal(start.args.expectedMemberId, session.member.id);
  assert.equal(start.args.expectedWorkspaceId, session.workspace.id);

  for (const reason of ["cancel", "sign-out", "switch"]) {
    const controller = new AbortController();
    const next = begin(controller.signal);
    await arrived.promise;
    if (reason === "cancel") controller.abort();
    if (reason === "sign-out")
      window.dispatchEvent(new Event("work-system:unauthenticated"));
    if (reason === "switch") session.member.id = randomUUID();
    wait.resolve();
    await assert.rejects(
      next,
      reason === "switch" ? { code: "wrong_account" } : { name: "AbortError" },
    );
    assert.ok(!calls.some((x) => x.name === "local.agent.startSide"));
  }
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(begin(stop.signal), { name: "AbortError" });
  assert.equal(calls.length, 0);

  for (const code of [
    "not_found",
    "wrong_account",
    "forbidden",
    "cancelled",
    "invalid_input",
  ]) {
    prepare = () => error(code, "Parent unavailable.");
    await assert.rejects(begin(), { code });
    assert.deepEqual(
      calls.map((x) => x.name),
      ["local.agent.prepareSide"],
    );
  }
  prepare = () => Response.json({ handle: "invalid" });
  await assert.rejects(begin());
  assert.equal(calls.length, 1);
  prepare = undefined;
  expired = true;
  const stale = begin();
  wait.resolve();
  await assert.rejects(stale, { code: "side_boundary_expired" });
  assert.equal(
    calls.filter((x) => x.name === "local.agent.startSide").length,
    1,
  );
  expired = false;
  prepare = () => error("not_found", "Unknown command or finished turn.");
  const legacy = begin();
  wait.resolve();
  await legacy;
  assert.equal(calls.at(-1).name, "local.agent.startSide");
  assert.ok(!("sideHandle" in calls.at(-1).args));
});

test("only an explicitly capable current device assembles a new ordinary online start", async (t) => {
  const agent = setup(t);
  const session = {
    workspace: { id: "workspace", name: "Workspace" },
    member: { id: "owner" },
  };
  let capability = 1,
    token = true,
    down = false,
    withdrawn = false;
  const starts = [],
    order = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const cmd = String(url).split("/api/commands/").at(-1);
    const input = JSON.parse(options.body);
    order.push(cmd);
    switch (cmd) {
      case "local.agent.registrations.get":
        assert.equal(input.expectedMemberId, "owner");
        assert.equal(input.expectedWorkspaceId, "workspace");
        return Response.json({
          agents: [agent],
          selected: null,
          deviceContextAssembly: capability,
        });
      case "local.agent.registrations.select":
        assert.equal(input.contextAssembly, undefined);
        return Response.json({ agents: [agent], selected: null });
      case "auth.delegate":
        return token
          ? Response.json({ token: "fixture" })
          : Response.json(
              { error: { code: "unavailable", message: "offline" } },
              { status: 503 },
            );
      case "context.assemble":
        return down
          ? Response.json(
              { error: { code: "unavailable", message: "offline" } },
              { status: 503 },
            )
          : Response.json({ context: "Legacy body" });
      case "local.agent.start":
        if (withdrawn)
          return Response.json(
            {
              error: {
                code: "not_found",
                message: "This conversation is unavailable.",
              },
            },
            { status: 404 },
          );
        starts.push(input);
        return Response.json({ threadId: randomUUID(), runId: randomUUID() });
      default:
        assert.fail(cmd);
    }
  });
  const send = (extra) =>
    sendAgentPrompt(session, {
      ...agent,
      effort: "high",
      parentThreadId: "post",
      channelId: "channel",
      projectId: null,
      prompt: "Use current facts",
      ...extra,
    });
  for (const parentThreadId of [null, "post"]) {
    order.length = 0;
    await send({ parentThreadId });
    assert.deepEqual(order, [
      "local.agent.registrations.get",
      "auth.delegate",
      "local.agent.registrations.select",
      "local.agent.start",
    ]);
    const request = starts.at(-1);
    assert.equal(request.contextAssembly, "device-v1");
    assert.equal(request.parentThreadId, parentThreadId);
    assert.equal(request.channelId, "channel");
    assert.equal(request.mcpToken, "fixture");
    for (const field of [
      "context",
      "contextLocation",
      "contextOffline",
      "contextCursor",
      "contextComposition",
      "deviceContextAssembly",
    ])
      assert.equal(Object.hasOwn(request, field), false, field);
  }
  withdrawn = true;
  order.length = 0;
  await assert.rejects(send({}), { status: 404, code: "not_found" });
  assert.equal(starts.length, 2);
  assert.equal(order.filter((name) => name === "local.agent.start").length, 1);
  assert.ok(!order.includes("context.assemble"));
  withdrawn = false;
  for (const version of [undefined, 0, 2, true, "1"]) {
    capability = version;
    await send({});
    assert.equal(starts.at(-1).contextAssembly, undefined);
    assert.equal(starts.at(-1).context, "Legacy body");
  }
  capability = 1;
  await send({ remoteThreadId: randomUUID() });
  assert.equal(starts.at(-1).contextAssembly, undefined);
  assert.equal(starts.at(-1).context, undefined);
  await send({ reviewTarget: { type: "uncommittedChanges" } });
  assert.equal(starts.at(-1).contextAssembly, undefined);
  assert.equal(starts.at(-1).context, "Legacy body");
  token = false;
  await send({});
  assert.equal(starts.at(-1).context, "Legacy body");
  assert.equal(starts.at(-1).contextAssembly, undefined);
  down = true;
  await send({});
  assert.equal(starts.at(-1).contextOffline, true);
  assert.equal(starts.at(-1).contextAssembly, undefined);
  assert.equal(starts.at(-1).mcpToken, undefined);
});
