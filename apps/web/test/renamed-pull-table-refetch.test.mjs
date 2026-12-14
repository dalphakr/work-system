import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(check, message, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await delay(10);
  }
  assert.fail(typeof message === "function" ? message() : message);
}

const RDB_ID = "019d0010-6800-7000-8000-000000000000";
const ISSUE_ID = "019d0010-6800-7000-8000-000000000001";
const PULL_ID = "019d0010-6800-7000-8000-000000000002";
const TARGET_ID = "019d0010-6800-7000-8000-000000000003";
const CHANGE_RENAME_ID = "019d0010-6800-7000-8000-000000000004";
const CHANGE_RENAME_2_ID = "019d0010-6800-7000-8000-000000000005";
const CHANGE_DROP_ID = "019d0010-6800-7000-8000-000000000006";
const CHANGE_CREATE_ID = "019d0010-6800-7000-8000-000000000007";
const CREATED_TARGET_ID = "019d0010-6800-7000-8000-000000000008";

const searchThreadResult = {
  results: [
    {
      id: ISSUE_ID,
      authorId: "member-1",
      authorName: "Author",
      authorAgent: null,
      channelId: "chan-1",
      channelType: "project",
      location: "Project",
      publishedAt: null,
      createdAt: "2026-12-06T00:00:00.000Z",
      isPrivate: false,
      snippet: "Rename table",
      highlights: [],
      parent: null,
      issue: { identifier: "FLOW-001", title: "Rename table" },
      pull: null,
    },
  ],
  nextOffset: null,
  count: 1,
  countCapped: false,
};

const database = {
  id: RDB_ID,
  name: "workspace",
  display_name: "Workspace",
  status: "available",
  visibility: "public",
  kind: "builtin",
  my_role: "member",
  can_write: true,
  require_review: true,
  sql_setup_required: false,
};

const baseDescribe = {
  schema: "public",
  name: "web_input",
  kind: "table",
  columns: [
    {
      name: "id",
      type: "integer",
      primary_key: true,
      unique: true,
      nullable: false,
      default_value: null,
      description: null,
    },
    {
      name: "label",
      type: "text",
      primary_key: false,
      unique: false,
      nullable: true,
      default_value: null,
      description: null,
    },
  ],
  indexes: [],
  constraints: [],
  linked_entities: [],
  view_definition: null,
};

const DEF_HASH = "a".repeat(64);
const DATA_HASH = "b".repeat(64);

function renameChange(id, seq, from, to) {
  return {
    id,
    seq,
    version: 1,
    rdbId: RDB_ID,
    targetId: TARGET_ID,
    op: "structure",
    targetKind: "table",
    schemaName: "public",
    tableName: from,
    name: from,
    structureReadAt: "2026-12-06T00:00:00.000Z",
    before: {
      name: from,
      relationOid: 1001,
      definitionHash: DEF_HASH,
      description: null,
    },
    after: {
      name: to,
      relationOid: 1001,
      definitionHash: DEF_HASH,
      description: null,
    },
  };
}

function dropChange(id, seq, table) {
  return {
    id,
    seq,
    version: 1,
    rdbId: RDB_ID,
    targetId: TARGET_ID,
    op: "structure",
    targetKind: "table",
    schemaName: "public",
    tableName: table,
    name: table,
    structureReadAt: "2026-12-06T00:00:00.000Z",
    before: {
      relationOid: 1001,
      definitionHash: DEF_HASH,
      dataHash: DATA_HASH,
      definition: {
        description: null,
        acl: "",
        columns: [
          {
            name: "id",
            type: "integer",
            nullable: false,
            notNullName: null,
            defaultValue: null,
            description: null,
            identity: "",
            sequence: null,
          },
        ],
        keys: [],
      },
    },
    after: null,
    keptValues: { kind: "rows", rows: [] },
  };
}

