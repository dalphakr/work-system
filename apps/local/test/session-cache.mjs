import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ConversationCache } from "../src/conversation-cache.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { hash } from "../src/projects.ts";
import { openRunMcp } from "../src/run-mcp.ts";
import { Runtime } from "../src/runtime.ts";
import {
  sideInjectionHistory,
  truncateHistoryForInjection,
} from "../src/side-conversation.ts";

async function until(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await wait(30);
  }
  assert.fail("Timed out waiting for condition");
}

function sendWsTextFrame(socket, text) {
  const payload = Buffer.from(text, "utf8");
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function createFakeWorkspaceServer() {
  const wsClients = new Set();
  const state = {
    workspaceId: "ws-1111",
    memberId: "mem-alice",
    authorized: true,
    sequence: 1,
    joinedIds: new Set(["ch-general", "ch-dm", "ch-self"]),
    revokedIds: new Set(),
    channels: new Map([
      [
        "ch-general",
        {
          id: "ch-general",
          name: "ops/alerts:prod",
          type: "workspace",
          project: null,
          parent_channel: null,
          status: "ready",
          updated_at: "2026-12-07T00:00:00.000Z",
        },
      ],
      [
        "ch-dm",
        {
          id: "ch-dm",
          name: "Bob Member",
          folder_name: "Bob Member",
          type: "dm",
          project: null,
          parent_channel: null,
          status: "ready",
          updated_at: "2026-12-07T00:00:00.000Z",
        },
      ],
      [
        "ch-self",
        {
          id: "ch-self",
          name: "Alice (you)",
          folder_name: "self",
          type: "self",
          project: null,
          parent_channel: null,
          status: "ready",
          updated_at: "2026-12-07T00:00:00.000Z",
        },
      ],
      [
        "ch-extra",
        {
          id: "ch-extra",
          name: "design-notes",
          type: "workspace",
          project: null,
          parent_channel: null,
          status: "ready",
          updated_at: "2026-12-07T00:00:00.000Z",
        },
      ],
    ]),
    contexts: new Map([
      [
        "ch-general",
        {
          summary: "Initial summary of ops/alerts.",
          coveredUntil: "2026-12-06T10:00:00.000Z",
          updatedAt: "2026-12-06T10:05:00.000Z",
          state: "ready",
        },
      ],
    ]),
    posts: new Map([
      [
        "ch-general",
        [
          {
            rootId: "th-1",
            post: {
              id: "th-1",
              parent_id: null,
              channel_id: "ch-general",
              author: "Alice",
              agent: null,
              ai_thread_id: null,
              posted_at: "2026-12-06T09:00:00.000Z",
              edited_at: null,
              visibility: "public",
              type: "thread",
              issue: null,
              shared_from: "orig-1",
              deleted: false,
              body: "Shared kickoff note",
            },
          },
        ],
      ],
      [
        "ch-extra",
        [
          {
            rootId: "th-extra-1",
            post: {
              id: "th-extra-1",
              parent_id: null,
              channel_id: "ch-extra",
              author: "Bob",
              agent: null,
              ai_thread_id: null,
              posted_at: "2026-12-06T09:30:00.000Z",
              edited_at: null,
              visibility: "public",
              type: "thread",
              issue: null,
              shared_from: null,
              deleted: false,
              body: "Extra channel post",
            },
          },
        ],
      ],
    ]),
    pendingChanges: {
      channels: [],
      contexts: [],
      upsertPosts: [],
      deletedPosts: [],
      sharedChanges: [],
    },
    exportHook: null,
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length
      ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
      : {};
    const name = req.url?.replace(/^\/api\/commands\//, "") ?? "";

    if (!state.authorized) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "unauthenticated", message: "Signed out." },
        }),
      );
      return;
    }

    const ok = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const err = (status, code, message) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code, message } }));
    };

    if (req.url === "/mcp") {
      if (body.method === "tools/list") {
        return ok({ jsonrpc: "2.0", id: body.id, result: { tools: [] } });
      }
      return ok({ jsonrpc: "2.0", id: body.id, result: {} });
    }

    if (name === "me.get") {
      return ok({
        member: { id: state.memberId },
        workspace: { id: state.workspaceId, name: "Demo" },
      });
    }
    if (name === "thread.listAgentRoots") {
      return ok({ threads: [] });
    }
    if (name === "channel.list") {
      const list = [...state.channels.values()]
        .filter((c) => c.type === "workspace" || c.type === "project")
        .filter((c) => !state.revokedIds.has(c.id))
        .filter((c) => !body.joinedOnly || state.joinedIds.has(c.id));
      return ok(list);
    }
    if (name === "dm.list") {
      const list = [...state.channels.values()].filter(
        (c) =>
          (c.type === "dm" || c.type === "self") && state.joinedIds.has(c.id),
      );
      return ok(list);
    }
    if (name === "cache.exportChannel") {
      const chId = body.channelId;
      if (state.revokedIds.has(chId) || !state.channels.has(chId)) {
        return err(404, "not_found", "Not found.");
      }
      if (state.exportHook) await state.exportHook(chId);
      const posts = state.posts.get(chId) ?? [];
      return ok({
        channel: state.channels.get(chId),
        context: state.contexts.get(chId) ?? null,
        posts,
        nextCursor: null,
        cursor: state.sequence,
      });
    }
    if (name === "cache.listChanges") {
      const requested = body.channelIds ?? [];
      const revokedChannelIds = requested.filter((id) =>
        state.revokedIds.has(id),
      );
      // Each poll reauthorizes every readable share. An omitted link
      // deliberately clears the corresponding cached source.
      const sharedChanges = state.pendingChanges.sharedChanges.splice(0);
      for (const channelId of requested) {
        for (const { post, rootId } of state.posts.get(channelId) ?? []) {
          const change = sharedChanges.find((item) => item.id === post.id);
          if (change) post.shared_from = change.sharedFrom;
          else if (post.shared_from && !state.revokedIds.has(channelId))
            sharedChanges.push({
              channelId,
              rootId,
              id: post.id,
              sharedFrom: post.shared_from,
            });
        }
      }
      const result = {
        cursor: state.sequence,
        revokedChannelIds,
        resyncChannelIds: [],
        channels: state.pendingChanges.channels.splice(0),
        contexts: state.pendingChanges.contexts.splice(0),
        upsertPosts: state.pendingChanges.upsertPosts.splice(0),
        deletedPosts: state.pendingChanges.deletedPosts.splice(0),
        sharedChanges,
      };
      return ok(result);
    }
    return err(404, "unknown_command", `Unknown command ${name}`);
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    // The device destroys its stream immediately after sending its close frame.
    socket.on("error", (error) => assert.equal(error.code, "ECONNRESET"));
    socket.resume();
    wsClients.add(socket);
    socket.on("close", () => wsClients.delete(socket));
    sendWsTextFrame(
      socket,
      JSON.stringify({
        sequence: state.sequence,
        type: "events.ready",
        payload: {},
      }),
    );
  });

  const emitEvent = (type, payload = {}) => {
    state.sequence++;
    const msg = JSON.stringify({ sequence: state.sequence, type, payload });
    for (const sock of wsClients) {
      if (!sock.destroyed) sendWsTextFrame(sock, msg);
    }
  };

  return { server, state, emitEvent, wsClients };
}

