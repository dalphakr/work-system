import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import { readEntitySnapshot } from "../src/features/structured-data/entity-snapshot.ts";
import {
  browserLocation,
  browserUrl,
  locationUrl,
} from "../src/location-url.ts";

function withLocation(path, run) {
  const previous = globalThis.window;
  globalThis.window = {
    location: new URL(path, "https://workspace.example"),
  };
  try {
    return run();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

const session = {
  workspace: {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Workspace",
  },
  member: {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Reader",
  },
};

const builtinDb = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "workspace",
  display_name: "Workspace",
  kind: "builtin",
  visibility: "private",
  status: "available",
  my_role: "member",
  can_write: true,
  require_review: true,
};

test("08 EN-06 Entity row addresses preserve ordered composite keys and the Issue branch", async () => {
  const { entityRowLocation, readEntityRowAddress } = await import(
    "../src/features/structured-data/location.ts"
  );
  const address = {
    database: "warehouse",
    entity: "customer",
    entityId: "11111111-1111-4111-8111-111111111111",
    key: ["a,b", "a/b", "", ".."],
    branch: "FLOW-013",
  };
  const location = entityRowLocation(address);
  assert.deepEqual(readEntityRowAddress(location.id), address);
  const url = withLocation("/", () => locationUrl(location));
  assert.equal(
    url.pathname + url.search,
    "/data/warehouse/entities/customer/keys/a%2Cb,a%2Fb,,:..?branch=FLOW-013",
  );
  const { entityId, ...shared } = address;
  assert.deepEqual(readEntityRowAddress(browserLocation(url)?.id), shared);
  for (const invalid of ["?row=7", "?branch=FLOW-013&branch=FLOW-014"]) {
    assert.equal(
      browserLocation(new URL(url.pathname + invalid, url)),
      undefined,
    );
  }
});

test("08 EN-06 resolves an Entity's composite key from either table in definition order", async () => {
  const { entityCellTarget } = await import(
    "../src/features/structured-data/entity-links.ts"
  );
  const entity = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "customer",
    key_schema: "public",
    key_table: "customers",
    key_columns: ["code", "ordinal"],
    links: [
      { schema_name: "public", table_name: "deals", columns: ["zone", "n"] },
    ],
  };
  const target = {
    entity: entity.name,
    entityId: entity.id,
    key: ["a,b", "7"],
  };
  assert.deepEqual(
    entityCellTarget([entity], "public", "customers", "ordinal", {
      ordinal: "7",
      code: "a,b",
    }),
    target,
  );
  assert.deepEqual(
    entityCellTarget([entity], "public", "deals", "n", { n: "7", zone: "a,b" }),
    target,
  );
  assert.equal(
    entityCellTarget([entity], "public", "deals", "n", { n: "7", zone: null }),
    undefined,
  );
  assert.equal(
    entityCellTarget([entity], "public", "deals", "id", {
      id: "7",
      zone: "a,b",
    }),
    undefined,
  );
});

const compositePkTable = {
  schema: "sales",
  name: "order items",
  kind: "table",
  description: null,
  columns: [
    {
      name: "code",
      type: "text",
      default_value: null,
      nullable: false,
      primary_key: true,
      unique: false,
      description: null,
    },
    {
      name: "part",
      type: "integer",
      default_value: null,
      nullable: false,
      primary_key: true,
      unique: false,
      description: null,
    },
    {
      name: "label",
      type: "text",
      default_value: null,
      nullable: true,
      primary_key: false,
      unique: false,
      description: null,
    },
  ],
  indexes: [
    {
      name: "order_items_pkey",
      method: "btree",
      unique: true,
      primary: true,
      columns: ["part", "code"],
      definition:
        'CREATE UNIQUE INDEX order_items_pkey ON sales."order items" USING btree (part, code)',
    },
  ],
  constraints: [
    {
      name: "order_items_pkey",
      kind: "primary key",
      columns: ["part", "code"],
      definition: "PRIMARY KEY (part, code)",
      references: null,
    },
  ],
  view_definition: null,
  linked_entities: [],
};

