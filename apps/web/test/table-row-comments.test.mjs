import assert from "node:assert/strict";
import test from "node:test";
import {
  formatComposerRowAnchor,
  formatRowAnchorKey,
  representativeRowValue,
  rowAnchorFilters,
  rowAnchorKey,
  sameRowAnchor,
} from "../src/features/structured-data/row-anchor.ts";
import {
  displayRows,
  productReferenceColumns,
} from "../src/features/structured-data/table-references.ts";
import {
  clearTableRowComment,
  consumeTableRowComment,
  consumeTableRowHighlight,
  jumpToTableRow,
  rememberTableRowHighlight,
  requestTableRowComment,
  subscribeTableRowComment,
  subscribeTableRowJump,
  tableRowCommentScope,
} from "../src/features/structured-data/table-row-comments-state.ts";

const compositeAnchor = {
  columns: [
    { name: "part", type: "int4" },
    { name: "code", type: "text" },
  ],
  values: ["1", "x"],
};

const compositeDetail = {
  schema: "public",
  name: "items",
  kind: "table",
  columns: [
    {
      name: "code",
      type: "text",
      nullable: false,
      default_value: null,
      primary_key: true,
      unique: false,
      description: null,
    },
    {
      name: "part",
      type: "int4",
      nullable: false,
      default_value: null,
      primary_key: true,
      unique: false,
      description: null,
    },
    {
      name: "amount",
      type: "int4",
      nullable: true,
      default_value: null,
      primary_key: false,
      unique: false,
      description: null,
    },
    {
      name: "label",
      type: "text",
      nullable: true,
      default_value: null,
      primary_key: false,
      unique: false,
      description: null,
    },
  ],
  indexes: [],
  constraints: [],
  view_definition: null,
};

test("rowAnchor helpers format composite PKs, pick representative values safely, and build exact filters", () => {
  assert.equal(formatRowAnchorKey(compositeAnchor), "1, x");
  assert.equal(
    formatComposerRowAnchor(compositeAnchor, "Northwind"),
    "1, x · Northwind",
  );
  assert.equal(formatComposerRowAnchor(compositeAnchor), "1, x");

  assert.equal(
    sameRowAnchor(compositeAnchor, {
      columns: [
        { name: "part", type: "int4" },
        { name: "code", type: "text" },
      ],
      values: ["1", "x"],
    }),
    true,
  );
  // Swapped PK column order or changed type must NOT match (DC-08).
  assert.equal(
    sameRowAnchor(compositeAnchor, {
      columns: [
        { name: "code", type: "text" },
        { name: "part", type: "int4" },
      ],
      values: ["x", "1"],
    }),
    false,
  );
  assert.equal(
    sameRowAnchor(compositeAnchor, {
      columns: [
        { name: "part", type: "int8" },
        { name: "code", type: "text" },
      ],
      values: ["1", "x"],
    }),
    false,
  );
  assert.equal(
    rowAnchorKey(compositeAnchor),
    JSON.stringify([
      [
        ["part", "int4"],
        ["code", "text"],
      ],
      ["1", "x"],
    ]),
  );

  // Representative value prefers human-readable named columns (label) over numeric columns (amount) and skips PKs.
  const row = {
    values: { code: "x", part: "1", amount: "42", label: "  Northwind\nHQ  " },
    row_anchor: compositeAnchor,
    rowKey: null,
    branch_status: null,
    thread_count: 0,
  };
  assert.equal(representativeRowValue(row, compositeDetail), "Northwind HQ");

  // Falls back to non-PK text or scalar when preferred column is null/blank.
  assert.equal(
    representativeRowValue(
      { ...row, values: { code: "x", part: "1", amount: "42", label: "   " } },
      compositeDetail,
    ),
    "42",
  );

  // Returns undefined when row has no row_anchor (UNIQUE-only, keyless, or device-added row).
  assert.equal(
    representativeRowValue({ ...row, row_anchor: undefined }, compositeDetail),
    undefined,
  );

  // Restricted/deleted work_system references never leak their raw UUID as a representative value.
  const refDetail = {
    columns: [
      {
        name: "id",
        type: "int4",
        nullable: false,
        default_value: null,
        primary_key: true,
        unique: false,
        description: null,
      },
      {
        name: "owner_id",
        type: "uuid",
        nullable: true,
        default_value: null,
        primary_key: false,
        unique: false,
        description: null,
      },
    ],
  };
  const singleAnchor = {
    columns: [{ name: "id", type: "int4" }],
    values: ["1"],
  };
  assert.equal(
    representativeRowValue(
      {
        values: { id: "1", owner_id: "00000000-0000-4000-8000-000000000001" },
        references: { owner_id: { state: "restricted" } },
        row_anchor: singleAnchor,
        rowKey: null,
        branch_status: null,
        thread_count: 0,
      },
      refDetail,
    ),
    undefined,
  );
  assert.equal(
    representativeRowValue(
      {
        values: { id: "1", owner_id: "00000000-0000-4000-8000-000000000001" },
        references: {
          owner_id: {
            state: "visible",
            kind: "member",
            id: "00000000-0000-4000-8000-000000000001",
            label: "Anna",
            avatarSrc: null,
          },
        },
        row_anchor: singleAnchor,
        rowKey: null,
        branch_status: null,
        thread_count: 0,
      },
      refDetail,
    ),
    "Anna",
  );

  // Exact equality filters follow the anchor's catalog column order.
  assert.deepEqual(rowAnchorFilters(compositeAnchor), [
    { id: "row-anchor-0", column: "part", operator: "=", value: "1" },
    { id: "row-anchor-1", column: "code", operator: "=", value: "x" },
  ]);
  assert.deepEqual(
    rowAnchorFilters(compositeAnchor, new Map([["part", "part_id"]])),
    [
      { id: "row-anchor-0", column: "part_id", operator: "=", value: "1" },
      { id: "row-anchor-1", column: "code", operator: "=", value: "x" },
    ],
  );

  // On a branch where PK column `id` was renamed to `item_id`, representativeRowValue
  // skips the renamed PK column (via primary_key: true) and picks the non-PK column.
  const renamedBranchColumns = {
    columns: [
      {
        name: "item_id",
        type: "int4",
        nullable: false,
        default_value: null,
        primary_key: true,
        unique: false,
        description: null,
      },
      {
        name: "full_name",
        type: "text",
        nullable: false,
        default_value: null,
        primary_key: false,
        unique: false,
        description: null,
      },
    ],
  };
  assert.equal(
    representativeRowValue(
      {
        values: { item_id: "1", full_name: "Gamma" },
        row_anchor: singleAnchor,
        rowKey: null,
        branch_status: null,
        thread_count: 1,
      },
      renamedBranchColumns,
      ["item_id", "full_name"],
    ),
    "Gamma",
  );
});