test("Runtime session cache follows 04 13-10~13-12: layout, README, chosen channels, realtime changes, revocation, clear, sign-out, and MCP tools", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "session-cache-rt-"));
  const oldDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;

  const { server, state, emitEvent, wsClients } = createFakeWorkspaceServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    for (const sock of wsClients) sock.destroy();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
    if (oldDataDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldDataDir;
  });

  await rt.parent({
    type: "bind",
    accountId: state.memberId,
    workspaceId: state.workspaceId,
    workspaceName: "Demo",
    serverOrigin: origin,
    sessionCookie: "ws_session=test-cookie",
  });

  const cache = rt.agents.cache;
  assert.ok(cache);
  assert.ok(
    cache.dir.endsWith(join("cache", state.workspaceId, state.memberId)),
    `expected cache/{ws}/{member} layout, got ${cache.dir}`,
  );

  // Wait for initial cache sync and realtime WebSocket connection
  await until(async () => {
    const folders = await readdir(cache.channelsDir).catch(() => []);
    return folders.length === 3 && wsClients.size > 0;
  });

  // 13-10: README.md and sanitized folder names (ops/alerts:prod -> ops-alerts-prod--ch-general, self--ch-self, Bob Member--ch-dm)
  const readme = await readFile(join(cache.dir, "README.md"), "utf8");
  assert.match(readme, /read-only/i);
  assert.match(readme, /\{channel-name\}--\{channel-id\}/);
  assert.match(readme, /threads\/\{root-thread-id\}\.jsonl/);

  const folders = (await readdir(cache.channelsDir)).sort();
  assert.deepEqual(folders, [
    "Bob Member--ch-dm",
    "ops-alerts-prod--ch-general",
    "self--ch-self",
  ]);

  const chDir = join(cache.channelsDir, "ops-alerts-prod--ch-general");
  const meta = JSON.parse(await readFile(join(chDir, "channel.json"), "utf8"));
  assert.equal(meta.id, "ch-general");
  assert.equal(meta.status, "ready");
  const contextMd = await readFile(join(chDir, "context.md"), "utf8");
  assert.match(contextMd, /Initial summary of ops\/alerts\./);
  assert.match(contextMd, /2026-12-06T10:00:00\.000Z/);

  const threadRaw = await readFile(
    join(chDir, "threads", "th-1.jsonl"),
    "utf8",
  );
  const parsedLine = JSON.parse(threadRaw.trim());
  assert.equal(Object.keys(parsedLine).at(-1), "body");
  assert.equal(parsedLine.shared_from, "orig-1");

  // 13-11: Choose channels (stored only on this device)
  const chosenRes = await rt.command("local.agent.cacheSetChosenChannels", {
    channelIds: ["ch-extra"],
  });
  assert.deepEqual(chosenRes.chosenChannelIds, ["ch-extra"]);
  assert.ok(
    (await readdir(cache.channelsDir)).includes("design-notes--ch-extra"),
    "chosen channel downloaded",
  );
  const statusAfterChoose = await rt.command("local.agent.cacheStatus", {});
  assert.deepEqual(statusAfterChoose.chosenChannelIds, ["ch-extra"]);
  assert.ok(statusAfterChoose.bytes > 0);

  // 13-12: Realtime update -> new post + channel rename + shared_from flip to null!
  state.channels.get("ch-general").name = "ops-renamed";
  state.pendingChanges.channels.push({ ...state.channels.get("ch-general") });
  state.pendingChanges.upsertPosts.push({
    rootId: "th-1",
    post: {
      id: "th-2",
      parent_id: "th-1",
      channel_id: "ch-general",
      author: "Bob",
      agent: null,
      ai_thread_id: null,
      posted_at: "2026-12-07T01:00:00.000Z",
      edited_at: null,
      visibility: "public",
      type: "thread",
      issue: null,
      shared_from: null,
      deleted: false,
      body: "Dashboard launches next Tuesday",
    },
  });
  state.pendingChanges.sharedChanges.push({
    channelId: "ch-general",
    rootId: "th-1",
    id: "th-1",
    sharedFrom: null,
  });
  emitEvent("thread.created", { channelId: "ch-general", threadId: "th-2" });

  await until(async () => {
    const names = await readdir(cache.channelsDir).catch(() => []);
    if (!names.includes("ops-renamed--ch-general")) return false;
    const raw = await readFile(
      join(
        cache.channelsDir,
        "ops-renamed--ch-general",
        "threads",
        "th-1.jsonl",
      ),
      "utf8",
    ).catch(() => "");
    return raw.includes("Dashboard launches next Tuesday");
  });

  const updatedLines = (
    await readFile(
      join(
        cache.channelsDir,
        "ops-renamed--ch-general",
        "threads",
        "th-1.jsonl",
      ),
      "utf8",
    )
  )
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(updatedLines.length, 2);
  assert.equal(
    updatedLines[0].shared_from,
    null,
    "shared_from updated to null",
  );
  assert.equal(updatedLines[1].body, "Dashboard launches next Tuesday");

  // 13-11 & 13-12: Revoking access to chosen channel deletes folder & drops from chosenChannelIds!
  state.revokedIds.add("ch-extra");
  emitEvent("projects.memberRemoved", { channelId: "ch-extra" });
  await until(async () => {
    const names = await readdir(cache.channelsDir).catch(() => []);
    return !names.includes("design-notes--ch-extra");
  });
  const statusAfterRevoke = await rt.command("local.agent.cacheStatus", {});
  assert.deepEqual(statusAfterRevoke.chosenChannelIds, []);

  // Real MCP tool check (context_get_location, cache_status, cache_set_chosen_channels, cache_clear)
  state.revokedIds.delete("ch-extra");
  const fakeThread = {
    id: randomUUID(),
    channelId: "ch-general",
    projectId: null,
    parentThreadId: null,
    connectionId: "conn-1",
    harness: "codex",
    model: null,
    cwd: dir,
    sessionId: null,
    imported: false,
    body: "test",
    createdAt: new Date().toISOString(),
  };
  const fakeRun = {
    id: randomUUID(),
    threadId: fakeThread.id,
    promptId: randomUUID(),
    answerId: randomUUID(),
    prompt: "hello",
    answer: "",
    summary: "",
    state: "running",
    error: null,
    endedAt: null,
    createdAt: new Date().toISOString(),
  };
  const actions = new IssueActions(
    rt.agents.store,
    fakeThread,
    fakeRun,
    rt.agents.actionAccess,
    () => {},
  );
  const { mcp, close: closeMcp } = await openRunMcp(
    { url: `${origin}/mcp`, token: "upstream-token" },
    actions,
  );
  t.after(() => {
    closeMcp();
    actions.close();
  });
  const mcpCall = async (method, params) => {
    const res = await fetch(mcp.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mcp.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return res.json();
  };
  const listed = await mcpCall("tools/list", {});
  const toolNames = listed.result.tools.map((tool) => tool.name);
  assert.ok(toolNames.includes("context_get_location"));
  assert.ok(toolNames.includes("cache_status"));
  assert.ok(toolNames.includes("cache_clear"));
  assert.ok(toolNames.includes("cache_set_chosen_channels"));

  const locRes = await mcpCall("tools/call", {
    name: "context_get_location",
    arguments: {},
  });
  const locJson = JSON.parse(locRes.result.content[0].text);
  assert.equal(locJson.sessionCache, cache.dir);

  const mcpSetChosen = await mcpCall("tools/call", {
    name: "cache_set_chosen_channels",
    arguments: { channelIds: ["ch-extra"] },
  });
  assert.deepEqual(
    JSON.parse(mcpSetChosen.result.content[0].text).chosenChannelIds,
    ["ch-extra"],
  );

  // Local settings and reads use the identity and folder grant of this registration.
  const fixtureEnv = {
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/side-harness.mjs", import.meta.url),
    ),
    WS_SIDE_PROJECTS: join(dir, "native-projects.json"),
    WS_SIDE_TRACE: join(dir, "harness.jsonl"),
  };
  const originalEnv = Object.entries(fixtureEnv).map(([key]) => [
    key,
    process.env[key],
  ]);
  Object.assign(process.env, fixtureEnv);
  t.after(() => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const device = async (name, args = {}, error) => {
    assert.ok(toolNames.includes(name), name);
    const { result } = await mcpCall("tools/call", { name, arguments: args });
    const value = JSON.parse(result.content[0].text);
    if (error) {
      assert.equal(value.error?.code, error, JSON.stringify(value));
      return;
    }
    assert.ok(!result.isError, JSON.stringify(value));
    return value;
  };
  const folder = join(dir, "chosen-workspace");
  await mkdir(folder);
  const { grantId } = await rt.parent({ type: "folder", path: folder });
  await device("workspace_folder_set", { grantId });
  await device("workspace_folder_set", { grantId }, "folder_grant_required");
  assert.equal((await device("workspace_folder_get")).custom, true);
  const harness = { harness: "codex" };
  const scan = await device("harness_scan", harness);
  assert.equal(scan.connections[0].state, "ready");
  assert.equal(scan.connections[0].account, undefined);
  assert.equal(
    (await device("harness_list_models", harness)).models[0].model,
    "fixture-model",
  );
  assert.ok((await device("harness_list_actions", harness)).actions.length);
  const registration = {
    ...harness,
    model: "fixture-model",
    prefix: "QA",
    alias: "Dev",
    efforts: ["high"],
  };
  await device("agent_update", registration, "not_registered");
  await device(
    "agent_add",
    { ...registration, permissionMode: "full-access" },
    "forbidden",
  );
  await device("agent_add", registration);
  const scope = {
    expectedMemberId: state.memberId,
    expectedWorkspaceId: state.workspaceId,
  };
  const [entry] = (await device("agent_list")).agents;
  await rt.command("local.agent.registrations.add", {
    ...scope,
    agent: {
      ...entry,
      permissionMode: "full-access",
      actionApprovals: { posts: "never" },
    },
  });
  await device("agent_update", { ...registration, alias: "Renamed" });
  const updated = (await device("agent_list")).agents[0];
  assert.equal(updated.alias, "Renamed");
  assert.equal(updated.permissionMode, "full-access");
  assert.equal(updated.actionApprovals.posts, "never");
  await device(
    "agent_update",
    { ...registration, actionApprovals: { posts: "always_allow" } },
    "forbidden",
  );
  await device("agent_remove", { ...harness, model: "fixture-model" });
  assert.equal((await device("agent_list")).agents.length, 0);
  await device("project_sync_run", { projectId: "workspace-folder" });
  assert.equal(
    (await device("project_sync_status", { projectId: "workspace-folder" }))
      .projectId,
    "workspace-folder",
  );
  rt.agents.store.saveThread(fakeThread, false);
  assert.equal(
    (await device("conversation_get", { threadId: fakeThread.id })).thread.body,
    "test",
  );
  assert.ok(
    (await device("conversation_sync_status", { threadId: fakeThread.id })).sync
      .state,
  );
  await device("conversation_get", { threadId: randomUUID() }, "not_found");
  await device(
    "conversation_get",
    { threadId: fakeThread.id, expectedMemberId: "other" },
    "invalid_input",
  );

  // 13-12: Clear cache deletes and immediately re-downloads (preserving chosen channels!)
  await rt.command("local.agent.cacheClear", {});
  await until(async () => {
    const names = await readdir(cache.channelsDir).catch(() => []);
    return names.includes("design-notes--ch-extra");
  });

  // 13-12: Sign out clears session cache without re-downloading
  await assert.rejects(
    rt.command("local.agent.cacheClear", {
      ...scope,
      expectedWorkspaceId: "another-workspace",
      redownload: false,
    }),
    { code: "wrong_account" },
  );
  await assert.rejects(
    rt.command("local.agent.cacheClear", {
      ...scope,
      expectedMemberId: "another-member",
      redownload: false,
    }),
    { code: "wrong_account" },
  );
  const peerFile = join(cache.dir, "..", "another-member", "README.md");
  await mkdir(join(peerFile, ".."), { recursive: true });
  await writeFile(peerFile, "peer cache");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writing = cache.serial(async () => {
    entered.resolve();
    await release.promise;
    await writeFile(join(cache.dir, "last-write.jsonl"), "pending write");
  });
  await entered.promise;
  const previousSockets = new Set(wsClients);
  const signedOut = rt.command("local.agent.cacheClear", {
    ...scope,
    redownload: false,
  });
  release.resolve();
  await writing;
  await signedOut;
  assert.equal(await stat(cache.dir).catch(() => null), null);
  await assert.rejects(cache.refresh(), { code: "session_closed" });
  assert.equal(await readFile(peerFile, "utf8"), "peer cache");

  // A failed server sign-out leaves a valid session. Restore its refresh and stream.
  await rt.command("local.agent.resumeCacheAfterFailedSignOut", scope);
  assert.equal(await readFile(join(cache.dir, "README.md"), "utf8"), readme);
  await until(() =>
    [...wsClients].some((socket) => !previousSockets.has(socket)),
  );
});

