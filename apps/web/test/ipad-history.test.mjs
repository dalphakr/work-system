import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  beginHistoryCheck,
  channelVisit,
  finishHistoryCheck,
  historyAccessOf,
  historyTargets,
  recheckChannelVisit,
} from "../src/history-access.ts";
import {
  current,
  duplicateFrame,
  fresh,
  restore,
  serialize,
} from "../src/layout.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  mode: "ipad",
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: "custom",
});
test.after(() => vite.close());
const { checkHistoryLocations } = await vite.ssrLoadModule(
  "/src/history-checks.ts",
);
const { hasLocalRuntime, hasProjectRuntime, LocalCommandError } =
  await vite.ssrLoadModule("/src/features/local/client.ts");
const { CommandError } = await vite.ssrLoadModule("/src/api.ts");

const session = {
  workspace: { id: randomUUID() },
  member: { id: randomUUID() },
};
const scope = {
  expectedWorkspaceId: session.workspace.id,
  expectedMemberId: session.member.id,
};
const at = (kind, data) => ({ kind, id: JSON.stringify(data) });

test("a background verdict belongs to one channel visit, never its copy, restored history or another login", () => {
  const room = { kind: "channel", id: randomUUID(), title: "Launch dates" };
  const state = fresh(room);
  const entry = current(state.frames[state.focus]);
  const account = session.member.id;
  const visit = channelVisit(state, account);
  assert.ok(visit);
  recheckChannelVisit(state, account, visit);
  const pending = state.historyAccess;
  assert.equal(historyAccessOf(pending, entry), undefined);
  assert.equal(historyAccessOf(pending, historyTargets(state)[0]), "checking");
  assert.equal(
    historyAccessOf(restore(serialize(state)).historyAccess, room),
    "checking",
  );
  duplicateFrame(state, state.focus);
  const copy = current(state.frames[state.focus]);
  assert.equal(historyAccessOf(pending, copy), "checking");
  recheckChannelVisit(state, account, visit);
  assert.equal(historyAccessOf(state.historyAccess, copy), "checking");
  finishHistoryCheck(state, state.historyAccess.epoch, [room], [false]);
  finishHistoryCheck(state, pending.epoch, [room], [true]);
  assert.equal(historyAccessOf(state.historyAccess, entry), "denied");
  assert.equal(entry.title, undefined);

  const other = fresh(room);
  recheckChannelVisit(other, randomUUID(), channelVisit(other, account));
  assert.equal(
    historyAccessOf(other.historyAccess, current(other.frames[other.focus])),
    "checking",
  );
  assert.equal(
    channelVisit(fresh({ ...room, replyId: randomUUID() }), account),
    undefined,
  );
});

async function check(targets, io) {
  const answers = new Map();
  await checkHistoryLocations(
    session,
    targets,
    new AbortController().signal,
    (checked, flags) =>
      checked.forEach((target, i) => {
        answers.set(target, flags[i]);
      }),
    {
      desktop: hasLocalRuntime,
      project: hasProjectRuntime,
      posts: async () => [],
      ...io,
    },
  );
  return targets.map((target) => answers.get(target));
}

test("iPad rechecks the current checkout once, then asks for project access without disclosing new paths", async () => {
  assert.equal(hasLocalRuntime(), false);
  assert.equal(hasProjectRuntime(), true);
  const projectId = randomUUID();
  const path = "draft/new.md";
  const repo = { ...at("ipad-repository", { projectId }), title: "Git · June" };
  const file = at("file", { projectId, path });
  const plugin = at("plugin", {
    source: "installed",
    entrypoint: "file",
    pluginId: "markdown",
    projectId,
    filePath: path,
    fileSource: "local",
  });
  const comparison = at("fileCompare", {
    projectId,
    path: "README.md",
    base: "a".repeat(40),
    head: "working",
  });
  const diff = at("project-change-diff", { projectId, path: "deleted.md" });
  const addresses = [repo, file, plugin, comparison, diff];
  const restored = restore(serialize(fresh(repo)));
  const [saved] = historyTargets(restored);
  assert.equal(saved.id, repo.id);
  assert.equal(historyAccessOf(restored.historyAccess, repo), "checking");
  let granted = true;
  let paths = [path, "README.md"];
  const calls = [];
  const io = {
    local: async (name, input) => {
      calls.push([name, input]);
      return { paths };
    },
    remote: async (name, input) => {
      if (name === "plugin.list") return { plugins: [{ id: "markdown" }] };
      assert.equal(name, "navigation.checkLocations");
      assert.deepEqual(input.locations, [{ kind: "project", id: projectId }]);
      return { readable: [granted] };
    },
  };
  assert.deepEqual(await check(addresses, io), [true, true, true, true, true]);
  assert.deepEqual(calls, [["local.files.listTree", { projectId, ...scope }]]);
  paths = [];
  assert.deepEqual(await check(addresses, io), [
    true,
    false,
    false,
    false,
    true,
  ]);
  paths = [path, "README.md"];
  granted = false;
  assert.deepEqual(await check(addresses, io), [
    false,
    false,
    false,
    false,
    false,
  ]);
  beginHistoryCheck(restored);
  finishHistoryCheck(
    restored,
    restored.historyAccess.epoch,
    [saved],
    await check([saved], io),
  );
  assert.equal(historyAccessOf(restored.historyAccess, repo), "denied");
  assert.ok(!serialize(restored).includes("Git · June"));
  assert.deepEqual(
    await check([plugin, comparison], {
      ...io,
      local: async () => {
        throw new LocalCommandError("wrong_account", "Account changed.");
      },
    }),
    [false, false],
  );
  assert.deepEqual(
    await check(
      [
        at("ipad-repository", { projectId: "bad" }),
        at("ipad-repository", { projectId, other: 1 }),
      ],
      io,
    ),
    [false, false],
  );
});

