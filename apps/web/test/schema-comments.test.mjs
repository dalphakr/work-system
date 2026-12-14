import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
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

test("schema comments URL preserves 08 name encoding, disambiguates literal comments schema and keeps Table row links intact", async () => {
  const {
    readSchemaCommentsAddress,
    schemaCommentsLocation,
    schemaLocation,
    tableCommentsLocation,
    tableLocation,
  } = await import("../src/features/structured-data/location.ts");

  for (const [rdb, schema] of [
    ["workspace", "public"],
    ["workspace", "sales analytics"],
    ["workspace", "a/b"],
    ["workspace", "100% 스키마"],
    ["workspace", "."],
    ["workspace", ".."],
    ["workspace", "comments"],
  ]) {
    const location = schemaCommentsLocation(rdb, schema);
    assert.deepEqual(readSchemaCommentsAddress(location.id), [rdb, schema]);
    const href = withLocation("/", () => locationUrl(location).href);
    const schemaHref = withLocation(
      "/",
      () => browserUrl(schemaLocation(rdb, schema)).href,
    );
    assert.equal(href, `${schemaHref}/comments`);
    const parsed = withLocation(href, () => browserLocation());
    assert.deepEqual(parsed, location);
    // Plain schema URL with a schema literally named "comments" stays a schema.
    const plain = withLocation(schemaHref, () => browserLocation());
    assert.deepEqual(plain, schemaLocation(rdb, schema));
  }

  // Unsupported query params on Schema comments are rejected.
  assert.equal(
    withLocation("/data/workspace/schemas/public/comments?row=1", () =>
      browserLocation(),
    ),
    undefined,
  );
  assert.equal(
    withLocation("/data/workspace/schemas/public/comments?branch=PRA-001", () =>
      browserLocation(),
    ),
    undefined,
  );

  // Table row links (#66) and Table comments under a schema named "comments" remain intact.
  const rowLoc = tableLocation("workspace", "comments", "Order items", {
    row: ["12", "a,b"],
    branch: "PRA-003",
  });
  const rowHref = withLocation("/", () => locationUrl(rowLoc).href);
  assert.deepEqual(
    withLocation(rowHref, () => browserLocation()),
    rowLoc,
  );
  const tableComments = tableCommentsLocation(
    "workspace",
    "comments",
    "comments",
  );
  const tableCommentsHref = withLocation(
    "/",
    () => locationUrl(tableComments).href,
  );
  assert.deepEqual(
    withLocation(tableCommentsHref, () => browserLocation()),
    tableComments,
  );
});

test("schema comments History checks use read-only dataChannel.get({rdb,schema}), retain deleted-schema channels and hide on revocation", async () => {
  const { schemaCommentsLocation } = await import(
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
    ...schemaCommentsLocation("workspace", "sales"),
    title: "sales | Comments",
    tabIcon: "message-circle",
  };
  const deletedWithChannel = {
    ...schemaCommentsLocation("workspace", "archived_sales"),
    title: "archived_sales | Comments",
    tabIcon: "message-circle",
  };
  const missingSchema = schemaCommentsLocation("workspace", "absent");
  const overlong = schemaCommentsLocation("workspace", "x".repeat(64));

  const state = fresh({ kind: "sent" });
  const frame = state.focus;
  navigate(state, frame, emptyComments, { target: "current" });
  navigate(state, frame, deletedWithChannel, { target: "current" });
  navigate(state, frame, { kind: "sent" }, { target: "current" });
  const saved = restore(serialize(state));
  assert.equal(serialize(saved).includes("sales | Comments"), false);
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
      assert.equal("table" in input, false);
      if (input.schema === "absent")
        throw new CommandError("not_found", "Table not found.", 404);
      return {
        channelId: input.schema === "archived_sales" ? "ds-deleted-1" : null,
        canPost: true,
        threadCount: input.schema === "archived_sales" ? 1 : 0,
        parents: [{ kind: "rdb", name: "Workspace", channelId: null }],
      };
    },
  };

  const targets = [emptyComments, deletedWithChannel, missingSchema, overlong];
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
  assert.ok(commands.every((call) => call.name !== "schema.list"));

  // Apply results to restored layout, then simulate access revocation.
  const epoch = saved.historyAccess.epoch;
  await checkHistoryLocations(
    session,
    historyTargets(saved),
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

test("opening Schema comments as a Drawer attaches to the Schema frame and expands when opened from a Drawer", async () => {
  const { schemaCommentsLocation, schemaLocation } = await import(
    "../src/features/structured-data/location.ts"
  );
  const schema = schemaLocation("workspace", "sales");
  const comments = schemaCommentsLocation("workspace", "sales");
  const state = fresh(schema);
  const schemaFrame = state.focus;
  navigate(state, schemaFrame, comments, { target: "drawer" });
  const drawerId = state.drawers[schemaFrame];
  assert.ok(drawerId);
  assert.equal(where(state, drawerId), "drawer");
  assert.deepEqual(current(state.frames[drawerId]), {
    ...comments,
    scroll: 0,
  });

  // Opening a Schema in a Drawer and then clicking Comments expands the Schema and attaches Comments.
  const nested = fresh({ kind: "sent" });
  navigate(nested, nested.focus, schema, { target: "drawer" });
  const nestedSchemaFrame = nested.focus;
  assert.equal(where(nested, nestedSchemaFrame), "drawer");
  navigate(nested, nestedSchemaFrame, comments, { target: "drawer" });
  assert.equal(where(nested, nestedSchemaFrame), "mainSplitRight");
  const expandedDrawer = nested.drawers[nestedSchemaFrame];
  assert.ok(expandedDrawer);
  assert.equal(where(nested, expandedDrawer), "drawer");
  assert.deepEqual(current(nested.frames[expandedDrawer]), {
    ...comments,
    scroll: 0,
  });
});

test("RDB Comments uses the database URL and verifies current read access without creating the channel", async () => {
  const { databaseCommentsLocation } = await import(
    "../src/features/structured-data/location.ts"
  );
  const location = databaseCommentsLocation("workspace");
  const href = withLocation("/", () => locationUrl(location).href);
  assert.equal(href, `${origin}/data/workspace/comments`);
  assert.deepEqual(
    withLocation("/?branch=PRA-001", () => browserLocation(new URL(href))),
    location,
  );
  assert.equal(
    withLocation("/", () => browserLocation(new URL(href + "?row=1"))),
    undefined,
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
  let denied = false;
  const io = {
    ...remoteOnly,
    remote: async (name, input) => {
      if (name === "rdb.list") return { rdbs: [database] };
      assert.equal(name, "dataChannel.get");
      assert.deepEqual(input, { rdb: database.id });
      if (denied)
        throw new CommandError("not_found", "Database not found.", 404);
      return { channelId: null, canPost: true, threadCount: 0, parents: [] };
    },
  };
  const flags = [];
  const check = () =>
    checkHistoryLocations(
      session,
      [location],
      new AbortController().signal,
      (_checked, result) => flags.push(...result),
      io,
    );
  await check();
  denied = true;
  await check();
  assert.deepEqual(flags, [true, false]);
});
