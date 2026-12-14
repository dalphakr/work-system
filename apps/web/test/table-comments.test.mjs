import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import { applyStructureEvent } from "../src/features/structured-data/structure-events.ts";
import {
  finishHistoryCheck,
  historyAccessOf,
  historySteps,
  historyTargets,
} from "../src/history-access.ts";
import { checkHistoryLocations } from "../src/history-checks.ts";
import {
  current,
  fresh,
  navigate,
  restore,
  serialize,
  where,
} from "../src/layout.ts";
import {
  browserLocation,
  browserUrl,
  locationUrl,
} from "../src/location-url.ts";

const origin = "https://work.example.test";
const session = { workspace: { id: "ws" }, member: { id: "member" } };
const remoteOnly = {
  desktop: () => false,
  local: () => assert.fail("unexpected sidecar call"),
  posts: async () => [],
};

function withLocation(url, work) {
  const previous = globalThis.window;
  globalThis.window = {
    location: new URL(url, origin),
  };
  try {
    return work();
  } finally {
    globalThis.window = previous;
  }
}

test("table comments URL preserves 08 name encoding, reuse and disambiguation", async () => {
  const { readTableCommentsAddress, tableCommentsLocation, tableLocation } =
    await import("../src/features/structured-data/location.ts");
  for (const [rdb, schema, table] of [
    ["workspace", "public", "customers"],
    ["workspace", "sales", "Order items"],
    ["workspace", "a/b", "100% 매출"],
    ["workspace", ".", ".."],
    ["workspace", "public", "comments"],
    ["workspace", "public", "history"],
  ]) {
    const location = tableCommentsLocation(rdb, schema, table);
    assert.deepEqual(readTableCommentsAddress(location.id), [
      rdb,
      schema,
      table,
    ]);
    const href = withLocation("/", () => locationUrl(location).href);
    const tableHref = withLocation(
      "/",
      () => browserUrl(tableLocation(rdb, schema, table)).href,
    );
    assert.equal(href, `${tableHref}/comments`);
    const parsed = withLocation(href, () => browserLocation());
    assert.deepEqual(parsed, location);
    // The plain table URL with a table literally named "comments" stays a table.
    const plain = withLocation(tableHref, () => browserLocation());
    assert.deepEqual(plain, tableLocation(rdb, schema, table));
  }
  // Query parameters unsupported on Table comments are rejected.
  assert.equal(
    withLocation(
      "/data/workspace/schemas/public/tables/customers/comments?row=1",
      () => browserLocation(),
    ),
    undefined,
  );
  assert.equal(
    withLocation(
      "/data/workspace/schemas/public/tables/customers/comments?branch=PRA-001",
      () => browserLocation(),
    ),
    undefined,
  );
});