const uniqueOnlyTable = {
  schema: "sales",
  name: "only_unique",
  kind: "table",
  description: null,
  columns: [
    {
      name: "id",
      type: "integer",
      default_value: null,
      nullable: false,
      primary_key: false,
      unique: true,
      description: null,
    },
    {
      name: "label",
      type: "text",
      default_value: null,
      nullable: true,
      primary_key: false,
      unique: false,
      description: null,
    },
  ],
  indexes: [
    {
      name: "only_unique_id_key",
      method: "btree",
      unique: true,
      primary: false,
      columns: ["id"],
      definition:
        "CREATE UNIQUE INDEX only_unique_id_key ON sales.only_unique USING btree (id)",
    },
  ],
  constraints: [
    {
      name: "only_unique_id_key",
      kind: "unique",
      columns: ["id"],
      definition: "UNIQUE (id)",
      references: null,
    },
  ],
  view_definition: null,
  linked_entities: [],
};

const keylessTable = {
  schema: "sales",
  name: "no_key",
  kind: "table",
  description: null,
  columns: [
    {
      name: "id",
      type: "integer",
      default_value: null,
      nullable: true,
      primary_key: false,
      unique: false,
      description: null,
    },
  ],
  indexes: [],
  constraints: [],
  view_definition: null,
  linked_entities: [],
};

const productThreadsView = {
  schema: "work_system",
  name: "threads",
  kind: "view",
  description: null,
  columns: [
    {
      name: "id",
      type: "text",
      default_value: null,
      nullable: true,
      primary_key: false,
      unique: false,
      description: null,
    },
    {
      name: "body",
      type: "text",
      default_value: null,
      nullable: true,
      primary_key: false,
      unique: false,
      description: null,
    },
  ],
  indexes: [],
  constraints: [],
  view_definition: null,
  linked_entities: [],
};

test("08 DB-12 row addresses encode PK values separately with comma separator, preserve branch in any order, and round-trip", async () => {
  const { readTableAddress, tableLocation } = await import(
    "../src/features/structured-data/location.ts"
  );

  // Exact spec 08 line 798 example: PK (12, 'a,b') in 'order items' on branch PRA-003.
  const specLoc = tableLocation("workspace", "public", "order items", {
    row: ["12", "a,b"],
    branch: "PRA-003",
  });
  const specUrl = withLocation("/", () => locationUrl(specLoc));
  assert.equal(
    specUrl.pathname + specUrl.search,
    "/data/workspace/schemas/public/tables/order%20items?row=12,a%2Cb&branch=PRA-003",
  );
  assert.deepEqual(
    withLocation(specUrl.href, () => browserLocation()),
    specLoc,
  );
  // Query parameter order has no meaning.
  assert.deepEqual(
    withLocation(
      "/data/workspace/schemas/public/tables/order%20items?branch=PRA-003&row=12,a%2Cb",
      () => browserLocation(),
    ),
    specLoc,
  );

  // Values containing comma, %, percent-encoded sequences, spaces, +, &, =, and empty string.
  const specialValues = ["a,b", "100% off + free", "a%2Cb&x=1", " lead ", ""];
  const specialLoc = tableLocation("workspace", "sales", "items", {
    row: specialValues,
  });
  const specialUrl = withLocation("/", () => locationUrl(specialLoc));
  assert.equal(
    specialUrl.search,
    "?row=a%2Cb,100%25%20off%20%2B%20free,a%252Cb%26x%3D1,%20lead%20,",
  );
  const parsedSpecial = withLocation(specialUrl.href, () => browserLocation());
  assert.deepEqual(parsedSpecial, specialLoc);
  assert.deepEqual(readTableAddress(parsedSpecial?.id)?.row, specialValues);

  // Branch-only table address without row.
  const branchOnly = tableLocation("workspace", "sales", "items", {
    branch: "PRA-003",
  });
  const branchUrl = withLocation("/", () => locationUrl(branchOnly));
  assert.equal(
    branchUrl.pathname + branchUrl.search,
    "/data/workspace/schemas/sales/tables/items?branch=PRA-003",
  );
  assert.deepEqual(
    withLocation(branchUrl.href, () => browserLocation()),
    branchOnly,
  );

  // Existing DB-13 product reference path and legacy serialized 4-tuple compatibility.
  const threadId = "33333333-3333-4333-8333-333333333333";
  const db13Loc = tableLocation(
    "workspace",
    "work_system",
    "threads",
    threadId,
  );
  const db13Url = withLocation("/", () => locationUrl(db13Loc));
  assert.equal(
    db13Url.pathname + db13Url.search,
    `/data/workspace/schemas/work_system/tables/threads?row=${threadId}`,
  );
  assert.deepEqual(
    withLocation(db13Url.href, () => browserLocation()),
    db13Loc,
  );
  const legacyId = JSON.stringify([
    "workspace",
    "work_system",
    "threads",
    threadId,
  ]);
  assert.deepEqual(readTableAddress(legacyId), {
    database: "workspace",
    schema: "work_system",
    table: "threads",
    row: [threadId],
  });
  assert.equal(
    withLocation("/", () =>
      browserUrl({ kind: "database-table", id: legacyId }),
    ).search,
    `?row=${threadId}`,
  );

  // Reject malformed, duplicate, unknown query parameters, and query params on /history or /comments.
  for (const invalid of [
    "/data/workspace/schemas/sales/tables/items?row=1&row=2",
    "/data/workspace/schemas/sales/tables/items?branch=PRA-001&branch=PRA-002",
    "/data/workspace/schemas/sales/tables/items?row=1&extra=true",
    "/data/workspace/schemas/sales/tables/items?branch=",
    "/data/workspace/schemas/sales/tables/items?row=%ZZ",
    "/data/workspace/schemas/sales/tables/items?row",
    "/data/workspace/schemas/sales/tables/items/history?row=1",
    "/data/workspace/schemas/sales/tables/items/history?branch=PRA-003",
    "/data/workspace/schemas/sales/tables/items/comments?row=1",
    "/data/workspace/schemas/sales/tables/items/comments?branch=PRA-003",
  ]) {
    assert.equal(
      withLocation(invalid, () => browserLocation()),
      undefined,
      `Expected ${invalid} to be rejected`,
    );
  }
});