test("Legacy session-cache upgrade preserves data offline and cleans up legacy dir after online refresh", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "session-cache-upgrade-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const legacyDir = join(dir, "session-cache");
  await mkdir(legacyDir, { recursive: true });
  const threadId = randomUUID();
  const legacyMessage = {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: "Preserved offline message" }],
    metadata: {
      thread_id: threadId,
      parent_id: null,
      author: "owner",
      agent: null,
      posted_at: "2026-12-05T10:00:00.000Z",
      visibility: "private",
      kind: "thread",
    },
  };
  await writeFile(
    join(legacyDir, `${hash(threadId)}.jsonl`),
    `${JSON.stringify(legacyMessage)}\n`,
  );
  await writeFile(
    join(legacyDir, "roots.json"),
    JSON.stringify([
      {
        id: threadId,
        channelId: "ch-1",
        projectId: null,
        body: "Preserved offline message",
        createdAt: "2026-12-05T10:00:00.000Z",
      },
    ]),
  );

  let online = false;
  const cache = new ConversationCache(
    dir,
    "owner",
    async (name) => {
      if (!online) throw new TypeError("fetch failed");
      if (name === "me.get")
        return { member: { id: "owner" }, workspace: { id: "ws-up" } };
      if (name === "thread.listAgentRoots")
        return {
          threads: [
            {
              id: threadId,
              channelId: "ch-1",
              projectId: null,
              body: "Preserved offline message",
              createdAt: "2026-12-05T10:00:00.000Z",
            },
          ],
        };
      if (name === "channel.list") return [{ id: "ch-1" }];
      if (name === "dm.list") return [];
      if (name === "cache.exportChannel")
        return {
          channel: {
            id: "ch-1",
            name: "general",
            type: "workspace",
            project: null,
            parent_channel: null,
            status: "ready",
            updated_at: "2026-12-07T00:00:00.000Z",
          },
          context: null,
          posts: [
            {
              rootId: threadId,
              post: {
                id: threadId,
                parent_id: null,
                channel_id: "ch-1",
                author: "Owner",
                agent: null,
                ai_thread_id: threadId,
                posted_at: "2026-12-05T10:00:00.000Z",
                edited_at: null,
                visibility: "private",
                type: "thread",
                issue: null,
                shared_from: null,
                deleted: false,
                body: "Preserved offline message",
              },
            },
          ],
          nextCursor: null,
          cursor: 5,
        };
      throw Error(name);
    },
    "ws-up",
  );

  // Offline right after update: legacy history and roots are still readable (zero data loss!)
  const offlineHistory = await cache.history(threadId);
  assert.equal(offlineHistory.length, 1);
  assert.equal(offlineHistory[0].content[0].text, "Preserved offline message");
  assert.equal((await cache.roots()).length, 1);

  // Online refresh migrates to new structure and removes legacy dir
  online = true;
  await cache.refresh();
  assert.equal(
    await stat(legacyDir).catch(() => null),
    null,
    "legacy session-cache dir removed after migration",
  );
  const newPath = await cache.threadFilePath(threadId);
  assert.ok(
    newPath?.includes(
      join("cache", "ws-up", "owner", "channels", "general--ch-1", "threads"),
    ),
  );
  const migratedHistory = await cache.history(threadId);
  assert.equal(migratedHistory.length, 1);
  assert.equal(migratedHistory[0].content[0].text, "Preserved offline message");
});

