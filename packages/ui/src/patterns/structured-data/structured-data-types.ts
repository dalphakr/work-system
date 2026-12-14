/** Whether the local runtime is connected. Without it the data is read-only (08 DV-16). */
export type StructuredDataClient = "desktop" | "runtime-disconnected";

/** Original, or the data branch of an issue (08 DV-01). */
export type DataBranch =
  | { kind: "original" }
  | {
      kind: "issue";
      /** Issue ID such as `PRA-001`. */
      issueKey: string;
      title: string;
    };

/**
 * Why the data can't be edited right now, in the order of 08 DE-13. When
 * several apply, the first one wins. resolveEditBlock picks it.
 * runtime-disconnected: the app can't reach its local runtime (DV-16).
 * product-data: the `work_system` schema (DB-05).
 * view: a view or materialized view (DB-02).
 * read-only-connection: an external RDB connected with a user that can only read (DX-05).
 * not-member: the viewer hasn't joined the RDB (DP-04).
 * unsupported-definition: the server can't compute row changes for the table's definition (DE-13 5-1). Rows only.
 * row-tracking-pending: the server will attach row tracking to the table within a minute (DE-13 5-2).
 *   Editing and deleting existing rows only. Insert row and structure stay editable.
 * row-tracking-unavailable: the server can't attach row tracking to the table (DE-13 5-2). Same scope.
 * review-required: the Original branch of an RDB whose Require review is on (DE-10).
 */
export type DataEditBlock =
  | "runtime-disconnected"
  | "product-data"
  | "view"
  | "read-only-connection"
  | "not-member"
  | "unsupported-definition"
  | "row-tracking-pending"
  | "row-tracking-unavailable"
  | "review-required";

/** A table the data branch created or deleted (08 DV-06). */
export type DataBranchStatus = "added" | "deleted";

/**
 * A table or schema the data branch created, deleted, or renamed (08 DV-06, P-282).
 * A renamed one is listed by its new name.
 */
export type DataObjectStatus = DataBranchStatus | "renamed";

export type SchemaTable = {
  name: string;
  kind: "table" | "view";
  /** The table's COMMENT (08 DB-10). */
  description?: string;
  /** Postgres statistics estimate, shown with `~` (08 DB-11). */
  estimatedRows?: number | null;
  /** Authorized count for product views. */
  exactRows?: number;
  /** Top-level threads in the table's channel. */
  threadCount?: number;
  branchStatus?: DataObjectStatus;
  /** The name on the original branch, shown in the Renamed Tooltip. */
  previousName?: string;
};

export type DatabaseSchema = {
  name: string;
  /** `work_system`: product data, read-only and listed last with a lock (08 DB-05). */
  locked?: boolean;
  /** Tables and views in name order. */
  tables: SchemaTable[];
  /** Top-level threads in the schema's channel. */
  threadCount?: number;
  /** A deleted schema stays in the lists with Deleted, and so do its tables. */
  branchStatus?: DataObjectStatus;
  /** The name on the original branch, shown in the Renamed Tooltip. */
  previousName?: string;
};

export type DatabaseSource =
  | { kind: "built-in" }
  | {
      kind: "postgres";
      host?: string;
    };

/** An RDB the viewer can see (08 DB-01, DX). */
export type DatabaseSummary = {
  /** The name used by `connection=` in queries (08 DB-07). */
  name: string;
  displayName: string;
  source: DatabaseSource;
  visibility: "public" | "private";
  /** The viewer is a member of the RDB and can edit it (08 DP). */
  joined: boolean;
  /** Such as `PostgreSQL 16.4`. */
  serverVersion?: string;
  /** Require review (08 DE-10). Every RDB starts with it on. */
  reviewRequired: boolean;
  /** Connected with a user that can only read. */
  readOnly?: boolean;
  /** The server can't reach the RDB and retries every minute. */
  unavailable?: boolean;
  /** The RDB's structure couldn't be read. The menu shows Couldn't load schemas. */
  schemasFailed?: boolean;
  /**
   * Why the app can't change this RDB's structure now, such as DB-15 while the
   * SQL role is being set up. New table, New schema…, Rename…, and Delete schema…
   * are disabled with it as the Tooltip.
   */
  structureEditHint?: string;
  schemas: DatabaseSchema[];
};

/** How a column's values are shown and edited (08 DE-02). */
export type DataColumnKind =
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "timestamp"
  | "json"
  | "enum"
  | "reference";

export type DataColumnReference = {
  schema: string;
  table: string;
  column: string;
  /** The ON DELETE action, such as `SET NULL`. */
  onDelete?: string;
};

export type DataColumn = {
  name: string;
  /** Postgres type as shown, such as `bigint` or `timestamptz`. */
  type: string;
  kind: DataColumnKind;
  primaryKey?: boolean;
  /** The foreign key target. Values link to it (08 DQ-10). */
  references?: DataColumnReference;
  nullable?: boolean;
  unique?: boolean;
  /** Default expression, such as `now()`. */
  defaultValue?: string;
  /** The column's COMMENT (08 DB-10). */
  description?: string;
  /** Labels of an enum type. */
  enumValues?: string[];
};

/** A value that points at a row of `work_system` (08 DB-13). */
export type WorkSystemReference = {
  kind: "member" | "project" | "channel" | "thread" | "issue";
  /**
   * The member's name, the project or channel name, the first line of the
   * thread, or the Issue ID and title. Empty unless access is visible.
   */
  label: string;
  avatarUrl?: string;
  /** restricted: the viewer can't see the row. deleted: a thread with only its deletion mark left. */
  access: "visible" | "restricted" | "deleted";
};