test("table comments History checks use read-only dataChannel.get, retain deleted-table channels and hide on revocation", async () => {
  const { tableCommentsLocation } = await import(
    "../src/features/structured-data/location.ts"
  );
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
  const emptyComments = {
    ...tableCommentsLocation("workspace", "public", "items"),
    title: "items | Comments",
    tabIcon: "message-circle",
  };
  const deletedWithChannel = {
    ...tableCommentsLocation("workspace", "public", "archived_items"),
    title: "archived_items | Comments",
    tabIcon: "message-circle",
  };
  const missingTable = tableCommentsLocation("workspace", "public", "absent");
  const overlong = tableCommentsLocation("workspace", "public", "x".repeat(64));

  const state = fresh({ kind: "sent" });
  const frame = state.focus;
  navigate(state, frame, emptyComments, { target: "current" });
  navigate(state, frame, deletedWithChannel, { target: "current" });
  navigate(state, frame, { kind: "sent" }, { target: "current" });
  const saved = restore(serialize(state));
  assert.equal(serialize(saved).includes("items | Comments"), false);
  assert.equal(historyAccessOf(saved.historyAccess, emptyComments), "checking");
  assert.deepEqual(
    historySteps(saved.frames[frame], saved.historyAccess, -1),
    [0],
  );

  let readable = true;
  const commands = [];
  const io = {
    ...remoteOnly,
    remote: async (name, input) => {
      commands.push({ name, input });
      if (name === "rdb.list") return { rdbs: readable ? [database] : [] };
      assert.equal(name, "dataChannel.get");
      if (input.table === "absent")
        throw new CommandError("not_found", "Table not found.", 404);
      return {
        channelId: input.table === "archived_items" ? "dt-deleted-1" : null,
        canPost: true,
        threadCount: input.table === "archived_items" ? 1 : 0,
        parents: [],
      };
    },
  };

  const targets = [emptyComments, deletedWithChannel, missingTable, overlong];
  const results = new Map();
  await checkHistoryLocations(
    session,
    targets,
    new AbortController().signal,
    (checked, flags) => {
      checked.forEach((row, index) => {
        results.set(row.id, flags[index]);
      });
    },
    io,
  );
  assert.deepEqual(
    targets.map((row) => results.get(row.id)),
    [true, true, false, false],
  );
  assert.ok(commands.every((call) => call.name !== "dataChannel.ensure"));
  assert.ok(commands.every((call) => call.name !== "table.describe"));

  // Apply results to restored layout, then simulate access revocation.
  const epoch = saved.historyAccess.epoch;
  const restoredTargets = historyTargets(saved);
  await checkHistoryLocations(
    session,
    restoredTargets,
    new AbortController().signal,
    (checked, flags) => finishHistoryCheck(saved, epoch, checked, flags),
    io,
  );
  assert.equal(historyAccessOf(saved.historyAccess, emptyComments), undefined);
  assert.deepEqual(
    historySteps(saved.frames[frame], saved.historyAccess, -1),
    [2, 1, 0],
  );

  readable = false;
  const revoked = restore(serialize(saved));
  const revokedEpoch = revoked.historyAccess.epoch;
  await checkHistoryLocations(
    session,
    historyTargets(revoked),
    new AbortController().signal,
    (checked, flags) =>
      finishHistoryCheck(revoked, revokedEpoch, checked, flags),
    io,
  );
  assert.equal(historyAccessOf(revoked.historyAccess, emptyComments), "denied");
  assert.equal(
    historyAccessOf(revoked.historyAccess, deletedWithChannel),
    "denied",
  );
  assert.equal(revoked.frames[frame].entries[1].title, undefined);
  assert.equal(revoked.frames[frame].entries[2].title, undefined);
  assert.deepEqual(
    historySteps(revoked.frames[frame], revoked.historyAccess, -1),
    [0],
  );
});

test("opening Table comments as a Drawer attaches to the Table frame and expands when opened from a Drawer", async () => {
  const { tableCommentsLocation, tableLocation } = await import(
    "../src/features/structured-data/location.ts"
  );
  const table = tableLocation("workspace", "public", "customers");
  const comments = tableCommentsLocation("workspace", "public", "customers");
  const state = fresh(table);
  const tableFrame = state.focus;
  navigate(state, tableFrame, comments, { target: "drawer" });
  const drawerId = state.drawers[tableFrame];
  assert.ok(drawerId);
  assert.equal(where(state, drawerId), "drawer");
  assert.deepEqual(current(state.frames[drawerId]), {
    ...comments,
    scroll: 0,
  });

  // Opening a Table in a Drawer and then clicking Comments expands the Table and attaches Comments.
  const nested = fresh({ kind: "sent" });
  navigate(nested, nested.focus, table, { target: "drawer" });
  const nestedTableFrame = nested.focus;
  assert.equal(where(nested, nestedTableFrame), "drawer");
  navigate(nested, nestedTableFrame, comments, { target: "drawer" });
  assert.equal(where(nested, nestedTableFrame), "mainSplitRight");
  const expandedDrawer = nested.drawers[nestedTableFrame];
  assert.ok(expandedDrawer);
  assert.equal(where(nested, expandedDrawer), "drawer");
  assert.deepEqual(current(nested.frames[expandedDrawer]), {
    ...comments,
    scroll: 0,
  });
});