test("04 13-13: history over 80,000 characters keeps recent messages and emits exact cache pointer notice", () => {
  const messages = Array.from({ length: 10 }, (_, idx) => ({
    type: "message",
    role: idx % 2 === 0 ? "user" : "assistant",
    content: [
      {
        type: idx % 2 === 0 ? "input_text" : "output_text",
        text: `msg-${idx}-${"x".repeat(15_000)}`,
      },
    ],
    metadata: {
      thread_id: `th_${idx}`,
      parent_id: idx === 0 ? null : "th_0",
      author: "Alice",
      agent: idx % 2 === 0 ? null : "Codex",
      posted_at: `2026-12-07T00:0${idx}:00.000Z`,
      visibility: "private",
      kind: idx % 2 === 0 ? "prompt" : "answer",
    },
  }));
  const filePath =
    "/app/cache/ws_1/mem_1/channels/general--ch_3/threads/th_01.jsonl";
  const result = truncateHistoryForInjection(
    messages,
    "th_20",
    filePath,
    80_000,
  );
  assert.equal(result.messages[0].metadata.thread_id, "th_0");
  assert.equal(result.messages.at(-1).metadata.thread_id, "th_9");
  assert.ok(result.omittedNotice.includes(filePath));
  assert.match(result.omittedNotice, /"ai_thread_id":"th_20".*through "th_9"/);
  assert.ok(
    JSON.stringify(result.messages).length + result.omittedNotice.length <=
      80000,
  );
});

