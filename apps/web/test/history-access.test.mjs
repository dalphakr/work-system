import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { CommandError } from "../src/api.ts";
import { fileLoc } from "../src/features/local/file-navigation.ts";
import { applyStructureEvent } from "../src/features/structured-data/structure-events.ts";
import { fileUrl } from "../src/file-route.ts";
import {
  beginHistoryCheck,
  denyFrameLocation,
  failUnresolvedHistoryChecks,
  finishHistoryCheck,
  historyAccessChanged,
  historyAccessOf,
  historySteps,
  historyTargets,
  issueVisitAffected,
} from "../src/history-access.ts";
import { checkHistoryLocations } from "../src/history-checks.ts";
import {
  current,
  fresh,
  jump,
  navigate,
  openSidebar,
  restore,
  serialize,
  setFrameTitle,
} from "../src/layout.ts";

test("an incomplete access check only fails unresolved visits in its own epoch", () => {
  const readable = { kind: "thread", id: "readable" };
  const denied = { kind: "thread", id: "denied" };
  const unavailable = { kind: "thread", id: "unavailable", title: "Private" };
  const state = fresh(readable);
  navigate(state, state.focus, denied, { target: "new-tab" });
  navigate(state, state.focus, unavailable, { target: "new-tab" });
  beginHistoryCheck(state);
  const { epoch } = state.historyAccess;
  const locations = [readable, denied, unavailable];
  finishHistoryCheck(state, epoch, [readable, denied], [true, false]);
  failUnresolvedHistoryChecks(state, epoch, locations);
  assert.deepEqual(
    locations.map((loc) => historyAccessOf(state.historyAccess, loc)),
    [undefined, "denied", "failed"],
  );
  assert.ok(!serialize(state).includes("Private"));

  beginHistoryCheck(state);
  failUnresolvedHistoryChecks(state, epoch, locations);
  assert.equal(historyAccessOf(state.historyAccess, unavailable), "checking");
  finishHistoryCheck(state, epoch + 1, [unavailable], [true]);
  assert.equal(historyAccessOf(state.historyAccess, unavailable), undefined);
});

test("RDB removal hides both tabs, ignores earlier permission answers and rechecks the invited reader", async () => {
  const rdbId = "6aeac406-4a71-43fe-aa00-02881ea1328b";
  const sql = {
    kind: "database-sql-editor",
    id: '["workspace"]',
    title: "SQL · Workspace",
  };
  const table = {
    kind: "database-table",
    id: '["workspace","public","customers"]',
    title: "customers",
  };
  const state = fresh(table);
  navigate(state, state.focus, sql, { target: "new-tab" });
  const scope = ["rdb", "workspace-id", "reader-id"];
  const list = [...scope, "list"];
  const client = new QueryClient();
  const readable = { rdbs: [{ id: rdbId }] };
  const invitedList = Promise.withResolvers();
  let nextList = Promise.resolve(readable);
  await client.fetchQuery({ queryKey: list, queryFn: () => nextList });
  const target = new EventTarget();
  target.addEventListener(historyAccessChanged, () => beginHistoryCheck(state));
  beginHistoryCheck(state);
  const previous = state.historyAccess.epoch;
  const event = (type, payload) =>
    applyStructureEvent(
      { type, payload: { rdbId, ...payload } },
      client,
      scope[1],
      scope[2],
      target,
    );
  event("rdb.memberChanged", { memberId: "reader-id", role: null });
  assert.equal(state.historyAccess.epoch, previous);
  event("rdb.accessRevoked", {});
  assert.deepEqual(client.getQueryData(list), { rdbs: [] });
  const { epoch } = state.historyAccess;
  finishHistoryCheck(state, previous, [sql, table], [true, true]);
  for (const loc of [sql, table])
    assert.equal(historyAccessOf(state.historyAccess, loc), "checking");
  finishHistoryCheck(state, epoch, [sql, table], [false, false]);
  for (const loc of [sql, table]) {
    assert.equal(historyAccessOf(state.historyAccess, loc), "denied");
    assert.equal(
      serialize(state).includes(`"title":${JSON.stringify(loc.title)}`),
      false,
    );
  }
  event("rdb.memberChanged", { memberId: "other-member", role: "member" });
  assert.equal(state.historyAccess.epoch, epoch);
  nextList = invitedList.promise;
  const rechecked = new Promise((resolve) =>
    target.addEventListener(historyAccessChanged, resolve, { once: true }),
  );
  event("rdb.memberChanged", { memberId: "reader-id", role: "member" });
  for (const loc of [sql, table])
    assert.equal(historyAccessOf(state.historyAccess, loc), "denied");
  invitedList.resolve(readable);
  await rechecked;
  assert.deepEqual(client.getQueryData(list), readable);
  for (const loc of [sql, table])
    assert.equal(historyAccessOf(state.historyAccess, loc), "checking");
  finishHistoryCheck(state, epoch, [sql, table], [false, false]);
  finishHistoryCheck(state, epoch + 1, [sql, table], [true, true]);
  for (const loc of [sql, table])
    assert.equal(historyAccessOf(state.historyAccess, loc), undefined);
  client.clear();
});