function createTableChange(id, seq, table) {
  return {
    id,
    seq,
    version: 1,
    rdbId: RDB_ID,
    targetId: CREATED_TARGET_ID,
    op: "structure",
    targetKind: "table",
    schemaName: "public",
    tableName: table,
    name: table,
    structureReadAt: "2026-12-06T00:00:00.000Z",
    before: null,
    after: {
      name: table,
      description: "",
      columns: [
        {
          name: "id",
          type: "integer",
          primaryKey: true,
          unique: true,
          nullable: false,
          defaultValue: "",
        },
        {
          name: "title",
          type: "text",
          primaryKey: false,
          unique: false,
          nullable: true,
          defaultValue: "",
        },
      ],
    },
  };
}

async function createHarness(t) {
  const origin = "https://work.example.test";
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: origin,
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "navigator",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "Node",
    "MutationObserver",
    "PointerEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const webSocketDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "WebSocket",
  );
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: class {
      close() {}
    },
  });
  t.after(() => {
    if (webSocketDescriptor)
      Object.defineProperty(globalThis, "WebSocket", webSocketDescriptor);
  });

  const { createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const host = document.getElementById("app");
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });

  const { TableDetails } = await vite.ssrLoadModule(
    "/src/features/structured-data/table.tsx",
  );
  const { tableLocation } = await vite.ssrLoadModule(
    "/src/features/structured-data/location.ts",
  );
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );

  const session = {
    workspace: { id: RDB_ID },
    member: { id: "member-1" },
  };

  function renderTable({ location, command, reportNotFound, setTitle }) {
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          TooltipProvider,
          null,
          h(TableDetails, {
            location,
            session,
            command,
            navigate: () => {},
            setTitle: setTitle ?? (() => {}),
            reportNotFound,
          }),
        ),
      ),
    );
  }

  return {
    host,
    client,
    session,
    tableLocation,
    CommandError,
    renderTable,
  };
}