test("04 13-13: side history shares the budget and keeps the parent fork limit in its notice", async () => {
  const part = (postId, length) => ({
    postId,
    role: "user",
    text: "x".repeat(length),
  });
  const parent = [part("first", 20_000), part("fork", 30_000)];
  const child = [part("reply", 70_000)];
  const result = await sideInjectionHistory(
    parent,
    child,
    "parent-ai",
    "child-ai",
    {
      threadFilePath: async (id) => `/cache/${id}.jsonl`,
    },
  );
  assert.match(
    result.parent[0].text,
    /parent-ai.jsonl.*through "fork".*Frozen parent/,
  );
  assert.ok(result.parent.some((m) => m.postId === "first"));
  assert.ok(result.parent.some((m) => m.postId === "fork"));
  assert.ok(result.child.some((m) => m.postId === "reply"));
  assert.ok(JSON.stringify(result).length <= 80000);
});

test("04 13-13: a single oversized post leaves its file pointer", () => {
  const result = truncateHistoryForInjection(
    [
      {
        metadata: { thread_id: "large" },
        content: [{ text: "x".repeat(80_001) }],
      },
    ],
    "ai",
    "/cache/root.jsonl",
  );
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].metadata.thread_id, "large");
  assert.ok(result.messages[0].content[0].text.length < 80000);
  assert.match(
    result.omittedNotice,
    /1 messages omitted or excerpted.*root.jsonl.*through "large"/,
  );
});