test("restore and permission changes hide unreadable visits, closed frame metadata and back/forward destinations", () => {
  const secret = {
    kind: "thread",
    id: "secret",
    title: "Confidential plan",
    tabIcon: "git-merge",
  };
  const open = { kind: "channel", id: "public", title: "Readable" };
  const state = fresh(open);
  const frame = state.focus;
  navigate(state, frame, secret, { target: "current" });
  state.closed.push(structuredClone(state.frames[frame]));
  navigate(state, frame, { kind: "sent" }, { target: "current" });
  const saved = restore(serialize(state));
  const epoch = saved.historyAccess.epoch,
    targets = historyTargets(saved);
  assert.equal(historyAccessOf(saved.historyAccess, secret), "checking");
  assert.equal(serialize(saved).includes("Confidential plan"), false);
  assert.deepEqual(
    historySteps(saved.frames[frame], saved.historyAccess, -1),
    [],
  );
  finishHistoryCheck(
    saved,
    epoch,
    targets,
    targets.map((t) => t.id === "public"),
  );
  assert.equal(historyAccessOf(saved.historyAccess, open), undefined);
  assert.equal(historyAccessOf(saved.historyAccess, secret), "denied");
  assert.equal(saved.closed[0].entries.at(-1).title, undefined);
  assert.equal(saved.closed[0].entries.at(-1).tabIcon, undefined);
  assert.equal(
    saved.visits.some((v) => v.location.title === secret.title),
    false,
  );
  assert.deepEqual(
    historySteps(saved.frames[frame], saved.historyAccess, -1),
    [0],
  );
  jump(saved, frame, 1);
  assert.equal(current(saved.frames[frame]).kind, "sent");
  jump(saved, frame, 0);
  assert.deepEqual(
    historySteps(saved.frames[frame], saved.historyAccess, 1),
    [2],
  );
  beginHistoryCheck(saved);
  finishHistoryCheck(saved, epoch, [secret], [true]);
  setFrameTitle(saved, frame, open, "stale", undefined, epoch);
  denyFrameLocation(saved, frame, open, epoch);
  assert.equal(current(saved.frames[frame]).title, "Readable");
  assert.equal(historyAccessOf(saved.historyAccess, secret), "checking");
  finishHistoryCheck(saved, epoch + 1, [open, secret], [true, false]);
  denyFrameLocation(saved, frame, secret, epoch + 1);
  assert.equal(historyAccessOf(saved.historyAccess, open), undefined);
  denyFrameLocation(saved, frame, open, epoch + 1);
  finishHistoryCheck(saved, epoch + 1, [open], [true]);
  setFrameTitle(saved, frame, open, "old response", undefined, epoch + 1);
  assert.equal(historyAccessOf(saved.historyAccess, open), "denied");
  assert.equal(current(saved.frames[frame]).title, undefined);
});

const session = { workspace: { id: "ws" }, member: { id: "member" } };
const at = (kind, data) => ({ kind, id: JSON.stringify(data) });
test("only the current readable rename rewrites Table visits and restored tab history", () => {
  const past = at("database-table", ["workspace", "public", "people"]);
  const destination = at("database-table", ["workspace", "public", "persons"]);
  const state = fresh(past);
  state.visits.push({ frame: state.focus, location: { ...past }, time: 1 });
  navigate(state, state.focus, { kind: "sent" }, { target: "current" });
  state.closed.push(structuredClone(state.frames[state.focus]));
  beginHistoryCheck(state);
  const epoch = state.historyAccess.epoch;
  const [table] = historyTargets(state);
  const updates = new Map([[table, { location: destination }]]);
  finishHistoryCheck(state, epoch - 1, [table], [true], updates);
  assert.equal(state.frames[state.focus].entries[0].id, past.id);
  finishHistoryCheck(state, epoch, [table], [true], updates);
  assert.equal(state.frames[state.focus].entries[0].id, destination.id);
  assert.equal(state.closed[0].entries[0].id, destination.id);
  assert.ok(
    state.visits.some(({ location }) => location.id === destination.id),
  );
  assert.ok(!state.visits.some(({ location }) => location.id === past.id));
  assert.ok(
    historyTargets(restore(serialize(state))).some(
      ({ id }) => id === destination.id,
    ),
  );
});