test("renamed PR table waits for PR refetch readiness, never queries the old name, and ignores late 404s", async (t) => {
  const { host, client, tableLocation, CommandError, renderTable } =
    await createHarness(t);

  let dataVersion = 1;
  let pullListCalls = 0;
  let delayedPullList = null;
  let holdRowsV1 = null;
  let holdRowsV2 = null;
  const rowsRequests = [];
  let notFoundCalls = 0;

  const command = async ({ name }, input) => {
    if (name === "rdb.list") return { rdbs: [database] };
    if (name === "rdb.get") return database;
    if (name === "search.threads") return searchThreadResult;
    if (name === "projects.issue.get") {
      return {
        id: ISSUE_ID,
        identifier: "FLOW-001",
        title: "Rename table",
      };
    }
    if (name === "projects.pull.list") {
      pullListCalls += 1;
      if (pullListCalls === 2 && delayedPullList) {
        await delayedPullList.promise;
      }
      return {
        items: [],
        dataPull: {
          threadId: PULL_ID,
          dataVersion,
          title: "Rename table",
          state: "open",
        },
      };
    }
    if (name === "pullRequest.getDataChanges") {
      return {
        threadId: PULL_ID,
        dataVersion,
        databases: [
          {
            access: "visible",
            rdbId: RDB_ID,
            targets: [
              {
                targetKind: "table",
                schemaName: "public",
                name: "web_input",
                structureChanged: true,
              },
            ],
          },
        ],
      };
    }
    if (name === "dataDiff.get") {
      const changes =
        dataVersion === 1
          ? [renameChange(CHANGE_RENAME_ID, 1, "web_input", "reviewed_input")]
          : [
              renameChange(CHANGE_RENAME_ID, 1, "web_input", "reviewed_input"),
              renameChange(
                CHANGE_RENAME_2_ID,
                2,
                "reviewed_input",
                "final_input",
              ),
            ];
      return { dataVersion, changes, nextCursor: null };
    }
    if (name === "table.describe") {
      if (input.table !== "web_input") {
        throw new CommandError("not_found", "Table not found.", 404);
      }
      return baseDescribe;
    }
    if (name === "dataChannel.get") {
      return { channelId: null, canPost: false, threadCount: 0, parents: [] };
    }
    if (name === "entity.list") {
      return { entities: [] };
    }
    if (name === "table.rows") {
      rowsRequests.push({
        table: input.table,
        branch: input.branch,
        versionAtCall: dataVersion,
      });
      if (input.table === "web_input") {
        throw new CommandError("not_found", "Table not found.", 404);
      }
      if (input.table === "reviewed_input" && holdRowsV1) {
        await holdRowsV1.promise;
        throw new CommandError("not_found", "Table not found.", 404);
      }
      if (input.table === "final_input" && holdRowsV2) {
        await holdRowsV2.promise;
        return {
          rows: [
            {
              values: { id: "99", label: "Stale v2 row" },
              rowKey: null,
              thread_count: 0,
              branch_status: null,
            },
          ],
          row_count: 1,
          count_kind: "exact",
          next_cursor: null,
        };
      }
      return {
        rows: [
          {
            values: {
              id: "1",
              label:
                input.table === "final_input" ? "Final row" : "Reviewed row",
            },
            rowKey: null,
            thread_count: 0,
            branch_status: null,
          },
        ],
        row_count: 1,
        count_kind: "exact",
        next_cursor: null,
      };
    }
    throw new Error(`Unexpected command: ${name}`);
  };

  delayedPullList = deferred();
  const locV1 = tableLocation("workspace", "public", "reviewed_input", {
    branch: "FLOW-001",
  });
  renderTable({
    location: locV1,
    command,
    reportNotFound: () => {
      notFoundCalls += 1;
    },
  });

  // Wait until OriginalTableData triggers the second pullRequest.list refetch.
  await waitFor(
    () => pullListCalls >= 2,
    "expected mount pullRequest.list refetch",
  );
  await delay(30);
  // While pullRequest.list is refetching, table.rows must NOT be called with web_input.
  assert.deepEqual(rowsRequests, []);
  assert.equal(notFoundCalls, 0);

  // Finish the transient refetch and verify reviewed_input rows load cleanly.
  delayedPullList.resolve();
  await waitFor(
    () => host.textContent?.includes("Reviewed row"),
    "expected reviewed_input rows to render",
  );
  assert.equal(notFoundCalls, 0);
  assert.ok(rowsRequests.every((req) => req.table === "reviewed_input"));

  // Now simulate an in-flight v1 table.rows request that returns a late 404
  // after PR updates to v2 (renaming reviewed_input -> final_input).
  holdRowsV1 = deferred();
  void client.invalidateQueries({ queryKey: ["table-rows"] });
  await waitFor(
    () => rowsRequests.length >= 2,
    "expected second v1 table.rows call",
  );

  dataVersion = 2;
  void client.invalidateQueries({ queryKey: ["projects"] });
  await waitFor(
    () => host.textContent?.includes("Final row"),
    "expected v2 final_input rows to render",
  );

  // Release the stale v1 request to reject late with 404.
  holdRowsV1.resolve();
  await delay(40);
  assert.equal(notFoundCalls, 0);
  assert.ok(host.textContent?.includes("Final row"));
  assert.ok(
    !host.textContent?.includes(
      "This page doesn't exist or you don't have access.",
    ),
  );

  // Also verify a late stale-rows response from an earlier query never replaces
  // rows after a subsequent PR update (v2 -> v3).
  holdRowsV2 = deferred();
  void client.invalidateQueries({ queryKey: ["table-rows"] });
  await waitFor(
    () => rowsRequests.filter((req) => req.table === "final_input").length >= 2,
    "expected held v2 table.rows request",
  );
  dataVersion = 3;
  const locV3 = tableLocation("workspace", "public", "final_input", {
    branch: "FLOW-001",
  });
  renderTable({
    location: locV3,
    command: async (def, input) => {
      if (def.name === "dataDiff.get") {
        return {
          dataVersion: 3,
          changes: [
            renameChange(CHANGE_RENAME_ID, 1, "web_input", "reviewed_input"),
            renameChange(
              CHANGE_RENAME_2_ID,
              2,
              "reviewed_input",
              "final_input",
            ),
          ],
          nextCursor: null,
        };
      }
      if (def.name === "table.rows" && dataVersion === 3) {
        return {
          rows: [
            {
              values: { id: "3", label: "Fresh v3 row" },
              rowKey: null,
              thread_count: 0,
              branch_status: null,
            },
          ],
          row_count: 1,
          count_kind: "exact",
          next_cursor: null,
        };
      }
      return command(def, input);
    },
    reportNotFound: () => {
      notFoundCalls += 1;
    },
  });
  void client.invalidateQueries({ queryKey: ["projects"] });
  await waitFor(
    () => host.textContent?.includes("Fresh v3 row"),
    "expected v3 row to render",
  );
  holdRowsV2.resolve();
  await delay(40);
  assert.equal(notFoundCalls, 0);
  assert.ok(host.textContent?.includes("Fresh v3 row"));
  assert.ok(!host.textContent?.includes("Stale v2 row"));
});