test("displayRows derives canAnchor strictly from server row_anchor and never infers from rowKey", () => {
  const refColumns = productReferenceColumns(compositeDetail);
  const rows = displayRows(
    [
      // Original PK row (including deferrable PK with null rowKey) -> canAnchor: true
      {
        values: { code: "x", part: "1", amount: "10", label: "Original" },
        row_anchor: compositeAnchor,
        rowKey: null,
        branch_status: null,
        thread_count: 2,
      },
      // Issue branch device-added row (branch_status: "added", no row_anchor) -> canAnchor: false
      {
        values: { code: "y", part: "9", amount: "20", label: "Local only" },
        rowKey: {
          kind: "primary",
          columns: compositeAnchor.columns,
          values: ["9", "y"],
        },
        branch_status: "added",
        thread_count: 0,
      },
      // UNIQUE-only row (non-null rowKey, no row_anchor) -> canAnchor: false
      {
        values: { code: "u", part: "3", amount: "30", label: "Unique only" },
        rowKey: {
          kind: "unique",
          columns: [{ name: "code", type: "text" }],
          values: ["u"],
        },
        branch_status: null,
        thread_count: 0,
      },
      // Keyless row (null rowKey, no row_anchor) -> canAnchor: false
      {
        values: { code: "k", part: "4", amount: "40", label: "Keyless" },
        rowKey: null,
        branch_status: null,
        thread_count: 0,
      },
    ],
    refColumns,
  );
  assert.ok(rows);
  assert.deepEqual(
    rows.map((row) => ({
      canAnchor: row.canAnchor,
      threadCount: row.threadCount,
      branchStatus: row.branchStatus,
    })),
    [
      { canAnchor: true, threadCount: 2, branchStatus: undefined },
      { canAnchor: false, threadCount: 0, branchStatus: "added" },
      { canAnchor: false, threadCount: 0, branchStatus: undefined },
      { canAnchor: false, threadCount: 0, branchStatus: undefined },
    ],
  );

  // Renamed product FK column (`owner_id -> assignee_id`) with vacated name reused by a non-FK column:
  // displayRows renders member chip on `assignee_id` and leaves plain text on `owner_id`.
  const renamedFkDetail = {
    ...compositeDetail,
    columns: [
      ...compositeDetail.columns,
      {
        name: "assignee_id",
        type: "text",
        nullable: true,
        default_value: null,
        primary_key: false,
        unique: false,
        description: null,
      },
      {
        name: "owner_id",
        type: "text",
        nullable: true,
        default_value: null,
        primary_key: false,
        unique: false,
        description: null,
      },
    ],
    constraints: [
      {
        name: "fk_owner",
        kind: "foreign key",
        columns: ["assignee_id"],
        definition:
          "FOREIGN KEY (assignee_id) REFERENCES work_system.members(id)",
        references: {
          schema: "work_system",
          table: "members",
          columns: ["id"],
          on_delete: "SET NULL",
          on_update: "NO ACTION",
        },
      },
    ],
  };
  const renamedRendered = displayRows(
    [
      {
        values: {
          part: "1",
          code: "x",
          assignee_id: "m-1",
          owner_id: "plain note",
        },
        references: {
          assignee_id: {
            state: "visible",
            kind: "member",
            id: "m-1",
            label: "Author",
          },
        },
        row_anchor: compositeAnchor,
        rowKey: null,
        branch_status: null,
        thread_count: 0,
      },
    ],
    productReferenceColumns(renamedFkDetail),
  );
  assert.ok(renamedRendered);
  assert.deepEqual(renamedRendered[0].values.assignee_id, {
    reference: {
      kind: "member",
      label: "Author",
      access: "visible",
      avatarUrl: undefined,
    },
  });
  assert.equal(renamedRendered[0].values.owner_id, "plain note");
});