test("iPad Agent history requires the exact remote thread and reply even for an unsynced private draft", async () => {
  const id = randomUUID(),
    replyId = randomUUID(),
    unsynced = randomUUID();
  const calls = [];
  const io = {
    local: async (name) => {
      calls.push(name);
    },
    posts: async () => [
      { id: unsynced, state: "pending", visibility: "private" },
    ],
    remote: async (name, { locations }) => {
      assert.equal(name, "navigation.checkLocations");
      assert.deepEqual(locations, [
        { kind: "thread", id },
        { kind: "thread", id, replyId },
        { kind: "thread", id: unsynced },
      ]);
      return { readable: [true, false, false] };
    },
  };
  const targets = [
    { kind: "local-agent-thread", id },
    { kind: "local-agent-cached", id },
    { kind: "local-agent-thread", id, replyId },
    { kind: "local-agent-cached", id: unsynced },
    { kind: "local-agent-thread", id: unsynced },
    { kind: "local-agent-cached", id: "x".repeat(181) },
    at("project-change-diff", {
      threadId: id,
      runId: randomUUID(),
      answerId: randomUUID(),
    }),
    at("file", { attachmentId: randomUUID(), attachmentSource: "local" }),
    at("plugin-details", ["dev", "markdown"]),
  ];
  assert.deepEqual(await check(targets, io), [
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
  assert.deepEqual(calls, []);
});

test("an unapplied iPad table is available only through a journal scoped to a current database member", async () => {
  const rdb = session.workspace.id;
  const db = {
    id: rdb,
    name: "workspace",
    display_name: "Workspace",
    kind: "builtin",
    visibility: "private",
    status: "available",
    my_role: "member",
    can_write: true,
    require_review: false,
  };
  const atTime = "2026-12-03T05:15:00.000Z";
  const change = {
    id: "019d0010-6800-7000-8000-000000000010",
    targetId: "019d0010-6800-7000-8000-000000000011",
    version: 1,
    seq: 1,
    rdbId: rdb,
    recordedBy: session.member.id,
    recordedAgent: null,
    recordedAt: atTime,
    structureReadAt: atTime,
    op: "structure",
    targetKind: "table",
    schemaName: "sales",
    tableName: "drafts",
    name: "drafts",
    before: null,
    after: {
      name: "drafts",
      description: "",
      columns: [
        {
          name: "id",
          type: "integer",
          nullable: false,
          primaryKey: true,
          unique: false,
          defaultValue: "",
        },
      ],
    },
  };
  const table = at("database-table", ["workspace", "sales", "drafts"]);
  const calls = [];
  let visible = true;
  const io = {
    local: async (name, input) => {
      calls.push([name, input]);
      return { changes: [change] };
    },
    remote: async (name) => {
      if (name === "rdb.list") return { rdbs: visible ? [db] : [] };
      if (name === "table.describe")
        throw new CommandError("not_found", "Table not found.", 404);
      assert.fail(name);
    },
  };
  assert.deepEqual(await check([table], io), [true]);
  visible = false;
  assert.deepEqual(await check([table], io), [false]);
  assert.deepEqual(calls, [
    ["local.data.getChanges", { rdb, branch: "original", ...scope }],
  ]);
});