test("access revocation hides stale rows while rechecking and reports not found on 403/404", async (t) => {
  const { host, client, tableLocation, CommandError, renderTable } =
    await createHarness(t);

  let revoked = false;
  let pendingPullRefetch = null;
  let notFoundCalls = 0;

  const command = async ({ name }, input) => {
    if (name === "rdb.list") return { rdbs: [database] };
    if (name === "rdb.get") return database;
    if (name === "search.threads") return searchThreadResult;
    if (name === "projects.issue.get") {
      return { id: ISSUE_ID, identifier: "FLOW-001", title: "Rename table" };
    }
    if (name === "projects.pull.list") {
      if (pendingPullRefetch) await pendingPullRefetch.promise;
      if (revoked) throw new CommandError("forbidden", "Forbidden.", 403);
      return {
        items: [],
        dataPull: {
          threadId: PULL_ID,
          dataVersion: 1,
          title: "Rename table",
          state: "open",
        },
      };
    }
    if (name === "pullRequest.getDataChanges") {
      if (revoked) throw new CommandError("not_found", "Not found.", 404);
      return {
        threadId: PULL_ID,
        dataVersion: 1,
        databases: [
          {
            access: "visible",
            rdbId: RDB_ID,
            targets: [
              {
                targetKind: "table",
                schemaName: "public",
                name: "web_input",
                structureChanged: true,
              },
            ],
          },
        ],
      };
    }
    if (name === "dataDiff.get") {
      if (revoked) throw new CommandError("not_found", "Not found.", 404);
      return {
        dataVersion: 1,
        changes: [
          renameChange(CHANGE_RENAME_ID, 1, "web_input", "reviewed_input"),
        ],
        nextCursor: null,
      };
    }
    if (name === "table.describe") return baseDescribe;
    if (name === "dataChannel.get") {
      return { channelId: null, canPost: false, threadCount: 0, parents: [] };
    }
    if (name === "entity.list") return { entities: [] };
    if (name === "table.rows") {
      assert.equal(input.table, "reviewed_input");
      return {
        rows: [
          {
            values: { id: "1", label: "Sensitive branch row" },
            rowKey: null,
            thread_count: 0,
            branch_status: null,
          },
        ],
        row_count: 1,
        count_kind: "exact",
        next_cursor: null,
      };
    }
    throw new Error(`Unexpected command: ${name}`);
  };

  renderTable({
    location: tableLocation("workspace", "public", "reviewed_input", {
      branch: "FLOW-001",
    }),
    command,
    reportNotFound: () => {
      notFoundCalls += 1;
    },
  });

  await waitFor(
    () => host.textContent?.includes("Sensitive branch row"),
    "expected initial branch row to render",
  );

  // Start rechecking access: stale rows must disappear immediately while pending.
  revoked = true;
  pendingPullRefetch = deferred();
  void client.invalidateQueries({ queryKey: ["projects"] });
  await waitFor(
    () => !host.textContent?.includes("Sensitive branch row"),
    "expected stale rows to hide during recheck",
  );

  // Complete revocation with 403: must show NoAccessState and call reportNotFound.
  pendingPullRefetch.resolve();
  await waitFor(
    () =>
      host.textContent?.includes(
        "This page doesn't exist or you don't have access.",
      ) && notFoundCalls > 0,
    "expected NoAccessState and reportNotFound after revocation",
  );
  assert.ok(!host.textContent?.includes("Sensitive branch row"));
});