const run = async (targets, io, signal = new AbortController().signal) => {
  const values = new Map();
  await checkHistoryLocations(
    session,
    targets,
    signal,
    (checked, readable) =>
      checked.forEach((t, i) => {
        values.set(t.id, readable[i]);
      }),
    io,
  );
  return values;
};
const remoteOnly = {
  desktop: () => false,
  local: () => assert.fail("unexpected sidecar call"),
  posts: async () => [],
};
test("file checks keep the commit and pull origin, omit display details and deduplicate anchors", async () => {
  const base = {
    projectId: "project",
    path: "design/doc.md",
    ref: "1".repeat(40),
  };
  const fromPull = {
    ...base,
    refOrigin: { kind: "pull", pullId: "private-pr" },
  };
  const targets = [
    at("file", { ...fromPull, line: 1 }),
    at("file", { ...fromPull, line: 3 }),
    at("file", { ...base, refOrigin: { kind: "project" } }),
    at("fileComments", { projectId: "project", path: "public.md" }),
    at("project-files", { projectId: "project", folder: "docs" }),
  ];
  let calls = 0;
  const values = await run(targets, {
    ...remoteOnly,
    remote: async (name, { locations }) => {
      ++calls;
      assert.equal(name, "navigation.checkLocations");
      assert.deepEqual(locations, [
        { kind: "file", ...fromPull },
        { kind: "file", ...base, refOrigin: { kind: "project" } },
        { kind: "fileComments", projectId: "project", path: "public.md" },
        { kind: "project-files", projectId: "project", path: "docs" },
      ]);
      return { readable: [false, true, true, true] };
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(
    targets.map((t) => values.get(t.id)),
    [false, false, true, true, true],
  );
});
test("a Deleted local Before is restored from the current clone with current member access", async () => {
  const projectId = "p",
    path = "removed.company",
    ref = "a".repeat(40);
  const current = at("file", {
    projectId,
    path,
    ref,
    refOrigin: { kind: "local-head" },
  });
  const stale = at("file", {
    projectId,
    path,
    ref: "b".repeat(40),
    refOrigin: { kind: "local-head" },
  });
  let granted = true;
  let role = "member";
  const io = {
    ...remoteOnly,
    desktop: () => true,
    local: async (name, input) => {
      if (name === "local.files.listTree") return { paths: [], headSha: ref };
      assert.equal(name, "local.files.info");
      assert.equal(input.ref, ref);
      assert.equal(input.path, path);
      return { regular: false };
    },
    remote: async (name) => {
      assert.equal(name, "projects.get");
      return {
        id: projectId,
        role,
        access: granted ? "granted" : "pending",
      };
    },
  };
  const rows = await run([current, stale], io);
  assert.equal(rows.get(current.id), true);
  assert.equal(rows.get(stale.id), false);
  const offDevice = await run([current], remoteOnly);
  assert.equal(offDevice.get(current.id), false);
  role = null;
  assert.equal((await run([current], io)).get(current.id), false);
  role = "member";
  granted = false;
  assert.equal((await run([current], io)).get(current.id), false);
});
test("unsynced Private, device attachments and working-tree paths stay on the original device", async () => {
  const localAttachment = crypto.randomUUID();
  const targets = [
    { kind: "local-agent-thread", id: "private-native" },
    { kind: "thread", id: "private-browser" },
    at("file", { attachmentId: localAttachment, attachmentSource: "local" }),
    at("file", { projectId: "p", path: "draft/note.md" }),
    at("project-files", { projectId: "p", folder: "draft" }),
    { kind: "project", id: "p" },
  ];
  const commands = [];
  const values = await run(targets, {
    desktop: () => true,
    posts: async () => [
      { id: "private-browser", state: "pending", visibility: "private" },
    ],
    local: async (name, input) => {
      commands.push(name);
      assert.equal(input.expectedMemberId, "member");
      assert.equal(input.expectedWorkspaceId, "ws");
      if (name === "local.agent.read")
        return {
          thread: { id: "private-native" },
          ownerId: "member",
          rootSynced: false,
        };
      if (name === "local.agent.attachment.get")
        return { id: localAttachment, ready: true };
      assert.equal(name, "local.files.listTree");
      return { paths: ["draft/note.md"] };
    },
    remote: async (name, { locations }) => {
      assert.equal(name, "navigation.checkLocations");
      assert.deepEqual(locations, [{ kind: "project", id: "p" }]);
      return { readable: [false] };
    },
  });
  assert.deepEqual(
    targets.map((t) => values.get(t.id)),
    [true, true, true, false, false, false],
  );
  assert.equal(commands.filter((c) => c === "local.files.listTree").length, 1);
});
test("malformed, interrupted, or incomplete server replies never reveal a stored title", async () => {
  const targets = [
    { kind: "project", id: "p" },
    { kind: "channel", id: "c" },
  ];
  for (const reply of [
    () => ({ readable: [true] }),
    () => {
      throw Error("offline");
    },
  ]) {
    assert.equal(
      (await run(targets, { ...remoteOnly, remote: reply })).size,
      0,
    );
  }
  const controller = new AbortController();
  await assert.rejects(
    run(
      targets,
      {
        ...remoteOnly,
        remote: async () => {
          controller.abort();
          return { readable: [true, true] };
        },
      },
      controller.signal,
    ),
    { name: "AbortError" },
  );
});

test("a hidden reply does not revoke its readable root or restore the reply title", async () => {
  const root = { kind: "thread", id: "root" };
  const reply = { ...root, replyId: "private-reply", title: "private reply" };
  const s = fresh(reply);
  s.closed.push({
    ...structuredClone(s.frames[s.focus]),
    entries: [{ ...root, scroll: 0 }],
    index: 0,
  });
  beginHistoryCheck(s);
  const targets = historyTargets(s);
  await checkHistoryLocations(
    session,
    targets,
    new AbortController().signal,
    (locations, readable) =>
      finishHistoryCheck(s, s.historyAccess.epoch, locations, readable),
    {
      ...remoteOnly,
      remote: async (_name, { locations }) => {
        assert.deepEqual(locations, [
          { ...root, replyId: reply.replyId },
          root,
        ]);
        return { readable: [false, true] };
      },
    },
  );
  assert.equal(historyAccessOf(s.historyAccess, root), undefined);
  assert.equal(historyAccessOf(s.historyAccess, reply), "denied");
  assert.equal(current(s.frames[s.focus]).title, undefined);
});

test("a restored search reply checks the original parent and the selected reply", async () => {
  const location = at("search-reply", { parentId: "parent", replyId: "reply" });
  const restored = restore(serialize(fresh(location)));
  const targets = historyTargets(restored);
  assert.deepEqual(targets, [location]);
  assert.equal(historyAccessOf(restored.historyAccess, location), "checking");
  const values = await run(targets, {
    ...remoteOnly,
    remote: async (name, input) => {
      assert.equal(name, "navigation.checkLocations");
      assert.deepEqual(input.locations, [
        { kind: "thread", id: "parent", replyId: "reply" },
      ]);
      return { readable: [false] };
    },
  });
  assert.equal(values.get(location.id), false);
});

test("a new posted selection can show a missing file only for the verified visit", async () => {
  const address = { projectId: "flow", path: "drafts/only-local.md", line: 12 };
  const file = at("file", address);
  const root = { kind: "thread", id: "post" };
  const clicked = {
    ...file,
    selectedFileMention: { threadId: root.id, ordinal: 0 },
  };
  const state = fresh(root),
    source = state.focus;
  navigate(state, source, clicked, { target: "split" });
  const frame = state.frames[state.focus];
  assert.equal(
    historyAccessOf(state.historyAccess, current(frame)),
    "checking",
  );
  let post = {
    id: root.id,
    deletedAt: null,
    agentPostKind: null,
    file_mentions: [{ ordinal: 0, ...address }],
  };
  const check = async () => {
    const epoch = state.historyAccess.epoch;
    await checkHistoryLocations(
      session,
      historyTargets(state),
      new AbortController().signal,
      (targets, values) => finishHistoryCheck(state, epoch, targets, values),
      {
        ...remoteOnly,
        remote: async (name, input) => {
          if (name === "thread.get") {
            assert.deepEqual(input, { threadId: root.id });
            return { thread: post };
          }
          assert.equal(name, "navigation.checkLocations");
          return {
            readable: input.locations.map(
              (location) => location.kind === "thread",
            ),
          };
        },
      },
    );
  };
  await check();
  assert.equal(historyAccessOf(state.historyAccess, current(frame)), undefined);
  assert.equal(historyAccessOf(state.historyAccess, file), "denied");
  assert.ok(state.visits.every((v) => !v.location.selectedFileMention));
  const saved = serialize(state);
  assert.equal(saved.includes("selectedFileMention"), false);
  assert.ok(
    historyTargets(restore(saved)).every((t) => !t.selectedFileMention),
  );
  post = {
    ...post,
    file_mentions: [
      { ordinal: 0, ...address, path: "published/only-local.md" },
    ],
  };
  beginHistoryCheck(state);
  await check();
  assert.equal(historyAccessOf(state.historyAccess, current(frame)), "denied");
  navigate(state, frame.id, { kind: "sent" }, { target: "current" });
  assert.equal(frame.entries[0].selectedFileMention, undefined);
  assert.deepEqual(historySteps(frame, state.historyAccess, -1), []);
});

test("a posted selection validates the exact stored tuple and never authorizes a pinned or Agent-derived file", async () => {
  const file = { projectId: "p", path: "a.md", line: 2 };
  const from = { threadId: "t", ordinal: 4 };
  const targets = [
    file,
    { ...file, line: 1 },
    { ...file, ref: "a".repeat(40) },
    { ...file, projectId: "other" },
  ].map((item) => ({ ...at("file", item), selectedFileMention: from }));
  for (const [deletedAt, agentPostKind, expected] of [
    [null, null, true],
    ["today", null, false],
    [null, "answer", false],
  ]) {
    let calls = 0;
    const result = await run(targets, {
      ...remoteOnly,
      remote: async (name) => {
        assert.equal(name, "thread.get");
        calls++;
        return {
          thread: {
            id: "t",
            deletedAt,
            agentPostKind,
            file_mentions: [{ ordinal: 4, ...file }],
          },
        };
      },
    });
    assert.deepEqual(
      targets.map((target) => result.get(target.id)),
      [expected, false, false, false],
    );
    assert.equal(calls, 1);
  }
});

test("an empty working-file discussion requires a current device file and readable server address", async () => {
  const file = { projectId: "p", path: "docs/new.md" };
  const local = at("fileComments", file);
  const remote = at("fileComments", { ...file, workingCopy: false });
  const pinned = at("fileComments", {
    ...file,
    ref: "b".repeat(40),
    refOrigin: { kind: "project" },
  });
  const published = at("fileComments", { ...file, path: "docs/deleted.md" });
  const checks = [];
  let authorized = true,
    present = true;
  const io = {
    ...remoteOnly,
    desktop: () => true,
    local: async (name, input) => {
      checks.push(name);
      assert.deepEqual(input, {
        ...file,
        expectedWorkspaceId: "ws",
        expectedMemberId: "member",
      });
      return { kind: present ? "file" : "missing", branch: "topic" };
    },
    remote: async (name, input) => {
      if (name === "navigation.checkLocations")
        return {
          readable: input.locations.map(
            (row) => row.path === "docs/deleted.md",
          ),
        };
      assert.equal(name, "fileChannel.get");
      assert.deepEqual(input, file);
      if (!authorized) throw new CommandError("not_found", "Not found.", 404);
      return {
        channelId: null,
        threadCount: 0,
        canPost: true,
        parents: [],
        anchors: [],
      };
    },
  };
  const targets = [local, remote, pinned, published];
  const read = await run(targets, io);
  assert.deepEqual(
    targets.map((t) => read.get(t.id)),
    [true, false, false, true],
  );
  assert.deepEqual(checks, ["local.files.pathInfo"]);
  present = false;
  assert.equal((await run([local], io)).get(local.id), false);
  present = true;
  authorized = false;
  assert.equal((await run([local], io)).get(local.id), false);
  assert.equal(checks.length, 2);
});

test("a GitHub outage in restored file history leaves local code and readable posts available", async () => {
  const projectId = crypto.randomUUID();
  const path = "qa-code-ledger.ts";
  const file = fileLoc(projectId, path);
  const otherFile = fileLoc(projectId, "qa-code-summary.py");
  const post = { kind: "thread", id: crypto.randomUUID() };
  const comments = at("fileComments", { projectId, path, workingCopy: true });
  const remoteFile = fileLoc(projectId, "remote-only.ts", {
    ref: "b".repeat(40),
    refOrigin: { kind: "project" },
  });
  const opened = fresh(post);
  navigate(opened, opened.focus, otherFile, { target: "new-tab" });
  navigate(opened, opened.focus, remoteFile, { target: "new-tab" });
  navigate(opened, opened.focus, file, { target: "new-tab" });
  navigate(opened, opened.focus, comments, { target: "drawer" });
  const url = fileUrl(file, "GIQ", "http://127.0.0.1:53920");
  assert.equal(url.pathname, "/projects/GIQ/files/qa-code-ledger.ts");
  assert.equal(url.search, "");
  const saved = serialize(opened);
  // A new native gateway port uses the same path and freshly checks saved visits.
  const portAfterRestart = new URL(url.pathname, "http://127.0.0.1:53921");
  assert.equal(portAfterRestart.search, "");
  const observed = async (allowed) => {
    const restored = restore(saved, fileLoc(projectId, path));
    const { epoch } = restored.historyAccess;
    const targets = historyTargets(restored);
    assert.ok(targets.some((target) => target.id === comments.id));
    await checkHistoryLocations(
      session,
      targets,
      new AbortController().signal,
      (checked, readable) =>
        finishHistoryCheck(restored, epoch, checked, readable),
      {
        ...remoteOnly,
        desktop: () => true,
        local: async (name, input) => {
          assert.equal(input.expectedMemberId, session.member.id);
          assert.equal(input.expectedWorkspaceId, session.workspace.id);
          if (name === "local.files.listTree")
            return { paths: [path, "qa-code-summary.py"] };
          assert.equal(name, "local.files.pathInfo");
          assert.equal(input.path, path);
          return { kind: "file", branch: "main" };
        },
        remote: async (name, input) => {
          if (name === "fileChannel.get") {
            assert.deepEqual(input, { projectId, path });
            if (!allowed)
              throw new CommandError("not_found", "Project not found.", 404);
            return {
              channelId: null,
              threadCount: 0,
              canPost: true,
              parents: [],
              anchors: [],
            };
          }
          assert.equal(name, "navigation.checkLocations");
          if (input.locations.some((location) => "projectId" in location))
            throw new CommandError("github_unreachable", "Offline", 502);
          return { readable: input.locations.map(() => allowed) };
        },
      },
    );
    failUnresolvedHistoryChecks(restored, epoch, targets);
    return [file, otherFile, post, comments, remoteFile].map((location) =>
      historyAccessOf(restored.historyAccess, location),
    );
  };
  assert.deepEqual(await observed(true), [
    undefined,
    undefined,
    undefined,
    undefined,
    "failed",
  ]);
  assert.deepEqual(await observed(false), [
    "denied",
    "denied",
    "denied",
    "denied",
    "failed",
  ]);
});

test("a local change opened from an issue keeps its original project and current device branch", async () => {
  const projectId = crypto.randomUUID(),
    threadId = crypto.randomUUID();
  const loc = at("project-change-diff", {
    projectId,
    threadId,
    path: "folder/change.md",
  });
  let branch = "feature",
    serverProject = projectId,
    final = true;
  const io = {
    ...remoteOnly,
    desktop: () => true,
    remote: async (name, input) => {
      if (name === "projects.issue.get")
        return { projectId: serverProject, threadId, branch: "feature" };
      assert.deepEqual(input.locations, [{ kind: "issue", id: threadId }]);
      return { readable: [final] };
    },
    local: async (name, input) => {
      assert.equal(name, "local.getStatus");
      assert.deepEqual(input, {
        projectId,
        expectedMemberId: "member",
        expectedWorkspaceId: "ws",
      });
      return { branch };
    },
  };
  assert.equal((await run([loc], io)).get(loc.id), true);
  branch = "another";
  assert.equal((await run([loc], io)).get(loc.id), false);
  branch = "feature";
  serverProject = crypto.randomUUID();
  assert.equal((await run([loc], io)).get(loc.id), false);
  serverProject = projectId;
  final = false;
  assert.equal((await run([loc], io)).get(loc.id), false);
});

test("restored schema and table visits recheck the readable database and current catalog", async () => {
  const database = {
    id: "3af3d89a-87e3-4914-9f2b-9e0ad2a54cc8",
    name: "workspace",
    display_name: "Workspace",
    kind: "builtin",
    visibility: "private",
    status: "available",
    my_role: "member",
    can_write: true,
    require_review: true,
  };
  const open = at("database-schema", ["workspace", "public"]);
  const internal = at("database-schema", ["workspace", "work_system_internal"]);
  const table = at("database-table", ["workspace", "public", "items"]);
  const absent = at("database-table", ["workspace", "public", "removed"]);
  const settings = { kind: "database-settings", id: "workspace" };
  assert.equal(
    historyAccessOf(
      restore(serialize(fresh(settings))).historyAccess,
      settings,
    ),
    "checking",
  );
  const targets = [open, internal, table, absent, settings];
  let member = true;
  let tableReads = 0;
  let schemaReads = 0;
  const io = {
    ...remoteOnly,
    remote: async (name, input) => {
      if (name === "rdb.list") return { rdbs: member ? [database] : [] };
      if (name === "table.describe") {
        tableReads++;
        assert.equal(input.rdb, database.id);
        assert.equal(input.schema, "public");
        if (input.table !== "items")
          throw new CommandError("not_found", "Table not found.", 404);
        return {
          schema: input.schema,
          name: input.table,
          kind: "table",
          description: null,
          columns: [],
          indexes: [],
          constraints: [],
          view_definition: null,
          linked_entities: [],
        };
      }
      assert.equal(name, "schema.list");
      assert.deepEqual(input, { rdb: database.id });
      schemaReads++;
      return { schemas: [{ name: "public", table_count: 1 }] };
    },
  };
  assert.equal(
    historyAccessOf(restore(serialize(fresh(open))).historyAccess, open),
    "checking",
  );
  assert.deepEqual(
    [...(await run(targets, io))],
    [
      [open.id, true],
      [internal.id, false],
      [table.id, true],
      [absent.id, false],
      [settings.id, true],
    ],
  );
  assert.equal(schemaReads, 1);
  assert.equal(tableReads, 2);
  const observed = [];
  const inspect = () =>
    checkHistoryLocations(
      session,
      [table],
      new AbortController().signal,
      () => {},
      io,
      (target, list, rdb, structure) =>
        observed.push([target.id, list.rdbs[0].id, rdb, structure.name]),
    );
  await inspect();
  assert.deepEqual(observed, [[table.id, database.id, database.id, "items"]]);
  member = false;
  await inspect();
  assert.equal(observed.length, 1);
  assert.deepEqual(
    [...(await run(targets, io))],
    [
      [open.id, false],
      [internal.id, false],
      [table.id, false],
      [absent.id, false],
      [settings.id, false],
    ],
  );
  assert.equal(schemaReads, 1);
  assert.equal(tableReads, 3);
});

test("after redesignation, restored History reopens the Issue and drops its device-only Diff", async () => {
  const db = {
    id: crypto.randomUUID(),
    name: "workspace",
    display_name: "Workspace",
    kind: "builtin",
    visibility: "public",
    status: "available",
    my_role: "member",
    can_write: true,
    require_review: true,
    member_count: 1,
    sql_setup_required: false,
  };
  const id = crypto.randomUUID();
  const retained = at("database-local-changes", [db.name, { threadId: id }]);
  const issue = { kind: "issue", id };
  const initial = fresh();
  const frame = initial.focus;
  navigate(initial, frame, issue, { target: "current" });
  navigate(initial, frame, retained, { target: "current" });
  navigate(initial, frame, { kind: "sent" }, { target: "current" });
  const serialized = serialize(initial);
  for (const isIssue of [false, true]) {
    const saved = restore(serialized);
    await checkHistoryLocations(
      session,
      historyTargets(saved),
      new AbortController().signal,
      (rows, readable) =>
        finishHistoryCheck(saved, saved.historyAccess.epoch, rows, readable),
      {
        desktop: () => true,
        posts: async () => [],
        local: async (name, input) => {
          assert.equal(name, "local.data.getChanges");
          assert.deepEqual(input, {
            rdb: db.id,
            branch: id,
            expectedMemberId: session.member.id,
            expectedWorkspaceId: session.workspace.id,
          });
          return { changes: [{ recordedBy: session.member.id }] };
        },
        remote: async (name, input) => {
          if (name === "rdb.list") return { rdbs: [db] };
          if (name === "rdb.get") return db;
          if (name === "thread.get") {
            assert.equal(input.threadId, id);
            return { thread: { id, deletedAt: null, isIssue } };
          }
          assert.equal(name, "navigation.checkLocations");
          return {
            readable: input.locations.map((loc) =>
              loc.kind === "issue" ? isIssue : true,
            ),
          };
        },
      },
    );
    const next = isIssue ? issue : retained;
    const stale = isIssue ? retained : issue;
    assert.equal(historyAccessOf(saved.historyAccess, stale), "denied");
    assert.equal(historyAccessOf(saved.historyAccess, next), undefined);
    const visits = saved.visits.filter(
      (v) => !historyAccessOf(saved.historyAccess, v.location),
    );
    assert.ok(
      visits.some(
        (v) => v.location.kind === next.kind && v.location.id === next.id,
      ),
    );
    assert.ok(
      !visits.some(
        (v) => v.location.kind === stale.kind && v.location.id === stale.id,
      ),
    );
    const selected = visits.find(
      (v) => v.location.kind === next.kind && v.location.id === next.id,
    );
    const selection = structuredClone(saved);
    openSidebar(selection, selected.location, false, "tab_per_item");
    assert.equal(current(selection.frames[selection.focus]).id, next.id);
    const step = historySteps(saved.frames[frame], saved.historyAccess, -1)[0];
    jump(saved, frame, step);
    assert.equal(current(saved.frames[frame]).id, next.id);
    assert.equal(current(saved.frames[frame]).kind, next.kind);
  }
});

test("designation updates recheck an Issue-key Diff even when there is no device-only visit", () => {
  const id = crypto.randomUUID();
  assert.ok(
    issueVisitAffected(
      at("database-local-changes", ["workspace", "FLOW-001"]),
      id,
    ),
  );
  assert.ok(issueVisitAffected({ kind: "issue", id }, id));
  assert.ok(
    issueVisitAffected(
      at("database-local-changes", ["workspace", { threadId: id }]),
      id,
    ),
  );
  assert.ok(
    !issueVisitAffected(
      at("database-local-changes", [
        "workspace",
        { threadId: crypto.randomUUID() },
      ]),
      id,
    ),
  );
  assert.ok(
    !issueVisitAffected(
      at("database-local-changes", ["workspace", "original"]),
      id,
    ),
  );
});

test("DP-10 / 11.9 rdb.accessRevoked immediately denies tabs of the revoked database before rdb.list resolves", () => {
  const revokedId = "77777777-4a71-43fe-aa00-02881ea1328b";
  const keptId = "88888888-4a71-43fe-aa00-02881ea1328b";
  const revokedTable = {
    kind: "database-table",
    id: JSON.stringify(["warehouse", "sales", "orders"]),
    title: "orders",
  };
  const revokedSchema = {
    kind: "database-schema",
    id: JSON.stringify(["warehouse", "sales"]),
    title: "sales",
  };
  const keptTable = {
    kind: "database-table",
    id: JSON.stringify(["workspace", "public", "customers"]),
    title: "customers",
  };
  const state = fresh(revokedTable);
  navigate(state, state.focus, revokedSchema, { target: "new-tab" });
  navigate(state, state.focus, keptTable, { target: "new-tab" });
  const scope = ["rdb", "workspace-id", "admin-id"];
  const listKey = [...scope, "list"];
  const client = new QueryClient();
  client.setQueryData(listKey, {
    rdbs: [
      { id: revokedId, name: "warehouse" },
      { id: keptId, name: "workspace" },
    ],
  });
  const target = new EventTarget();
  target.addEventListener(historyAccessChanged, (event) => {
    const revokedDatabase =
      event instanceof CustomEvent ? event.detail?.revokedDatabase : undefined;
    beginHistoryCheck(state, undefined, revokedDatabase);
  });
  applyStructureEvent(
    { type: "rdb.accessRevoked", payload: { rdbId: revokedId } },
    client,
    scope[1],
    scope[2],
    target,
  );
  assert.equal(historyAccessOf(state.historyAccess, revokedTable), "denied");
  assert.equal(historyAccessOf(state.historyAccess, revokedSchema), "denied");
  assert.equal(historyAccessOf(state.historyAccess, keptTable), "checking");
  assert.equal(serialize(state).includes('"title":"orders"'), false);
  assert.equal(serialize(state).includes('"title":"sales"'), false);
  client.clear();
});