test("PK column order, row value extraction, and UNIQUE/keyless/view guards follow 08 DB-12/DQ-09/DB-13", async () => {
  const {
    matchesRowKey,
    primaryKeyColumns,
    rowKeyFilters,
    rowLinkLookupColumns,
    rowPrimaryKeyValues,
  } = await import("../src/features/structured-data/row-anchor.ts");

  // Composite PK order comes from the PK constraint (part, code), not table column order (code, part, label).
  assert.deepEqual(primaryKeyColumns(compositePkTable), ["part", "code"]);
  assert.deepEqual(rowLinkLookupColumns(compositePkTable), ["part", "code"]);
  assert.deepEqual(
    rowPrimaryKeyValues(
      { values: { code: "a,b", part: "12", label: "Northwind" } },
      ["part", "code"],
    ),
    ["12", "a,b"],
  );
  assert.deepEqual(rowKeyFilters(["part", "code"], ["12", "a,b"]), [
    { id: "row-link-0", column: "part", operator: "=", value: "12" },
    { id: "row-link-1", column: "code", operator: "=", value: "a,b" },
  ]);
  assert.equal(
    matchesRowKey(
      { values: { code: "a,b", part: "12", label: "Northwind" } },
      ["part", "code"],
      ["12", "a,b"],
    ),
    true,
  );
  assert.equal(
    matchesRowKey(
      { values: { code: "a,b", part: "12", label: "Northwind" } },
      ["part", "code"],
      ["a,b", "12"],
    ),
    false,
  );

  // UNIQUE-only and keyless tables never produce row links or accept ?row= lookup.
  assert.equal(primaryKeyColumns(uniqueOnlyTable), undefined);
  assert.equal(rowLinkLookupColumns(uniqueOnlyTable), undefined);
  assert.equal(primaryKeyColumns(keylessTable), undefined);
  assert.equal(rowLinkLookupColumns(keylessTable), undefined);

  // DB-13 work_system views accept ?row=<id> lookup without enabling Copy link to row.
  assert.equal(primaryKeyColumns(productThreadsView), undefined);
  assert.deepEqual(rowLinkLookupColumns(productThreadsView), ["id"]);
  assert.equal(
    rowLinkLookupColumns({ ...productThreadsView, name: "pull_requests" }),
    undefined,
  );
});