test("closed DMs without AI roots stay cached across reconnects until membership ends (04 13-11, 05 DM-08/17)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "direct-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { state } = createFakeWorkspaceServer();
  const joined = new Set(["pair", "group"]);
  let open = true;
  let offline = false;
  const refreshClient = () =>
    new ConversationCache(
      dir,
      "member",
      async (name, input) => {
        if (name === "me.get")
          return { member: { id: "member" }, workspace: { id: "workspace" } };
        if (name === "thread.listAgentRoots") return { threads: [] };
        if (name === "channel.list") return [];
        if (name === "dm.list")
          return open ? [...joined].map((id) => ({ id })) : [];
        if (name === "cache.listDirectChannels") {
          if (offline) throw new TypeError("network unavailable");
          return [...joined];
        }
        if (name === "cache.exportChannel") {
          const id = input.channelId;
          assert.ok(joined.has(id));
          const { post, rootId } = state.posts.get("ch-extra")[0];
          return {
            channel: {
              ...state.channels.get("ch-dm"),
              id,
              name: id,
              folder_name: id,
              type: id === "pair" ? "dm" : "group_dm",
            },
            context: null,
            posts: [
              {
                rootId,
                post: { ...post, channel_id: id, body: id + " message" },
              },
            ],
            nextCursor: null,
            cursor: 1,
          };
        }
        if (name === "cache.listChanges")
          return {
            ...state.pendingChanges,
            revokedChannelIds: [],
            resyncChannelIds: [],
            cursor: 1,
          };
        throw new Error(name);
      },
      "workspace",
    );

  let cache = refreshClient();
  const message = (id) =>
    readFile(
      join(cache.channelsDir, id + "--" + id, "threads", "th-extra-1.jsonl"),
      "utf8",
    );
  await cache.refresh();
  open = false;
  await cache.refresh();
  assert.match(await message("pair"), /pair message/);
  assert.match(await message("group"), /group message/);
  offline = true;
  await assert.rejects(cache.refresh(), /network unavailable/);
  assert.match(await message("group"), /group message/);
  offline = false;
  cache = refreshClient();
  await cache.refresh();
  assert.deepEqual(cache.automaticChannelIds().sort(), ["group", "pair"]);
  assert.match(await message("pair"), /pair message/);
  open = true;
  await cache.refresh();
  assert.equal((await message("pair")).trim().split("\n").length, 1);
  open = false;
  joined.delete("group");
  await cache.refresh();
  await assert.rejects(message("group"), { code: "ENOENT" });
  assert.match(await message("pair"), /pair message/);
  joined.clear();
  await cache.refresh();
  await assert.rejects(message("pair"), { code: "ENOENT" });
});