test("schemaChanged structure event invalidates table data-channel queries", () => {
  const invalidated = [];
  const rdbId = "3af3d89a-87e3-4914-9f2b-9e0ad2a54cc8";
  const target = new EventTarget();
  applyStructureEvent(
    { type: "rdb.schemaChanged", payload: { rdbId } },
    {
      invalidateQueries: ({ queryKey }) => {
        invalidated.push(queryKey);
        return Promise.resolve();
      },
    },
    "ws",
    "member",
    target,
  );
  assert.ok(
    invalidated.some(
      (key) =>
        JSON.stringify(key) ===
        JSON.stringify(["rdb", "ws", "member", "data-channel", rdbId]),
    ),
  );
});

test("table comments draft stays mounted across channel creation and clears on revocation or scope change", async () => {
  const {
    clearTableChannelStoredDraft,
    nextTableSubmissionId,
    shouldClearTableDraft,
    shouldKeepTableDraftComposer,
    tableDataChannelEventAction,
  } = await import("../src/features/structured-data/table-comments-draft.ts");

  // Empty table before first post always uses the draft composer.
  assert.equal(
    shouldKeepTableDraftComposer({
      channelId: null,
      body: "",
      isPrivate: false,
      uploadsBusy: false,
      sending: false,
    }),
    true,
  );
  // Once B creates the channel, A keeps the draft composer while holding text, private choice, upload, or in-flight send.
  assert.equal(
    shouldKeepTableDraftComposer({
      channelId: "dt-1",
      body: "Draft from A",
      isPrivate: false,
      uploadsBusy: false,
      sending: false,
    }),
    true,
  );
  assert.equal(
    shouldKeepTableDraftComposer({
      channelId: "dt-1",
      body: "",
      isPrivate: true,
      uploadsBusy: false,
      sending: false,
    }),
    true,
  );
  assert.equal(
    shouldKeepTableDraftComposer({
      channelId: "dt-1",
      body: "",
      isPrivate: false,
      uploadsBusy: true,
      sending: false,
    }),
    true,
  );
  assert.equal(
    shouldKeepTableDraftComposer({
      channelId: "dt-1",
      body: "",
      isPrivate: false,
      uploadsBusy: false,
      sending: true,
    }),
    true,
  );
  // Once sent (or untouched when B creates the channel), hand off to Timeline's PostComposer.
  assert.equal(
    shouldKeepTableDraftComposer({
      channelId: "dt-1",
      body: "",
      isPrivate: false,
      uploadsBusy: false,
      sending: false,
    }),
    false,
  );

  // Revocation, leaving public RDB (canPost=false), or RDB identity change clears draft state.
  assert.equal(
    shouldClearTableDraft({
      denied: false,
      canPost: true,
      knownRdbId: "rdb-1",
      currentRdbId: "rdb-1",
    }),
    false,
  );
  assert.equal(
    shouldClearTableDraft({
      denied: true,
      canPost: true,
      knownRdbId: "rdb-1",
      currentRdbId: "rdb-1",
    }),
    true,
  );
  assert.equal(
    shouldClearTableDraft({
      denied: false,
      canPost: false,
      knownRdbId: "rdb-1",
      currentRdbId: "rdb-1",
    }),
    true,
  );
  assert.equal(
    shouldClearTableDraft({
      denied: false,
      canPost: true,
      knownRdbId: "rdb-1",
      currentRdbId: "rdb-2",
    }),
    true,
  );

  // Stored channel drafts are cleared only for the revoked member+workspace+channel.
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const ownerSession = { workspace: { id: "ws-1" }, member: { id: "m-1" } };
  const otherMember = { workspace: { id: "ws-1" }, member: { id: "m-2" } };
  const targetKey = JSON.stringify([
    "draft",
    JSON.stringify(["ws-1", "m-1"]),
    "dt-1",
    undefined,
  ]);
  const otherTableKey = JSON.stringify([
    "draft",
    JSON.stringify(["ws-1", "m-1"]),
    "dt-2",
    undefined,
  ]);
  const otherMemberKey = JSON.stringify([
    "draft",
    JSON.stringify(["ws-1", "m-2"]),
    "dt-1",
    undefined,
  ]);
  storage.setItem(targetKey, "owner draft");
  storage.setItem(`${targetKey}:uploads`, '{"file-id":"device"}');
  storage.setItem(`${otherMemberKey}:uploads`, '{"second-id":"device"}');
  storage.setItem(
    `${targetKey}:file-mentions`,
    '{"body":"owner draft","mentions":[]}',
  );
  storage.setItem(otherTableKey, "other table draft");
  storage.setItem(otherMemberKey, "other member draft");
  storage.setItem(`${targetKey}:delivery`, "private");
  storage.setItem(`${otherTableKey}:delivery`, "ai");
  storage.setItem(`${otherMemberKey}:delivery`, "channel");
  clearTableChannelStoredDraft(ownerSession, "dt-1", storage);
  assert.equal(storage.getItem(`${targetKey}:uploads`), null);
  assert.equal(
    storage.getItem(`${otherMemberKey}:uploads`),
    '{"second-id":"device"}',
  );
  assert.equal(storage.getItem(`${targetKey}:delivery`), null);
  assert.equal(storage.getItem(`${otherTableKey}:delivery`), "ai");
  assert.equal(storage.getItem(`${otherMemberKey}:delivery`), "channel");
  assert.equal(storage.getItem(targetKey), null);
  assert.equal(storage.getItem(`${targetKey}:file-mentions`), null);
  assert.equal(storage.getItem(otherTableKey), "other table draft");
  assert.equal(storage.getItem(otherMemberKey), "other member draft");
  clearTableChannelStoredDraft(otherMember, "dt-1", storage);
  assert.equal(storage.getItem(otherMemberKey), null);

  // Idempotent submission ID is reused for identical payload and rotated on edit.
  let seq = 0;
  const nextId = () => `sub-${++seq}`;
  const first = nextTableSubmissionId(
    null,
    {
      data_channel: { rdb: "rdb-1", schema: "sales", table: "Order items" },
      body: "Hello",
      visibility: "private",
      expectedWorkspaceId: "ws-1",
      expectedMemberId: "m-1",
    },
    nextId,
  );
  const retry = nextTableSubmissionId(
    first,
    {
      data_channel: { rdb: "rdb-1", schema: "sales", table: "Order items" },
      body: "Hello",
      visibility: "private",
      expectedWorkspaceId: "ws-1",
      expectedMemberId: "m-1",
    },
    nextId,
  );
  const edited = nextTableSubmissionId(
    retry,
    {
      data_channel: { rdb: "rdb-1", schema: "sales", table: "Order items" },
      body: "Hello edited",
      visibility: "private",
      expectedWorkspaceId: "ws-1",
      expectedMemberId: "m-1",
    },
    nextId,
  );
  assert.equal(retry.id, first.id);
  assert.notEqual(edited.id, first.id);

  // Realtime events invalidate without resetting data-channel to loading; only rdb.accessRevoked resets.
  for (const type of [
    "dataChannel.created",
    "dataChannel.pathChanged",
    "channel.updated",
    "thread.created",
    "thread.published",
    "thread.deleted",
    "thread.updated",
  ]) {
    assert.deepEqual(tableDataChannelEventAction({ type, payload: {} }), {
      kind: "invalidate",
    });
  }
  for (const type of [
    "data.changed",
    "rdb.memberChanged",
    "events.ready",
    "projects.pull.updated",
  ]) {
    assert.deepEqual(tableDataChannelEventAction({ type, payload: {} }), {
      kind: "none",
    });
  }
  assert.deepEqual(
    tableDataChannelEventAction({
      type: "rdb.accessRevoked",
      payload: { rdbId: "rdb-1" },
    }),
    { kind: "reset", rdbId: "rdb-1" },
  );
  assert.deepEqual(
    tableDataChannelEventAction({
      type: "rdb.accessRevoked",
      payload: {},
    }),
    { kind: "reset", rdbId: undefined },
  );
});