test("History checks validate composite PK row links, branch row links, UNIQUE/keyless denial, type mismatch, and revocation", async () => {
  const { checkHistoryLocations } = await import("../src/history-checks.ts");
  const { issueVisitAffected } = await import("../src/history-access.ts");
  const { tableLocation } = await import(
    "../src/features/structured-data/location.ts"
  );

  const issueThreadId = "44444444-4444-4444-8444-444444444444";
  const originalRow = tableLocation("workspace", "sales", "order items", {
    row: ["12", "a,b"],
  });
  const branchRow = tableLocation("workspace", "sales", "order items", {
    row: ["12", "a,b"],
    branch: "PRA-003",
  });
  const wrongArity = tableLocation("workspace", "sales", "order items", {
    row: ["12"],
  });
  const badType = tableLocation("workspace", "sales", "order items", {
    row: ["not-an-int", "a,b"],
  });
  const uniqueRow = tableLocation("workspace", "sales", "only_unique", {
    row: ["1"],
  });
  const keylessRow = tableLocation("workspace", "sales", "no_key", {
    row: ["1"],
  });
  const missingBranchRow = tableLocation("workspace", "sales", "order items", {
    row: ["12", "a,b"],
    branch: "PRIV-001",
  });
  const db13Row = tableLocation(
    "workspace",
    "work_system",
    "threads",
    "55555555-5555-4555-8555-555555555555",
  );

  assert.equal(issueVisitAffected(branchRow, issueThreadId), true);
  assert.equal(issueVisitAffected(originalRow, issueThreadId), false);

  const descriptions = new Map([
    ["sales.order items", compositePkTable],
    ["sales.only_unique", uniqueOnlyTable],
    ["sales.no_key", keylessTable],
    ["work_system.threads", productThreadsView],
  ]);

  let hasRdbAccess = true;
  let originalExists = true;
  let branchVisible = true;
  const rowQueries = [];

  async function runChecks(targets) {
    const verdicts = new Map();
    await checkHistoryLocations(
      session,
      targets,
      new AbortController().signal,
      (checked, readable) => {
        for (const [index, item] of checked.entries()) {
          verdicts.set(item.id, readable[index]);
        }
      },
      {
        desktop: () => false,
        posts: async () => [],
        local: async () => {
          throw new Error("Unexpected local call");
        },
        remote: async (name, input) => {
          if (name === "rdb.list")
            return { rdbs: hasRdbAccess ? [builtinDb] : [] };
          if (name === "table.describe") {
            const detail = descriptions.get(`${input.schema}.${input.table}`);
            if (!detail)
              throw new CommandError("not_found", "Table not found.", 404);
            return detail;
          }
          if (name === "search.threads") {
            if (branchVisible && input.query === "PRA-003") {
              return {
                results: [
                  {
                    id: issueThreadId,
                    authorId: session.member.id,
                    authorName: "Author",
                    authorAgent: null,
                    channelId: "66666666-6666-4666-8666-666666666666",
                    channelType: "project",
                    location: "Alpha",
                    publishedAt: "2026-12-03T00:00:00.000Z",
                    createdAt: "2026-12-03T00:00:00.000Z",
                    isPrivate: false,
                    snippet: "Issue body",
                    highlights: [],
                    parent: null,
                    issue: { identifier: "PRA-003", title: "Order items edit" },
                    pull: null,
                  },
                ],
                nextOffset: null,
                count: 1,
                countCapped: false,
              };
            }
            return {
              results: [],
              nextOffset: null,
              count: 0,
              countCapped: false,
            };
          }
          if (name === "projects.pull.list") {
            assert.deepEqual(input, {
              issueId: issueThreadId,
              includeDataPull: true,
            });
            return { pulls: [], dataPull: null };
          }
          if (name === "table.rows") {
            rowQueries.push(input);
            if (input.schema === "work_system" && input.table === "threads") {
              return {
                rows: [
                  {
                    values: {
                      id: "55555555-5555-4555-8555-555555555555",
                      body: "Hello",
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
            const part = input.filters?.find((f) => f.column === "part")?.value;
            const code = input.filters?.find((f) => f.column === "code")?.value;
            if (part === "not-an-int") {
              throw new CommandError(
                "invalid_input",
                "The comparison or sort is not valid for this column type.",
                400,
              );
            }
            const matched =
              part === "12" &&
              code === "a,b" &&
              (input.branch === issueThreadId || originalExists);
            return {
              rows: matched
                ? [
                    {
                      values: { code: "a,b", part: "12", label: "Northwind" },
                      rowKey: null,
                      thread_count: 0,
                      branch_status:
                        input.branch === issueThreadId ? "added" : null,
                    },
                  ]
                : [],
              row_count: matched ? 1 : 0,
              count_kind: "exact",
              next_cursor: null,
            };
          }
          throw new Error(`Unexpected command ${name}`);
        },
      },
    );
    return verdicts;
  }

  const all = [
    originalRow,
    branchRow,
    wrongArity,
    badType,
    uniqueRow,
    keylessRow,
    missingBranchRow,
    db13Row,
  ];
  const initial = await runChecks(all);
  assert.equal(initial.get(originalRow.id), true);
  assert.equal(initial.get(branchRow.id), true);
  assert.equal(initial.get(wrongArity.id), false);
  assert.equal(initial.get(badType.id), false);
  assert.equal(initial.get(uniqueRow.id), false);
  assert.equal(initial.get(keylessRow.id), false);
  assert.equal(initial.get(missingBranchRow.id), false);
  assert.equal(initial.get(db13Row.id), true);

  // Verify UNIQUE-only, keyless, and wrong-arity checks never queried table.rows.
  assert.equal(
    rowQueries.some((q) => q.table === "only_unique" || q.table === "no_key"),
    false,
  );
  // Verify branch row check passed the resolved Issue UUID.
  assert.ok(
    rowQueries.some(
      (q) => q.table === "order items" && q.branch === issueThreadId,
    ),
  );

  // Deleting original row invalidates original link while Issue branch added row stays valid.
  originalExists = false;
  const afterDelete = await runChecks([originalRow, branchRow]);
  assert.equal(afterDelete.get(originalRow.id), false);
  assert.equal(afterDelete.get(branchRow.id), true);

  // Losing access to the Issue invalidates the branch row link.
  branchVisible = false;
  const afterIssueRevoke = await runChecks([branchRow]);
  assert.equal(afterIssueRevoke.get(branchRow.id), false);

  // Losing access to the RDB invalidates everything.
  hasRdbAccess = false;
  originalExists = true;
  branchVisible = true;
  const afterRdbRevoke = await runChecks([originalRow, branchRow, db13Row]);
  assert.equal(afterRdbRevoke.get(originalRow.id), false);
  assert.equal(afterRdbRevoke.get(branchRow.id), false);
  assert.equal(afterRdbRevoke.get(db13Row.id), false);
});

test("08 EN-04 reads manual links and falls back on a server without them", async () => {
  const { withManualLinks } = await import(
    "../src/features/structured-data/entity-links.ts"
  );
  const asked = [];
  assert.equal(
    await withManualLinks(async (manual) => {
      asked.push(manual);
      return "manual";
    }),
    "manual",
  );
  assert.deepEqual(asked, [{ includeManualLinks: true }]);

  asked.length = 0;
  const old = await withManualLinks(async (manual) => {
    asked.push(manual);
    if (manual.includeManualLinks)
      throw new CommandError(
        "invalid_input",
        'Unrecognized key: "includeManualLinks"',
        400,
      );
    return "foreign keys";
  });
  assert.equal(old, "foreign keys");
  assert.deepEqual(asked, [{ includeManualLinks: true }, {}]);

  await assert.rejects(
    withManualLinks(async () => {
      throw new CommandError("forbidden", "No access.", 403);
    }),
    { status: 403 },
  );
});

test("08 EN-04 lists each foreign-key column and each manual group once", async () => {
  const { definitionLinks } = await import(
    "../src/features/structured-data/entity-links.ts"
  );
  assert.deepEqual(
    definitionLinks({
      links: [
        {
          kind: "foreign_key",
          schema_name: "public",
          table_name: "deals",
          columns: ["customer_id"],
        },
        {
          kind: "manual",
          schema_name: "public",
          table_name: "deals",
          columns: ["buyer_id"],
        },
        {
          kind: "manual",
          schema_name: "sales",
          table_name: "visits",
          columns: ["region", "code"],
        },
      ],
    }),
    [
      {
        schema: "public",
        table: "deals",
        column: "customer_id",
        columns: ["customer_id"],
        source: "foreign-key",
      },
      {
        schema: "public",
        table: "deals",
        column: "buyer_id",
        columns: ["buyer_id"],
        source: "manual",
      },
      {
        schema: "sales",
        table: "visits",
        column: "(region, code)",
        columns: ["region", "code"],
        source: "manual",
      },
    ],
  );
});

test("a recorded Entity change with a manual link stays readable (08 EN-04)", () => {
  const yaml = [
    "name: customer",
    "display_name: Customer",
    "description: ''",
    "synonyms: []",
    "key_schema: public",
    "key_table: customers",
    "key_columns: [id]",
    "label_column: name",
    "manual_links:",
    "  - schema_name: public",
    "    table_name: deals",
    "    columns: [buyer_id]",
  ].join("\n");
  const { definition } = readEntitySnapshot("customer", {
    id: "22222222-2222-4222-8222-222222222222",
    yaml,
    relationOid: 16400,
    keyAttnums: [1],
    labelAttnum: 2,
    manualLinks: [
      {
        schema_name: "public",
        table_name: "deals",
        columns: ["buyer_id"],
        relationOid: 16410,
        attnums: [3],
        types: [[23, -1]],
      },
    ],
  });
  assert.deepEqual(definition.manual_links, [
    { schema_name: "public", table_name: "deals", columns: ["buyer_id"] },
  ]);
});