/**
 * A cell value. Large numbers, dates, and JSON arrive as text in the form
 * Postgres prints them.
 */
export type DataValue =
  | string
  | number
  | boolean
  | null
  | { reference: WorkSystemReference };

export type DataRow = {
  /** Primary key values joined by `,` (08 화면의 주소). */
  key: string;
  /** Values by column name. */
  values: Record<string, DataValue>;
  /** A row the data branch added or deleted (08 DV-06). */
  branchStatus?: DataBranchStatus;
  /** Original values of the cells the data branch changed, by column name. */
  originalValues?: Record<string, DataValue>;
  /** Top-level threads pinned to the row. */
  threadCount: number;
  /** Whether this row has an original primary key that can anchor a row thread (08 DC-08). */
  canAnchor?: boolean;
};

/** A cell of the table, by the row's key and the column's name. */
export type DataCellPosition = {
  rowKey: string;
  column: string;
};

export type DataSort = {
  column: string;
  direction: "asc" | "desc";
};

export type DataFilterOperator =
  | "="
  | "≠"
  | ">"
  | "<"
  | "contains"
  | "is null"
  | "is not null";

/** A filter condition. Rows must match every condition (08 DQ-02). */
export type DataFilter = {
  id: string;
  column: string;
  operator: DataFilterOperator;
  /** Ignored by `is null` and `is not null`. */
  value: string;
};

export type TableIndex = {
  name: string;
  columns: string[];
  unique: boolean;
  /** Such as `btree`. */
  method: string;
};

export type TableConstraint = {
  name: string;
  kind: "primary key" | "foreign key" | "unique" | "check";
  /** As Postgres prints it, such as `CHECK (amount >= 0)`. */
  definition: string;
};

/** What a data change targets (08 DV-03). */
export type DataChangeTargetKind =
  | "table"
  | "schema"
  | "entity"
  | "metric-view";

/** Rows added, modified, and deleted. */
export type DataChangeCounts = {
  added: number;
  modified: number;
  deleted: number;
};

/** One target of data changes in a list (08 DR-06, the composer's PR type). */
export type DataChangeTarget = {
  id: string;
  kind: DataChangeTargetKind;
  /**
   * A view is a table-kind target (08 DV-03): its definition changes are structure
   * changes. It shows the `eye` icon, as views do in the sidebar.
   */
  tableKind?: "table" | "view";
  /** Table, schema, Entity, or Metric View name. */
  name: string;
  /** Display name of the RDB. */
  databaseName: string;
  /** Schema of a table. Leave it out for a schema, an Entity, or a Metric View. */
  schemaName?: string;
  counts: DataChangeCounts;
  /** The structure changed. It shows the `Schema` Badge. */
  schemaChanged?: boolean;
  /** Some changes don't apply to the original data (08 DR-13). It shows the `Conflict` Badge. */
  conflict?: boolean;
  /** The Agent that recorded the target's structure or definition change (08 DA-06). */
  recordedBy?: string;
};

export type DataDiffRowChange = "added" | "modified" | "deleted";

/**
 * Why a row change doesn't apply to the original data, in the rows of 08 DR-14.
 * modified: a changed column's original value differs from the recorded previous value.
 * modified-deleted: the modified row is gone from the original data.
 * deleted-modified: the deleted row changed in the original data.
 * added: the original data has a row with the same primary key.
 * key-exists: the new primary key of a modified row is already in the original data.
 * constraint: the result breaks a constraint.
 */
export type DataConflictKind =
  | "modified"
  | "modified-deleted"
  | "deleted-modified"
  | "added"
  | "key-exists"
  | "constraint";

export type DataConflict = {
  kind: DataConflictKind;
  /** Current values in the original data, by column. Leave it out when the row is gone. */
  originalValues?: Record<string, DataValue>;
  /** The broken constraint of a `constraint` conflict, such as `customers_name_key`. */
  constraint?: string;
};

/** One row of a data diff (08 DR-07). */
export type DataDiffRow = {
  /** The primary key value as text. */
  key: string;
  change: DataDiffRowChange;
  /** New values of an added or modified row, recorded values of a deleted row. */
  values: Record<string, DataValue>;
  /** Ordered columns of the key used to identify this row, including UNIQUE. */
  identityColumns?: string[];
  /** Recorded previous values of the columns a modified row changes. */
  previousValues?: Record<string, DataValue>;
  /** The Agent that recorded the change (08 DV-03). */
  recordedBy?: string;
  conflict?: DataConflict;
};

/** A column in the before and after lists of a structure change (08 DR-07). */
export type DataColumnChange = {
  name: string;
  change: "added" | "removed" | "modified" | "unchanged";
  /** Type and attributes before the change, such as `text NOT NULL`. Leave it out for an added column. */
  before?: string;
  /** Type and attributes after the change. Leave it out for a removed column. */
  after?: string;
};

export type DataStructureDiff = {
  columns: DataColumnChange[];
  tableDescription?: { before: string | null; after: string | null };
  edits?: DataStructureEdit[];
  /** DDL of the change, shown with `Show SQL`. */
  sql: string;
};

/** One labelled value before and after a structure change, such as `Schema` or `Definition`. */
export type DataStructureEdit = {
  label: string;
  column?: string;
  before: string | null;
  after: string | null;
  /** Shown when a side is null. Defaults to `None`. A description passes `No description`. */
  empty?: string;
  /** `sql` shows multi-line SQL, such as a view's SELECT, as a code block (08 DE-09). */
  format?: "text" | "sql";
};

export type DataDiffFilter = "all" | "added" | "modified" | "deleted";