test("preserves real table.rows 404 denial, PR deletion state, and same-name new table", async (t) => {
  const { host, client, tableLocation, CommandError, renderTable } =
    await createHarness(t);

  // 1. Real 404 on a matching current table.rows call must deny and reportNotFound.
  let notFoundCalls = 0;
  renderTable({
    location: tableLocation("workspace", "public", "reviewed_input", {
      branch: "FLOW-001",
    }),
    reportNotFound: () => {
      notFoundCalls += 1;
    },
    command: async ({ name }) => {
      if (name === "rdb.list") return { rdbs: [database] };
      if (name === "rdb.get") return database;
      if (name === "search.threads") return searchThreadResult;
      if (name === "projects.issue.get") {
        return { id: ISSUE_ID, identifier: "FLOW-001", title: "Rename table" };
      }
      if (name === "projects.pull.list") {
        return {
          items: [],
          dataPull: {
            threadId: PULL_ID,
            dataVersion: 1,
            title: "Rename table",
            state: "open",
          },
        };
      }
      if (name === "pullRequest.getDataChanges") {
        return {
          threadId: PULL_ID,
          dataVersion: 1,
          databases: [
            {
              access: "visible",
              rdbId: RDB_ID,
              targets: [
                {
                  targetKind: "table",
                  schemaName: "public",
                  name: "web_input",
                  structureChanged: true,
                },
              ],
            },
          ],
        };
      }
      if (name === "dataDiff.get") {
        return {
          dataVersion: 1,
          changes: [
            renameChange(CHANGE_RENAME_ID, 1, "web_input", "reviewed_input"),
          ],
          nextCursor: null,
        };
      }
      if (name === "table.describe") return baseDescribe;
      if (name === "dataChannel.get") {
        return { channelId: null, canPost: false, threadCount: 0, parents: [] };
      }
      if (name === "entity.list") return { entities: [] };
      if (name === "table.rows") {
        throw new CommandError("not_found", "Table not found.", 404);
      }
      throw new Error(`Unexpected command: ${name}`);
    },
  });

  await waitFor(
    () =>
      host.textContent?.includes(
        "This page doesn't exist or you don't have access.",
      ) && notFoundCalls > 0,
    "expected real 404 from current table.rows to deny and reportNotFound",
  );

  // 2. Table dropped in open PR shows branch-deleted state without calling table.rows.
  client.clear();
  notFoundCalls = 0;
  let dropRowsCalled = 0;
  renderTable({
    location: tableLocation("workspace", "public", "web_input", {
      branch: "FLOW-001",
    }),
    reportNotFound: () => {
      notFoundCalls += 1;
    },
    command: async ({ name }) => {
      if (name === "rdb.list") return { rdbs: [database] };
      if (name === "rdb.get") return database;
      if (name === "search.threads") return searchThreadResult;
      if (name === "projects.issue.get") {
        return { id: ISSUE_ID, identifier: "FLOW-001", title: "Drop table" };
      }
      if (name === "projects.pull.list") {
        return {
          items: [],
          dataPull: {
            threadId: PULL_ID,
            dataVersion: 1,
            title: "Drop table",
            state: "open",
          },
        };
      }
      if (name === "pullRequest.getDataChanges") {
        return {
          threadId: PULL_ID,
          dataVersion: 1,
          databases: [
            {
              access: "visible",
              rdbId: RDB_ID,
              targets: [
                {
                  targetKind: "table",
                  schemaName: "public",
                  name: "web_input",
                  structureChanged: true,
                },
              ],
            },
          ],
        };
      }
      if (name === "dataDiff.get") {
        return {
          dataVersion: 1,
          changes: [dropChange(CHANGE_DROP_ID, 1, "web_input")],
          nextCursor: null,
        };
      }
      if (name === "table.describe") return baseDescribe;
      if (name === "dataChannel.get") {
        return { channelId: null, canPost: false, threadCount: 0, parents: [] };
      }
      if (name === "entity.list") return { entities: [] };
      if (name === "table.rows") {
        dropRowsCalled += 1;
        throw new CommandError("not_found", "Table not found.", 404);
      }
      throw new Error(`Unexpected command: ${name}`);
    },
  });

  await waitFor(
    () =>
      host.textContent?.includes("This table is deleted on this issue branch."),
    "expected deleted-on-branch message",
  );
  assert.equal(dropRowsCalled, 0);
  assert.equal(notFoundCalls, 0);

  // 3. Same-name newly created table on branch opens with createdTable ref.
  client.clear();
  notFoundCalls = 0;
  let describeCalls = 0;
  let seenCreatedRef = null;
  renderTable({
    location: tableLocation("workspace", "public", "web_input", {
      branch: "FLOW-001",
    }),
    reportNotFound: () => {
      notFoundCalls += 1;
    },
    command: async ({ name }, input) => {
      if (name === "rdb.list") return { rdbs: [database] };
      if (name === "rdb.get") return database;
      if (name === "search.threads") return searchThreadResult;
      if (name === "projects.issue.get") {
        return {
          id: ISSUE_ID,
          identifier: "FLOW-001",
          title: "Recreate table",
        };
      }
      if (name === "projects.pull.list") {
        return {
          items: [],
          dataPull: {
            threadId: PULL_ID,
            dataVersion: 1,
            title: "Recreate table",
            state: "open",
          },
        };
      }
      if (name === "pullRequest.getDataChanges") {
        return {
          threadId: PULL_ID,
          dataVersion: 1,
          databases: [
            {
              access: "visible",
              rdbId: RDB_ID,
              targets: [
                {
                  targetKind: "table",
                  schemaName: "public",
                  name: "web_input",
                  structureChanged: true,
                },
              ],
            },
          ],
        };
      }
      if (name === "dataDiff.get") {
        return {
          dataVersion: 1,
          changes: [
            renameChange(CHANGE_RENAME_ID, 1, "web_input", "reviewed_input"),
            createTableChange(CHANGE_CREATE_ID, 2, "web_input"),
          ],
          nextCursor: null,
        };
      }
      if (name === "table.describe") {
        describeCalls += 1;
        return baseDescribe;
      }
      if (name === "dataChannel.get") {
        return { channelId: null, canPost: false, threadCount: 0, parents: [] };
      }
      if (name === "entity.list") return { entities: [] };
      if (name === "table.rows") {
        seenCreatedRef = input.createdTable;
        return {
          createdTable: input.createdTable,
          rows: [
            {
              values: { id: "10", title: "New same-name row" },
              rowKey: null,
              thread_count: 0,
              branch_status: "added",
            },
          ],
          row_count: 1,
          count_kind: "exact",
          next_cursor: null,
        };
      }
      throw new Error(`Unexpected command: ${name}`);
    },
  });

  await waitFor(
    () => host.textContent?.includes("New same-name row"),
    "expected same-name created table row to render",
  );
  assert.equal(describeCalls, 0);
  assert.equal(notFoundCalls, 0);
  assert.equal(seenCreatedRef?.id, CHANGE_CREATE_ID);

  // 4. Real nonexistent table still triggers 404 NoAccessState + reportNotFound.
  client.clear();
  notFoundCalls = 0;
  renderTable({
    location: tableLocation("workspace", "public", "missing_table", {
      branch: "FLOW-001",
    }),
    reportNotFound: () => {
      notFoundCalls += 1;
    },
    command: async ({ name }) => {
      if (name === "rdb.list") return { rdbs: [database] };
      if (name === "rdb.get") return database;
      if (name === "search.threads") return searchThreadResult;
      if (name === "projects.issue.get") {
        return { id: ISSUE_ID, identifier: "FLOW-001", title: "Missing" };
      }
      if (name === "projects.pull.list") return { items: [] };
      if (name === "table.describe") {
        throw new CommandError("not_found", "Table not found.", 404);
      }
      if (name === "dataChannel.get") {
        return { channelId: null, canPost: false, threadCount: 0, parents: [] };
      }
      throw new Error(`Unexpected command: ${name}`);
    },
  });
  await waitFor(
    () =>
      host.textContent?.includes(
        "This page doesn't exist or you don't have access.",
      ) && notFoundCalls > 0,
    "expected nonexistent table to render NoAccessState and reportNotFound",
  );
});