test("table-row-comments-state scopes requests and jumps per account+table without cross-account leakage", async () => {
  const ownerScope = tableRowCommentScope(
    { workspace: { id: "ws-1" }, member: { id: "owner" } },
    "workspace",
    "public",
    "items",
  );
  const readerScope = tableRowCommentScope(
    { workspace: { id: "ws-1" }, member: { id: "reader" } },
    "workspace",
    "public",
    "items",
  );
  const bus = new EventTarget();

  // Pending request consumed once and isolated by account scope.
  requestTableRowComment(
    ownerScope,
    { mode: "compose", anchor: compositeAnchor, summary: "Northwind" },
    bus,
  );
  assert.equal(consumeTableRowComment(readerScope), null);
  const consumed = consumeTableRowComment(ownerScope);
  assert.equal(consumed?.mode, "compose");
  assert.equal(consumed?.summary, "Northwind");
  assert.deepEqual(consumed?.anchor, compositeAnchor);
  assert.equal(consumeTableRowComment(ownerScope), null);

  // Header Comments click clears any unconsumed pending row request.
  requestTableRowComment(
    ownerScope,
    { mode: "filter", anchor: compositeAnchor },
    bus,
  );
  clearTableRowComment(ownerScope);
  assert.equal(consumeTableRowComment(ownerScope), null);

  // Replacement Drawer consumes the pending request before an older Drawer's listener can steal it.
  const stolenByOldDrawer = [];
  const stopOld = subscribeTableRowComment(
    ownerScope,
    (req) => stolenByOldDrawer.push(req),
    bus,
  );
  const replacement = requestTableRowComment(
    ownerScope,
    { mode: "compose", anchor: compositeAnchor, summary: "Northwind" },
    bus,
  );
  stopOld();
  assert.equal(stolenByOldDrawer.length, 0);
  const consumedByNewDrawer = consumeTableRowComment(
    ownerScope,
    replacement.id,
  );
  assert.equal(consumedByNewDrawer?.id, replacement.id);

  // Live subscription delivers to an already-mounted Drawer in the same scope when not replaced.
  const receivedOwner = [];
  const receivedReader = [];
  const stopOwner = subscribeTableRowComment(
    ownerScope,
    (req) => receivedOwner.push(req),
    bus,
  );
  const stopReader = subscribeTableRowComment(
    readerScope,
    (req) => receivedReader.push(req),
    bus,
  );
  requestTableRowComment(
    ownerScope,
    { mode: "filter", anchor: compositeAnchor, summary: "Northwind" },
    bus,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(receivedOwner.length, 1);
  assert.equal(receivedOwner[0].mode, "filter");
  assert.equal(receivedReader.length, 0);
  stopOwner();
  stopReader();

  // Row jump returns false when no Table tab is mounted, and true when mounted for that scope.
  assert.equal(jumpToTableRow(ownerScope, compositeAnchor, bus), false);
  const jumped = [];
  const stopJump = subscribeTableRowJump(
    ownerScope,
    (anchor) => jumped.push(anchor),
    bus,
  );
  assert.equal(jumpToTableRow(readerScope, compositeAnchor, bus), false);
  assert.equal(jumpToTableRow(ownerScope, compositeAnchor, bus), true);
  assert.deepEqual(jumped, [compositeAnchor]);
  stopJump();

  // Fallback highlight queue when navigating from a standalone comments tab.
  rememberTableRowHighlight(ownerScope, compositeAnchor);
  assert.equal(consumeTableRowHighlight(readerScope), null);
  assert.deepEqual(consumeTableRowHighlight(ownerScope), compositeAnchor);
  assert.equal(consumeTableRowHighlight(ownerScope), null);
});
