import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import type postgres from "postgres";
import {
  type BackfillLiveRow,
  type ColumnBackfill,
  snapshotLiveBackfillWitnesses,
  type VerifiedColumnBackfill,
} from "./column-backfill.ts";
import type { Transaction } from "./index.ts";
import {
  OrdinaryDdlGuardError,
  withCheckedOrdinaryDdlRead,
} from "./ordinary-ddl-read.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { readSignals } from "./read-signal.ts";
import {
  previewRetainedIndexes,
  retainedIndexSupported,
} from "./retained-indexes.ts";
import {
  type BranchTableRows,
  type Column as PreviewColumn,
  quote,
  type ReplayRow,
  relation,
  withRowReplay,
} from "./row-preview.ts";
import {
  type RowVersionsBaseline,
  readPrimaryKeys,
  readTableFilenode,
  scanVersionRuns,
} from "./row-versions.ts";
import { readSchemaOid } from "./schema-edit.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import {
  type ApprovedColumnAdd,
  type Baselines,
  createColumnAddSession,
  generatedDefault,
  inspectTarget,
  replayableColumn,
  replayColumnAdds,
  withoutReference,
} from "./table-column-add.ts";
import {
  type ApprovedDrop,
  type ApprovedNarrow,
  defaultSql,
  narrowColumn,
  narrowingType,
  observeColumnDrop,
} from "./table-column-drop.ts";
import { type CommentState, snapshot } from "./table-comment.ts";
import {
  createTableApplier,
  defaultExpression,
  type NewTable,
} from "./table-create-preview.ts";
import {
  type ApprovedIndexCreate,
  type ApprovedIndexDrop,
  checkIndexColumns,
  checkIndexNameAvailable,
  type IndexDefinition,
  type ObservedIndex,
  ordinaryIndexes,
} from "./table-index.ts";
import { columnInfo, type RenameState } from "./table-rename.ts";
import type { openWriteOverlay } from "./write-overlay.ts";

type Target = { schema: string; table: string };
type Patch = { type?: string; nullable?: boolean; defaultValue?: string };
type Column = {
  name: string;
  number: number | null;
  type: string;
  defaultValue: string | null;
  nullable: boolean;
};
type ColumnMeta = {
  column: Column;
  identity: boolean;
  primary: boolean;
  setNull: boolean;
  independent: boolean;
};
type AddColumn = NewTable["definition"]["columns"][number];
type State = { relationOid: number; definitionHash: string; column: Column };
export type ApprovedColumnAlteration = { before: State; after: State };
export type ApprovedColumnRename = {
  before: RenameState & { columnNumber: number };
  after: RenameState & { columnNumber: number };
};
export type ApprovedTableRename = {
  before: RenameState & { columnNumber?: undefined };
  after: RenameState & { columnNumber?: undefined };
};
export type ApprovedTableComment = {
  before: CommentState;
  after: CommentState;
};
export type ApprovedColumnEdit =
  | ApprovedColumnAdd
  | ApprovedColumnAlteration
  | ApprovedIndexCreate
  | ApprovedIndexDrop
  | ApprovedColumnRename
  | ApprovedTableRename
  | ApprovedDrop
  | ApprovedTableComment
  | ApprovedNarrow;
export type ColumnAddPreviewResult = {
  before: { relationOid: number; definitionHash: string; column: null };
  after: {
    relationOid: number;
    definitionHash: string;
    column: AddColumn;
    backfill?: ColumnBackfill;
  };
  structureReadAt: string;
};
export type ColumnAlterationPreviewResult = {
  before: State;
  after: State;
  structureReadAt: string;
};
export type IndexCreatePreviewResult = {
  before: { relationOid: number; definitionHash: string; index: null };
  after: {
    relationOid: number;
    definitionHash: string;
    index: IndexDefinition;
  };
  structureReadAt: string;
};
export type IndexDropPreviewResult = {
  before: {
    relationOid: number;
    definitionHash: string;
    index: ObservedIndex;
  };
  after: { relationOid: number; definitionHash: string; index: null };
  structureReadAt: string;
};
export type ColumnRenamePreviewResult = ApprovedColumnRename & {
  structureReadAt: string;
};
export type TableRenamePreviewResult = ApprovedTableRename & {
  structureReadAt: string;
};
export type ColumnDropPreviewResult = ApprovedDrop & {
  structureReadAt: string;
};
export type TableCommentPreviewResult = ApprovedTableComment & {
  structureReadAt: string;
};
export type ColumnNarrowPreviewResult = ApprovedNarrow & {
  structureReadAt: string;
};
export class ColumnRenameError extends Error {
  constructor(
    readonly reason: "not_found" | "taken",
    message: string,
  ) {
    super(message);
  }
}
export function isApprovedColumnAlteration(
  change: ApprovedColumnEdit,
): change is ApprovedColumnAlteration {
  return (
    !("keptValues" in change) &&
    !("description" in change.before) &&
    "column" in change.before &&
    change.before.column !== null &&
    typeof change.before.column === "object"
  );
}
export function isApprovedIndexCreate(
  change: ApprovedColumnEdit,
): change is ApprovedIndexCreate {
  return (
    "index" in change.before &&
    "index" in change.after &&
    change.before.index === null &&
    change.after.index !== null
  );
}
export function isApprovedIndexDrop(
  change: ApprovedColumnEdit,
): change is ApprovedIndexDrop {
  return (
    "index" in change.before &&
    "index" in change.after &&
    change.before.index !== null &&
    change.after.index === null
  );
}
export function isApprovedColumnRename(
  change: ApprovedColumnEdit,
): change is ApprovedColumnRename {
  return (
    "name" in change.before &&
    "name" in change.after &&
    change.before.columnNumber !== undefined &&
    change.after.columnNumber !== undefined
  );
}
export function isApprovedTableRename(
  change: ApprovedColumnEdit,
): change is ApprovedTableRename {
  return (
    "name" in change.before &&
    "name" in change.after &&
    change.before.columnNumber === undefined &&
    change.after.columnNumber === undefined
  );
}
export function isApprovedColumnDrop(
  change: ApprovedColumnEdit,
): change is ApprovedDrop {
  return (
    "keptValues" in change &&
    "column" in change.before &&
    change.before.column !== null &&
    "column" in change.after &&
    change.after.column === null
  );
}
export function isApprovedTableComment(
  change: ApprovedColumnEdit,
): change is ApprovedTableComment {
  return (
    !("keptValues" in change) &&
    "description" in change.before &&
    "description" in change.after &&
    !("name" in change.before)
  );
}
export function isApprovedColumnNarrow(
  change: ApprovedColumnEdit,
): change is ApprovedNarrow {
  return (
    "keptValues" in change &&
    "column" in change.before &&
    change.before.column !== null &&
    "column" in change.after &&
    change.after.column !== null
  );
}
const conflict = () => new OriginalInsertError("conflict");

// Only widenings that preserve every possible input are admitted here.
export function wideningType(from: string, requested: string) {
  const aliases: Record<string, string> = {
    int: "integer",
    int2: "smallint",
    int4: "integer",
    int8: "bigint",
  };
  const normalized = requested
    .trim()
    .toLowerCase()
    .replace(/^varchar(?=\(|$)/, "character varying");
  const name = Object.hasOwn(aliases, normalized)
    ? aliases[normalized]
    : normalized;
  if (!name) return;
  const integers = ["smallint", "integer", "bigint"];
  const src = integers.indexOf(from);
  if (src >= 0 && integers.indexOf(name) > src) return name;
  const length = (t: string) => {
    if (t === "text" || t === "character varying") return Infinity;
    const m = /^character varying\(([1-9]\d{0,7})\)$/.exec(t);
    return m && Number(m[1]) <= 10485760 ? Number(m[1]) : 0;
  };
  if (from !== name && length(from) > 0 && length(name) >= length(from))
    return name;
  return undefined;
}

export async function readColumn(
  conn: postgres.ISql,
  oid: number,
  name: string,
  changingType: boolean,
  droppedIndexOids: readonly number[] = [],
  options?: { allowRetainedIndexes?: boolean },
) {
  const allowRetainedIndexes = options?.allowRetainedIndexes === true;
  const [row] = await conn<
    {
      number: number;
      type: string;
      nullable: boolean;
      defaultValue: string | null;
      identity: boolean;
      primary: boolean;
      independent: boolean;
      setNull: boolean;
    }[]
  >`
    with supported_indexes as materialized (select i.indexrelid from pg_index i join pg_class idx on idx.oid=i.indexrelid
      where ${allowRetainedIndexes} and i.indrelid=${oid}::oid and ${retainedIndexSupported(conn)})
    select a.attnum::int as number,format_type(a.atttypid,a.atttypmod) as type,not a.attnotnull as nullable,
      pg_get_expr(d.adbin,d.adrelid) as "defaultValue",a.attidentity<>'' as identity,
      exists(select from pg_constraint k where k.conrelid=a.attrelid and k.contype='p' and a.attnum=any(k.conkey)) as primary,
      exists(select from pg_constraint k join pg_class parent on parent.oid=k.confrelid join pg_namespace n on n.oid=parent.relnamespace
        where k.conrelid=a.attrelid and k.contype='f' and a.attnum=any(k.conkey) and n.nspname='work_system_ref' and k.confdeltype='n') as "setNull"
      ,case when ${changingType} then a.atttypid in (20,21,23,25,1043) and a.attcollation=(select typcollation from pg_type where oid=a.atttypid)
        and not exists(select from pg_constraint c where c.conrelid=a.attrelid and c.contype<>'n' and not (c.contype='u' and c.conindid in (select indexrelid from supported_indexes)) and a.attnum=any(c.conkey))
        and not exists(select from pg_depend dependency where dependency.classid='pg_attrdef'::regclass
          and dependency.objid=d.oid and dependency.deptype='n' and dependency.refobjid>=16384)
        and not exists(select from pg_depend dep
          where dep.refclassid='pg_class'::regclass and dep.refobjid=a.attrelid and
          (dep.refobjsubid=a.attnum or dep.refobjsubid=0 and dep.classid='pg_rewrite'::regclass)
          and not (dep.classid='pg_attrdef'::regclass and dep.objid=coalesce(d.oid,0))
          and not (dep.classid='pg_constraint'::regclass and exists(select from pg_constraint k where k.oid=dep.objid and k.conrelid=a.attrelid and (k.contype='n' or (k.contype='u' and k.conindid in (select indexrelid from supported_indexes)))))
          and not (dep.classid='pg_class'::regclass and dep.objid=any(${droppedIndexOids}::oid[]))
          and not (dep.classid='pg_class'::regclass and dep.objid in (select indexrelid from supported_indexes))
        ) else false end as independent
    from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid=${oid}::oid and a.attname::text=${name} and a.attnum>0 and not a.attisdropped and a.attgenerated=''`.signal(
    readSignals.get(conn),
  );
  if (!row) throw conflict();
  const { identity, primary, setNull, independent, ...column } = row;
  return {
    column: { ...column, name },
    identity,
    primary,
    setNull,
    independent,
  };
}

function independentAddedType(type: string) {
  return /^(?:smallint|integer|bigint|text|character varying(?:\([1-9]\d{0,7}\))?)$/.test(
    type,
  );
}
function constantAddedDefault(value: string) {
  return (
    !value ||
    /^'(?:[^']|'')*'$/su.test(value) ||
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
    /^(?:null|true|false)$/i.test(value)
  );
}
function narrowerVarchar(prev: string | undefined, next: string) {
  const len = (t: string) => {
    const m = /^character varying\(([1-9]\d{0,7})\)$/u.exec(t);
    return m ? Number(m[1]) : Infinity;
  };
  return prev && len(prev) < len(next) ? prev : next;
}
function addedColumnMeta(col: AddColumn): ColumnMeta {
  const defaultTrimmed = col.defaultValue.trim();
  const identity = /^generated by default as identity$/i.test(defaultTrimmed);
  return {
    column: {
      name: col.name,
      number: null,
      type: col.type,
      defaultValue: identity ? null : defaultTrimmed || null,
      nullable: col.nullable,
    },
    identity,
    primary: col.primaryKey,
    setNull:
      col.references?.schema === "work_system" &&
      col.references.onDelete === "SET NULL",
    independent:
      !identity &&
      !col.primaryKey &&
      !col.unique &&
      !col.references &&
      independentAddedType(col.type),
  };
}

function sameColumn(a: Column, b: Column) {
  return (
    a.number === b.number &&
    a.name === b.name &&
    a.type === b.type &&
    a.nullable === b.nullable &&
    a.defaultValue === b.defaultValue
  );
}
function actions(old: Column, next: Column, meta: ColumnMeta, name: string) {
  const prefix = `alter column ${quote(name)}`;
  const statements: string[] = [];
  if (old.name !== next.name || old.number !== next.number) throw conflict();
  if (old.type !== next.type) {
    if (
      !meta.independent ||
      meta.identity ||
      meta.primary ||
      old.nullable !== next.nullable ||
      old.defaultValue !== next.defaultValue
    )
      throw new SqlPolicyError(
        "Choose a column without dependent keys, rules or expressions.",
      );
    const type = wideningType(old.type, next.type);
    if (type !== next.type) throw conflict();
    return `${prefix} type ${type}`;
  }
  if (old.defaultValue !== next.defaultValue) {
    if (meta.identity)
      throw new SqlPolicyError("An identity column owns its default.");
    statements.push(
      next.defaultValue === null
        ? `${prefix} drop default`
        : `${prefix} set default ${defaultExpression(next.defaultValue)}`,
    );
  }
  if (old.nullable !== next.nullable) {
    if (next.nullable && (meta.primary || meta.identity))
      throw new SqlPolicyError("This column must retain NOT NULL.");
    if (!next.nullable && meta.setNull)
      throw new SqlPolicyError(
        "A column with a Work System SET NULL reference must allow NULL.",
      );
    statements.push(`${prefix} ${next.nullable ? "drop" : "set"} not null`);
  }
  if (!statements.length)
    throw new SqlPolicyError(
      "Choose a different column default or NULL setting.",
    );
  return statements.join(", ");
}

export type ColumnEditRequest =
  | { kind: "add"; column: AddColumn; expected?: ApprovedColumnAdd }
  | {
      kind: "alter";
      column: string;
      patch: Patch;
      expected?: ApprovedColumnAlteration;
    }
  | {
      kind: "indexCreate";
      index: string;
      columns: string[];
      expected?: ApprovedIndexCreate;
    }
  | {
      kind: "indexDrop";
      index: string;
      expected?: ApprovedIndexDrop;
    }
  | {
      kind: "columnRename";
      column: string;
      newName: string;
      expected?: ApprovedColumnRename;
    }
  | {
      kind: "columnDrop";
      column: string;
      budget: number;
      expected?: ApprovedDrop;
    }
  | {
      kind: "comment";
      column?: string;
      description: string | null;
      expected?: ApprovedTableComment;
    }
  | {
      kind: "columnNarrow";
      column: string;
      type: string;
      budget: number;
      expected?: ApprovedNarrow;
    }
  | {
      kind: "tableRename";
      from: string;
      to: string;
      expected?: ApprovedTableRename;
    };

export type ColumnBackfillPreviewOptions = {
  liveRows?: readonly BackfillLiveRow[];
  keyColumnNumbers?: readonly number[];
  verifiedBackfills?: ReadonlyMap<
    ApprovedColumnAdd,
    VerifiedColumnBackfill | null
  >;
};

export type PreviewColumnEditOptions = {
  occupiedRelationNames?: ReadonlySet<string>;
  dropTableName?: (step: ApprovedDrop | ApprovedNarrow) => string;
  branchTable?: string;
  recordedSchema?: string;
  stepSchema?: (step: ApprovedColumnEdit) => string;
  resolveRefSchema?: (schema: string) => string;
  expectedSchemaOid?: number;
};

/** Replay recorded column additions, alterations, renames, drops, narrowings,
 * comments and index edits in recorded order on one guarded snapshot and
 * overlay, then validate the requested next edit. */
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "add" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<ColumnAddPreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "alter" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<ColumnAlterationPreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "indexCreate" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<IndexCreatePreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "indexDrop" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<IndexDropPreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "columnRename" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<ColumnRenamePreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "columnDrop" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<ColumnDropPreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "comment" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<TableCommentPreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "columnNarrow" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<ColumnNarrowPreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: Extract<ColumnEditRequest, { kind: "tableRename" }>,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<TableRenamePreviewResult>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: ColumnEditRequest,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
): Promise<
  | ColumnAddPreviewResult
  | ColumnAlterationPreviewResult
  | IndexCreatePreviewResult
  | IndexDropPreviewResult
  | ColumnRenamePreviewResult
  | TableRenamePreviewResult
  | ColumnDropPreviewResult
  | TableCommentPreviewResult
  | ColumnNarrowPreviewResult
>;
export function previewColumnEdit(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  request: ColumnEditRequest,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  verified?: (step: ApprovedColumnEdit) => void,
  dropBudget?: (drop: ApprovedDrop | ApprovedNarrow) => number,
  backfillOptions?: ColumnBackfillPreviewOptions,
  outgoingBranchRows?: readonly BranchTableRows[],
  options?: PreviewColumnEditOptions,
) {
  const priorAdds = prior.filter(
    (c): c is ApprovedColumnAdd =>
      !isApprovedColumnNarrow(c) &&
      !isApprovedColumnDrop(c) &&
      !isApprovedColumnAlteration(c) &&
      !isApprovedIndexCreate(c) &&
      !isApprovedIndexDrop(c) &&
      !isApprovedColumnRename(c) &&
      !isApprovedTableRename(c) &&
      !isApprovedTableComment(c),
  );
  const replayableEntries = rows.length
    ? priorAdds
        .map((c) => ({
          original: c,
          stripped: withoutReference(c),
        }))
        .filter((e) => replayableColumn(e.stripped, true))
    : [];
  const replayableAdds = replayableEntries.map((e) => e.stripped);
  const replayBackfills = new Map<
    ApprovedColumnAdd,
    VerifiedColumnBackfill | null
  >();
  for (const e of replayableEntries) {
    if (backfillOptions?.verifiedBackfills?.has(e.original)) {
      replayBackfills.set(
        e.stripped,
        backfillOptions.verifiedBackfills.get(e.original) ?? null,
      );
    }
  }
  const materializedAdded = new Set(
    replayableAdds.map((c) => c.after.column.name),
  );
  async function calculate(scratch: postgres.ISql, data: postgres.ISql) {
    if (options?.expectedSchemaOid !== undefined) {
      const actualOid = await readSchemaOid(source, target.schema);
      if (actualOid !== options.expectedSchemaOid) throw conflict();
    }
    const original = await inspectTarget(source, target);
    const binding = {
      relationOid: original.relationOid,
      definitionHash: original.definitionHash,
    };
    const compiler = await createTableApplier(
      source,
      scratch,
      "overlay",
      undefined,
      undefined,
      outgoingBranchRows,
    );
    const perRow = [
      ...(request.kind === "add" ? [request.column] : []),
      ...priorAdds.map((c) => c.after.column),
    ].some(generatedDefault);
    const adder = createColumnAddSession(
      source,
      scratch,
      data,
      target,
      original,
      compiler,
      perRow,
      backfillOptions?.liveRows,
      backfillOptions?.keyColumnNumbers,
      options?.resolveRefSchema,
      outgoingBranchRows,
    );
    const added = new Map<string, ColumnMeta>();
    const addedInitialValue = new Map<
      string,
      { constant: true; value: string | null } | { constant: false }
    >();
    const projected = new Map<string, Column>();
    const narrowedValues = new Map<string, string>();
    const createdIndexes = new Map<string, string[]>();
    const constraintIndexes = new Set<string>();
    const droppedOriginalIndexes = new Map<string, number>();
    const renamedToPhysical = new Map<string, string>();
    const physicalToCurrent = new Map<string, string>();
    const droppedPhysical = new Set<string>();
    const droppedNumbers = new Set<number>();
    const backfillKeyPhysical = new Set<string>();
    const backfillKeyNumbers = new Set<number>();
    const addedSelfReferences = new Set<string>();
    let tableDescription: string | null = original.description;
    let tableDescriptionChanged = false;
    let currentTableName = target.table;
    const columnDescriptions = new Map<string, string | null>();
    const origColumnDescriptions = new Map<string, string | null>();
    let exactOnly = true;
    const assertBackfillKeysNotDropped = (
      backfill: ApprovedColumnAdd["after"]["backfill"],
    ) => {
      if (!backfill?.rows.length) return;
      if (backfill.keyColumnNumbers?.some((n) => droppedNumbers.has(n)))
        throw conflict();
      for (const row of backfill.rows) {
        if (row.rowKey.columns.some((c) => droppedPhysical.has(c.name)))
          throw conflict();
      }
    };
    const recordBackfillKeys = (
      backfill: ApprovedColumnAdd["after"]["backfill"],
    ) => {
      if (!backfill?.rows.length) return;
      for (const n of backfill.keyColumnNumbers ?? [])
        backfillKeyNumbers.add(n);
      for (const row of backfill.rows) {
        for (const c of row.rowKey.columns) backfillKeyPhysical.add(c.name);
      }
    };
    const physicalColumnOf = (currentName: string) => {
      if (added.has(currentName)) return undefined;
      const renamed = renamedToPhysical.get(currentName);
      if (renamed !== undefined) return renamed;
      if (
        droppedPhysical.has(currentName) ||
        physicalToCurrent.has(currentName)
      )
        return undefined;
      return currentName;
    };
    const currentColumnOf = (physicalName: string) =>
      physicalToCurrent.get(physicalName) ?? physicalName;
    async function alterStep(
      column: string,
      requested: Patch,
      approved?: ApprovedColumnAlteration,
    ): Promise<ColumnAlterationPreviewResult> {
      const addedMeta = added.get(column);
      let baseMeta: ColumnMeta;
      let physical: string | undefined;
      if (addedMeta) {
        baseMeta = addedMeta;
      } else {
        physical = physicalColumnOf(column);
        if (!physical) throw conflict();
        const found = await readColumn(
          source,
          binding.relationOid,
          physical,
          requested.type !== undefined ||
            Boolean(
              approved &&
                approved.before.column.type !== approved.after.column.type,
            ),
          [...droppedOriginalIndexes.values()],
        );
        baseMeta = { ...found, column: { ...found.column, name: column } };
      }
      const hasActiveCreatedIndex = [...createdIndexes.values()].some((cols) =>
        cols.includes(column),
      );
      const meta = hasActiveCreatedIndex
        ? { ...baseMeta, independent: false }
        : baseMeta;
      const key = addedMeta ? `added:${column}` : `orig:${physical}`;
      const priorProjected = projected.get(key);
      const old = priorProjected
        ? { ...priorProjected, name: column }
        : meta.column;
      const next = { ...old };
      if (requested.type !== undefined) {
        const widened = wideningType(old.type, requested.type);
        if (!widened)
          throw new SqlPolicyError(
            "This conversion requires a separate review of retained values.",
          );
        next.type = widened;
      }
      if (requested.defaultValue !== undefined)
        next.defaultValue = requested.defaultValue.trim() || null;
      if (requested.nullable !== undefined) next.nullable = requested.nullable;
      if (approved) {
        if (
          approved.before.relationOid !== binding.relationOid ||
          approved.before.definitionHash !== binding.definitionHash ||
          approved.after.relationOid !== binding.relationOid ||
          approved.after.definitionHash !== binding.definitionHash ||
          !sameColumn(approved.before.column, old)
        )
          throw conflict();
        Object.assign(next, approved.after.column);
      }
      const ddl = actions(old, next, meta, "value");
      if (old.type !== next.type)
        await compiler.columnType(next.type, target.schema);
      const table = quote(
        `column_settings_${randomUUID().replaceAll("-", "")}`,
      );
      const type = await compiler.columnType(old.type, target.schema);
      await scratch.unsafe(`create temp table ${table} (value ${type})`);
      if (old.nullable && !next.nullable) {
        const hasNulls =
          addedMeta && !materializedAdded.has(column)
            ? await adder.hasNull(column)
            : (
                await data
                  .unsafe(
                    `select 1 from only ${relation(target)} where ${quote(physical ?? column)} is null limit 1`,
                  )
                  .signal(readSignals.get(source))
              ).length > 0;
        if (hasNulls) await scratch.unsafe(`insert into ${table} values(null)`);
      }
      await scratch.unsafe(`alter table ${table} ${ddl}`);
      exactOnly = false;
      projected.set(key, next);
      if (approved) verified?.(approved);
      return {
        before: { ...binding, column: old },
        after: { ...binding, column: next },
        structureReadAt: original.at,
      };
    }
    async function indexCreateStep(
      index: string,
      columns: string[],
      approved?: ApprovedIndexCreate,
    ): Promise<IndexCreatePreviewResult> {
      if (
        !columns.length ||
        columns.length > 32 ||
        new Set(columns).size !== columns.length
      )
        throw new SqlPolicyError(
          "Choose an independent non-unique B-tree index on ordinary table columns.",
        );
      const addedCols = columns.filter((name) => added.has(name));
      const originalCols = columns.filter((name) => !added.has(name));
      if (originalCols.length) {
        const physicalOriginalCols = originalCols.map((name) => {
          const physical = physicalColumnOf(name);
          if (!physical)
            throw new SqlPolicyError(
              "Choose an independent non-unique B-tree index on ordinary table columns.",
            );
          return physical;
        });
        await checkIndexColumns(
          source,
          binding.relationOid,
          physicalOriginalCols,
        );
      }
      if (addedCols.length) {
        const oid = await adder.probeOid();
        if (!oid) throw conflict();
        await checkIndexColumns(scratch, oid, addedCols);
      }
      await checkIndexNameAvailable(source, target.schema, index, [
        ...droppedOriginalIndexes.values(),
      ]);
      if (
        createdIndexes.has(index) ||
        constraintIndexes.has(index) ||
        options?.occupiedRelationNames?.has(index)
      )
        throw new SqlPolicyError("A relation with this name already exists.");
      if (approved) {
        if (
          approved.before.relationOid !== binding.relationOid ||
          approved.before.definitionHash !== binding.definitionHash ||
          approved.before.index !== null ||
          approved.after.relationOid !== binding.relationOid ||
          approved.after.definitionHash !== binding.definitionHash ||
          approved.after.index.name !== index ||
          approved.after.index.columns.length !== columns.length ||
          approved.after.index.columns.some((col, i) => col !== columns[i])
        )
          throw conflict();
        verified?.(approved);
      }
      exactOnly = false;
      createdIndexes.set(index, [...columns]);
      return {
        before: { ...binding, index: null },
        after: { ...binding, index: { name: index, columns: [...columns] } },
        structureReadAt: original.at,
      };
    }
    async function indexDropStep(
      index: string,
      approved?: ApprovedIndexDrop,
    ): Promise<IndexDropPreviewResult> {
      let observed: ObservedIndex;
      const createdCols = createdIndexes.get(index);
      if (createdCols) {
        observed = {
          name: index,
          columns: [...createdCols],
          indexOid: null,
        };
      } else {
        if (droppedOriginalIndexes.has(index) || constraintIndexes.has(index))
          throw new SqlPolicyError(
            "Choose an independent non-unique B-tree index on ordinary table columns.",
          );
        const [found] = await ordinaryIndexes(
          source,
          binding.relationOid,
          index,
        );
        if (!found)
          throw new SqlPolicyError(
            "Choose an independent non-unique B-tree index on ordinary table columns.",
          );
        observed = {
          ...found,
          columns: found.columns.map(currentColumnOf),
        };
      }
      if (approved) {
        if (
          approved.before.relationOid !== binding.relationOid ||
          approved.before.definitionHash !== binding.definitionHash ||
          approved.after.relationOid !== binding.relationOid ||
          approved.after.definitionHash !== binding.definitionHash ||
          approved.after.index !== null ||
          approved.before.index.name !== observed.name ||
          approved.before.index.indexOid !== observed.indexOid ||
          approved.before.index.columns.length !== observed.columns.length ||
          approved.before.index.columns.some(
            (col, i) => col !== observed.columns[i],
          )
        )
          throw conflict();
        verified?.(approved);
      }
      exactOnly = false;
      if (createdCols) createdIndexes.delete(index);
      else if (observed.indexOid !== null)
        droppedOriginalIndexes.set(index, observed.indexOid);
      return {
        before: { ...binding, index: observed },
        after: { ...binding, index: null },
        structureReadAt: original.at,
      };
    }
    async function columnRenameStep(
      column: string,
      newName: string,
      approved?: ApprovedColumnRename,
    ): Promise<ColumnRenamePreviewResult> {
      if (column === newName)
        throw approved
          ? conflict()
          : new SqlPolicyError("Choose a different column name.");
      const physical = physicalColumnOf(column);
      const col = physical
        ? await columnInfo(source, binding.relationOid, physical)
        : undefined;
      if (!physical || !col || col.num < 1 || col.inherited > 0) {
        if (approved) throw conflict();
        throw new ColumnRenameError(
          "not_found",
          "Editable table or column not found.",
        );
      }
      if (original.names.has(newName)) {
        if (approved) throw conflict();
        throw new ColumnRenameError(
          "taken",
          "The destination name is already in use.",
        );
      }
      if (approved) {
        if (
          approved.before.relationOid !== binding.relationOid ||
          approved.after.relationOid !== binding.relationOid ||
          approved.before.columnNumber !== col.num ||
          approved.after.columnNumber !== col.num ||
          approved.before.name !== column ||
          approved.after.name !== newName ||
          approved.before.description !== tableDescription ||
          approved.after.description !== tableDescription ||
          approved.before.definitionHash !== approved.after.definitionHash
        )
          throw conflict();
        let hashOk = approved.before.definitionHash === binding.definitionHash;
        if (
          !hashOk &&
          exactOnly &&
          (physicalToCurrent.size > 0 || origColumnDescriptions.size > 0)
        ) {
          const projectedSnap = await snapshot(source, target, {
            columns: origColumnDescriptions,
            names: physicalToCurrent,
            ...(tableDescriptionChanged && { table: tableDescription }),
          });
          hashOk =
            projectedSnap?.state.definitionHash ===
            approved.before.definitionHash;
        }
        if (!hashOk) throw conflict();
        verified?.(approved);
      }
      original.names.delete(column);
      original.names.add(newName);
      renamedToPhysical.delete(column);
      if (newName === physical) physicalToCurrent.delete(physical);
      else {
        renamedToPhysical.set(newName, physical);
        physicalToCurrent.set(physical, newName);
      }
      for (const [idx, cols] of createdIndexes)
        if (cols.includes(column))
          createdIndexes.set(
            idx,
            cols.map((c) => (c === column ? newName : c)),
          );
      const state = {
        relationOid: binding.relationOid,
        definitionHash: binding.definitionHash,
        description: tableDescription,
        columnNumber: col.num,
      };
      return {
        before: { ...state, name: column },
        after: { ...state, name: newName },
        structureReadAt: original.at,
      };
    }
    async function tableRenameStep(
      from: string,
      to: string,
      approved?: ApprovedTableRename,
    ): Promise<TableRenamePreviewResult> {
      if (from === to)
        throw approved
          ? conflict()
          : new SqlPolicyError("Choose a different table name.");
      if (from !== currentTableName) throw conflict();
      if (approved) {
        if (
          approved.before.relationOid !== binding.relationOid ||
          approved.after.relationOid !== binding.relationOid ||
          approved.before.columnNumber !== undefined ||
          approved.after.columnNumber !== undefined ||
          approved.before.name !== from ||
          approved.after.name !== to ||
          approved.before.description !== tableDescription ||
          approved.after.description !== tableDescription ||
          approved.before.definitionHash !== approved.after.definitionHash
        )
          throw conflict();
        let hashOk = approved.before.definitionHash === binding.definitionHash;
        if (
          !hashOk &&
          exactOnly &&
          (physicalToCurrent.size > 0 || origColumnDescriptions.size > 0)
        ) {
          const projectedSnap = await snapshot(source, target, {
            columns: origColumnDescriptions,
            names: physicalToCurrent,
            ...(tableDescriptionChanged && { table: tableDescription }),
          });
          hashOk =
            projectedSnap?.state.definitionHash ===
            approved.before.definitionHash;
        }
        if (!hashOk) throw conflict();
        verified?.(approved);
      }
      currentTableName = to;
      const state = {
        relationOid: binding.relationOid,
        definitionHash: binding.definitionHash,
        description: tableDescription,
      };
      return {
        before: { ...state, name: from },
        after: { ...state, name: to },
        structureReadAt: original.at,
      };
    }
    async function columnDropStep(
      column: string,
      budget: number,
      approved?: ApprovedDrop,
      dropRecordedSchema?: string,
    ): Promise<ColumnDropPreviewResult> {
      const physical = physicalColumnOf(column);
      if (!physical) {
        if (approved) throw conflict();
        throw new SqlPolicyError(
          "The column and its row keys must support value retention.",
        );
      }
      if (
        [...createdIndexes.values()].some((cols) => cols.includes(column)) ||
        addedSelfReferences.has(physical)
      ) {
        if (approved) throw conflict();
        throw new SqlPolicyError(
          "The column and its row keys must support value retention.",
        );
      }
      const proj = projected.get(`orig:${physical}`);
      const hasProjectedDescription = columnDescriptions.has(
        `orig:${physical}`,
      );
      const narrowedCap = narrowedValues.get(`orig:${physical}`);
      const displayTableName = approved
        ? (options?.dropTableName?.(approved) ?? currentTableName)
        : (options?.branchTable ?? currentTableName);
      const observed = await observeColumnDrop(source, target, column, budget, {
        physicalName: physical,
        displayTableName,
        renamedColumns: physicalToCurrent,
        droppedIndexOids: [...droppedOriginalIndexes.values()],
        ...(dropRecordedSchema !== undefined && {
          recordedSchema: dropRecordedSchema,
        }),
        ...(proj && {
          projectedColumn: {
            type: proj.type,
            nullable: proj.nullable,
            defaultValue: proj.defaultValue,
          },
        }),
        ...(hasProjectedDescription && {
          projectedDescription:
            columnDescriptions.get(`orig:${physical}`) ?? null,
        }),
        ...(narrowedCap && { valueCastType: narrowedCap }),
      });
      if (
        backfillKeyPhysical.has(physical) ||
        backfillKeyNumbers.has(observed.before.column.number)
      )
        throw conflict();
      if (approved) {
        if (
          !equal(observed.before, approved.before) ||
          !equal(observed.after, approved.after) ||
          !equal(observed.keptValues, approved.keptValues)
        )
          throw conflict();
        verified?.(approved);
      }
      exactOnly = false;
      droppedPhysical.add(physical);
      droppedNumbers.add(observed.before.column.number);
      original.names.delete(column);
      renamedToPhysical.delete(column);
      physicalToCurrent.delete(physical);
      projected.delete(`orig:${physical}`);
      columnDescriptions.delete(`orig:${physical}`);
      origColumnDescriptions.delete(physical);
      narrowedValues.delete(`orig:${physical}`);
      return observed;
    }
    async function commentStep(
      column: string | undefined,
      description: string | null,
      approved?: ApprovedTableComment,
    ): Promise<TableCommentPreviewResult> {
      const nextDescription = description || null;
      let before: CommentState;
      let physical: string | undefined;
      if (column === undefined) {
        before = {
          relationOid: binding.relationOid,
          definitionHash: binding.definitionHash,
          description: tableDescription,
        };
      } else {
        const addedMeta = added.get(column);
        if (addedMeta) {
          const key = `added:${column}`;
          const currentDescription = columnDescriptions.has(key)
            ? (columnDescriptions.get(key) ?? null)
            : null;
          before = {
            relationOid: binding.relationOid,
            definitionHash: binding.definitionHash,
            description: currentDescription,
            column: {
              name: column,
              number: null,
              tableDescription,
            },
          };
        } else {
          physical = physicalColumnOf(column);
          const col = physical
            ? await columnInfo(source, binding.relationOid, physical)
            : undefined;
          if (!physical || !col || col.num < 1) {
            if (approved) throw conflict();
            throw new ColumnRenameError(
              "not_found",
              "Editable table or column not found.",
            );
          }
          const key = `orig:${physical}`;
          let currentDescription: string | null;
          if (columnDescriptions.has(key)) {
            currentDescription = columnDescriptions.get(key) ?? null;
          } else {
            const [descRow] = await source<
              { description: string | null }[]
            >`select col_description(${binding.relationOid}::oid,${col.num}) as description`.signal(
              readSignals.get(source),
            );
            currentDescription = descRow?.description ?? null;
          }
          before = {
            relationOid: binding.relationOid,
            definitionHash: binding.definitionHash,
            description: currentDescription,
            column: {
              name: column,
              number: col.num,
              tableDescription,
            },
          };
        }
      }
      const after: CommentState = {
        ...before,
        description: nextDescription,
      };
      if (approved) {
        if (
          approved.before.relationOid !== before.relationOid ||
          approved.after.relationOid !== before.relationOid ||
          approved.before.definitionHash !== approved.after.definitionHash ||
          approved.before.description !== before.description ||
          approved.after.description !== nextDescription ||
          approved.after.description === "" ||
          (approved.before.column === undefined) !==
            (before.column === undefined) ||
          (approved.after.column === undefined) !==
            (before.column === undefined) ||
          approved.before.column?.name !== before.column?.name ||
          approved.after.column?.name !== before.column?.name ||
          approved.before.column?.number !== before.column?.number ||
          approved.after.column?.number !== before.column?.number ||
          approved.before.column?.tableDescription !==
            before.column?.tableDescription ||
          approved.after.column?.tableDescription !==
            before.column?.tableDescription
        )
          throw conflict();
        let hashOk = approved.before.definitionHash === binding.definitionHash;
        if (!hashOk && exactOnly && before.column?.number !== null) {
          const projectedSnap = await snapshot(
            source,
            { ...target, ...(column !== undefined && { column }) },
            {
              columns: origColumnDescriptions,
              names: physicalToCurrent,
              ...(tableDescriptionChanged && { table: tableDescription }),
            },
          );
          hashOk =
            projectedSnap?.state.definitionHash ===
            approved.before.definitionHash;
        }
        if (!hashOk) throw conflict();
        verified?.(approved);
      }
      if (column === undefined) {
        tableDescription = nextDescription;
        tableDescriptionChanged = true;
      } else if (physical !== undefined) {
        columnDescriptions.set(`orig:${physical}`, nextDescription);
        origColumnDescriptions.set(physical, nextDescription);
      } else {
        columnDescriptions.set(`added:${column}`, nextDescription);
      }
      return {
        before,
        after,
        structureReadAt: original.at,
      };
    }
    async function columnNarrowStep(
      column: string,
      requestedType: string,
      budget: number,
      approved?: ApprovedNarrow,
      narrowRecordedSchema?: string,
    ): Promise<ColumnNarrowPreviewResult> {
      const unsupportedNarrow = () =>
        approved
          ? conflict()
          : new SqlPolicyError(
              "The column and its row keys must support value retention.",
            );
      const displayTableName = approved
        ? (options?.dropTableName?.(approved) ?? currentTableName)
        : (options?.branchTable ?? currentTableName);
      const addedMeta = added.get(column);
      let key: string;
      let narrowed: ColumnNarrowPreviewResult;
      if (addedMeta) {
        const init = addedInitialValue.get(column);
        if (!addedMeta.independent || !init?.constant)
          throw unsupportedNarrow();
        key = `added:${column}`;
        const old = projected.get(key) ?? addedMeta.column;
        const nextType = narrowingType(old.type, requestedType);
        if (!nextType) throw unsupportedNarrow();
        let constVal = init.value;
        const narrowedCap = narrowedValues.get(key);
        if (constVal !== null && narrowedCap) {
          const [casted] = await scratch.unsafe<{ v: string | null }[]>(
            `select ($1::text::${narrowedCap})::text as v`,
            [constVal],
          );
          constVal = casted?.v ?? null;
        }
        const observed = await observeColumnDrop(
          source,
          target,
          column,
          budget,
          {
            displayTableName,
            allowRetainedIndexes: true,
            renamedColumns: physicalToCurrent,
            ...(narrowRecordedSchema !== undefined && {
              recordedSchema: narrowRecordedSchema,
            }),
            addedColumn: {
              column: {
                name: column,
                number: null,
                type: old.type,
                nullable: old.nullable,
                defaultValue: old.defaultValue,
                description: columnDescriptions.has(key)
                  ? (columnDescriptions.get(key) ?? null)
                  : null,
              },
              constantValue: constVal,
            },
          },
        );
        narrowed = narrowColumn(observed, requestedType);
      } else {
        const physical = physicalColumnOf(column);
        if (!physical || addedSelfReferences.has(physical))
          throw unsupportedNarrow();
        key = `orig:${physical}`;
        const proj = projected.get(key);
        const narrowedCap = narrowedValues.get(key);
        const hasProjectedDescription = columnDescriptions.has(key);
        const observed = await observeColumnDrop(
          source,
          target,
          column,
          budget,
          {
            physicalName: physical,
            displayTableName,
            allowRetainedIndexes: true,
            renamedColumns: physicalToCurrent,
            droppedIndexOids: [...droppedOriginalIndexes.values()],
            ...(narrowRecordedSchema !== undefined && {
              recordedSchema: narrowRecordedSchema,
            }),
            ...(proj && {
              projectedColumn: {
                type: proj.type,
                nullable: proj.nullable,
                defaultValue: proj.defaultValue,
              },
            }),
            ...(hasProjectedDescription && {
              projectedDescription: columnDescriptions.get(key) ?? null,
            }),
            ...(narrowedCap && { valueCastType: narrowedCap }),
          },
        );
        narrowed = narrowColumn(observed, requestedType);
        const types = new Map<string, string>();
        for (const [key, cap] of narrowedValues)
          if (key.startsWith("orig:")) types.set(key.slice(5), cap);
        types.set(physical, narrowed.after.column.type);
        await previewRetainedIndexes(
          source,
          scratch,
          target,
          binding.relationOid,
          observed.before.column.number,
          types,
          [...droppedOriginalIndexes.values()],
        );
      }
      if (narrowed.before.column.defaultValue !== null) {
        const temp = quote(`column_narrow_${randomUUID().replaceAll("-", "")}`);
        const oldTypeSql = await compiler.columnType(
          narrowed.before.column.type,
          target.schema,
        );
        await scratch.unsafe(
          `create temp table ${temp} (value ${oldTypeSql} default ${defaultSql(narrowed.before.column)})`,
        );
        await scratch.unsafe(
          `alter table ${temp} alter column value type ${narrowed.after.column.type} using value::${narrowed.after.column.type}`,
        );
      }
      if (approved) {
        if (
          !equal(narrowed.before, approved.before) ||
          !equal(narrowed.after, approved.after) ||
          !equal(narrowed.keptValues, approved.keptValues)
        )
          throw conflict();
        verified?.(approved);
      }
      exactOnly = false;
      projected.set(key, {
        name: column,
        number: narrowed.after.column.number,
        type: narrowed.after.column.type,
        nullable: narrowed.after.column.nullable,
        defaultValue: narrowed.after.column.defaultValue,
      });
      narrowedValues.set(
        key,
        narrowerVarchar(narrowedValues.get(key), narrowed.after.column.type),
      );
      return narrowed;
    }
    for (const change of prior) {
      if (isApprovedColumnNarrow(change))
        await columnNarrowStep(
          change.before.column.name,
          change.after.column.type,
          dropBudget?.(change) ?? 10000,
          change,
          options?.stepSchema?.(change),
        );
      else if (isApprovedColumnDrop(change))
        await columnDropStep(
          change.before.column.name,
          dropBudget?.(change) ?? 10000,
          change,
          options?.stepSchema?.(change),
        );
      else if (isApprovedColumnAlteration(change))
        await alterStep(change.before.column.name, {}, change);
      else if (isApprovedIndexCreate(change))
        await indexCreateStep(
          change.after.index.name,
          change.after.index.columns,
          change,
        );
      else if (isApprovedIndexDrop(change))
        await indexDropStep(change.before.index.name, change);
      else if (isApprovedColumnRename(change))
        await columnRenameStep(change.before.name, change.after.name, change);
      else if (isApprovedTableRename(change))
        await tableRenameStep(change.before.name, change.after.name, change);
      else if (isApprovedTableComment(change))
        await commentStep(
          change.before.column?.name,
          change.after.description,
          change,
        );
      else {
        exactOnly = false;
        assertBackfillKeysNotDropped(change.after.backfill);
        const column = await adder.replay(change, verified);
        recordBackfillKeys(change.after.backfill);
        added.set(column.name, addedColumnMeta(column));
        const trimmedDefault = column.defaultValue.trim();
        if (!trimmedDefault || /^null$/i.test(trimmedDefault)) {
          addedInitialValue.set(column.name, { constant: true, value: null });
        } else if (
          constantAddedDefault(trimmedDefault) &&
          independentAddedType(column.type)
        ) {
          const [evaluated] = await scratch.unsafe<{ v: string | null }[]>(
            `select (${defaultExpression(trimmedDefault)}::${column.type})::text as v`,
          );
          addedInitialValue.set(column.name, {
            constant: true,
            value: evaluated?.v ?? null,
          });
        } else {
          addedInitialValue.set(column.name, { constant: false });
        }
        const refSchema =
          column.references &&
          column.references.schema !== "work_system" &&
          options?.resolveRefSchema
            ? options.resolveRefSchema(column.references.schema)
            : column.references?.schema;
        if (
          column.references &&
          refSchema === target.schema &&
          column.references.table === target.table
        ) {
          const refPhysical = physicalColumnOf(column.references.column);
          if (refPhysical) addedSelfReferences.add(refPhysical);
        }
        if (column.primaryKey) {
          const pkIndex = `${currentTableName}_pkey`;
          if (Buffer.byteLength(pkIndex) <= 63 && !createdIndexes.has(pkIndex))
            constraintIndexes.add(pkIndex);
        }
        if (column.unique) {
          const uniqIndex = `${currentTableName}_${column.name}_key`;
          if (
            Buffer.byteLength(uniqIndex) <= 63 &&
            !createdIndexes.has(uniqIndex)
          )
            constraintIndexes.add(uniqIndex);
        }
      }
    }
    if (request.kind === "add") {
      if (request.expected) {
        assertBackfillKeysNotDropped(request.expected.after.backfill);
      } else if (
        generatedDefault(request.column) &&
        backfillOptions?.liveRows?.length
      ) {
        if (
          backfillOptions.keyColumnNumbers?.some((n) =>
            droppedNumbers.has(n),
          ) ||
          backfillOptions.liveRows.some((r) =>
            r.rowKey.columns.some((c) => droppedPhysical.has(c.name)),
          )
        )
          throw conflict();
      }
      return adder.propose(request.column, request.expected, verified);
    }
    if (request.kind === "indexCreate")
      return indexCreateStep(request.index, request.columns, request.expected);
    if (request.kind === "indexDrop")
      return indexDropStep(request.index, request.expected);
    if (request.kind === "columnRename")
      return columnRenameStep(
        request.column,
        request.newName,
        request.expected,
      );
    if (request.kind === "tableRename")
      return tableRenameStep(request.from, request.to, request.expected);
    if (request.kind === "columnDrop")
      return columnDropStep(
        request.column,
        request.budget,
        request.expected,
        options?.recordedSchema,
      );
    if (request.kind === "comment")
      return commentStep(request.column, request.description, request.expected);
    if (request.kind === "columnNarrow")
      return columnNarrowStep(
        request.column,
        request.type,
        request.budget,
        request.expected,
        options?.recordedSchema,
      );
    return alterStep(request.column, request.patch, request.expected);
  }
  if (rows.length) {
    return withRowReplay(
      source,
      overlay,
      target,
      {},
      rows,
      (replay) => {
        if (replay.replayConflicts.length) throw conflict();
        return calculate(replay.scratch, replay.scratch);
      },
      undefined,
      replayableAdds.length || outgoingBranchRows?.length
        ? {
            // Rows edited in an earlier added column need that column on the copy.
            // Its foreign key is checked again by calculate() above.
            ...(replayableAdds.length
              ? {
                  extendColumns: (scratch) =>
                    replayColumnAdds(
                      source,
                      scratch,
                      target,
                      replayableAdds,
                      true,
                      { backfills: replayBackfills },
                    ),
                }
              : {}),
            ...(outgoingBranchRows?.length ? { outgoingBranchRows } : {}),
          }
        : undefined,
    );
  }
  return withCheckedOrdinaryDdlRead(source, "select 1", async (conn) => {
    await conn`set local search_path=pg_catalog,pg_temp`.signal(
      readSignals.get(conn),
    );
    return overlay.preview((scratch) => calculate(scratch, conn));
  });
}

export function previewColumnAlteration(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  target: Target,
  name: string,
  patch: Patch,
  prior: readonly ApprovedColumnEdit[],
  rows: readonly ReplayRow[],
  expected?: ApprovedColumnAlteration,
  verified?: (step: ApprovedColumnEdit) => void,
) {
  return previewColumnEdit(
    source,
    overlay,
    target,
    { kind: "alter", column: name, patch, expected },
    prior,
    rows,
    verified,
  );
}

export async function applyOriginalColumnAlteration(
  tx: Transaction,
  scope: OriginalWriteScope,
  target: Target,
  change: ApprovedColumnAlteration,
  baselines: Baselines,
  laterBackfillWitnessIds: readonly string[] = [],
  preserveVersions = false,
) {
  try {
    await withOriginalWriter(
      tx,
      scope,
      [change.before.relationOid],
      async (conn) => {
        const [guard] =
          await conn`select pg_try_advisory_xact_lock(128006,12) as held,current_setting('standard_conforming_strings') as strings`;
        if (!guard?.held) throw new OrdinaryDdlGuardError("busy");
        const meta = await inspectTarget(conn, target);
        const previous = baselines.get(meta.relationOid);
        const baseline =
          previous?.current === meta.definitionHash ? previous : undefined;
        const hash = baseline?.approved ?? meta.definitionHash;
        for (const state of [change.before, change.after])
          if (
            state.relationOid !== meta.relationOid ||
            state.definitionHash !== hash
          )
            throw conflict();
        await conn.unsafe(
          `lock table only ${relation(target)} in access exclusive mode nowait`,
        );
        const field = await readColumn(
          conn,
          meta.relationOid,
          change.before.column.name,
          change.before.column.type !== change.after.column.type,
        );
        const physicalNumber = field.column.number;
        const addedNumber = baseline?.added?.get(change.before.column.name);
        if (change.before.column.number === null) {
          if (addedNumber === undefined || physicalNumber !== addedNumber)
            throw conflict();
        } else if (addedNumber !== undefined) {
          throw conflict();
        }
        const old: Column = {
          ...field.column,
          number: change.before.column.number === null ? null : physicalNumber,
        };
        const defaults = new Map(baseline?.defaults);
        if (defaults.has(physicalNumber))
          old.defaultValue = defaults.get(physicalNumber) ?? null;
        if (!sameColumn(old, change.before.column)) throw conflict();
        // Validate the live type before applying even a device-supplied definition.
        const compiler = await createTableApplier(conn, conn, "original");
        await compiler.columnType(old.type, target.schema);
        const next = change.after.column;
        const changingType = old.type !== next.type;
        if (changingType) await compiler.columnType(next.type, target.schema);
        const trackRewrite =
          changingType && (preserveVersions || !!baseline?.rowVersions);
        let preRewrite:
          | {
              filenode: string;
              keys: RowVersionsBaseline["keys"];
              original: RowVersionsBaseline["original"];
              rowCount: number;
            }
          | undefined;
        if (trackRewrite) {
          const filenode = await readTableFilenode(conn, meta.relationOid);
          if (baseline?.rowVersions) {
            preRewrite = {
              filenode,
              keys: baseline.rowVersions.keys,
              original: baseline.rowVersions.original,
              rowCount: baseline.rowVersions.rowCount,
            };
          } else {
            const keys = await readPrimaryKeys(conn, meta.relationOid);
            if (keys) {
              const scanned = await scanVersionRuns(
                conn,
                target,
                keys,
                "committed",
              );
              preRewrite = {
                filenode,
                keys,
                original: scanned.runs,
                rowCount: scanned.rowCount,
              };
            }
          }
        }
        let verifiedWitnesses = baseline?.verifiedWitnesses;
        if (laterBackfillWitnessIds.length) {
          verifiedWitnesses = await snapshotLiveBackfillWitnesses(
            conn,
            scope,
            target,
            meta.relationOid,
            laterBackfillWitnessIds,
            verifiedWitnesses,
          );
        }
        await conn.unsafe(
          `alter table only ${relation(target)} ${actions(old, next, field, old.name)}`,
        );
        let nextRowVersions = baseline?.rowVersions;
        if (preRewrite) {
          const filenodeAfter = await readTableFilenode(conn, meta.relationOid);
          if (filenodeAfter !== preRewrite.filenode) {
            const after = await scanVersionRuns(
              conn,
              target,
              preRewrite.keys,
              "current",
            );
            if (after.rowCount !== preRewrite.rowCount) throw conflict();
            nextRowVersions = {
              keys: preRewrite.keys,
              original: preRewrite.original,
              current: after.runs,
              rowCount: preRewrite.rowCount,
              filenode: filenodeAfter,
            };
          }
        }
        const current = await snapshot(conn, target);
        if (!current) throw conflict();
        if (old.defaultValue !== next.defaultValue || changingType)
          defaults.set(physicalNumber, next.defaultValue);
        baselines.set(meta.relationOid, {
          approved: hash,
          current: current.state.definitionHash,
          exact: false,
          ...(baseline?.currentTable && {
            currentTable: baseline.currentTable,
          }),
          ...(baseline?.previousTables && {
            previousTables: new Set(baseline.previousTables),
          }),
          tableRenameCompatible: true,
          defaults,
          ...(baseline?.added && { added: new Map(baseline.added) }),
          ...(baseline?.createdIndexes && {
            createdIndexes: new Map(baseline.createdIndexes),
          }),
          ...(baseline?.rebuiltIndexes && {
            rebuiltIndexes: new Map(baseline.rebuiltIndexes),
          }),
          ...(verifiedWitnesses && {
            verifiedWitnesses: new Map(verifiedWitnesses),
          }),
          ...(old.type === next.type &&
            !nextRowVersions &&
            baseline?.backfillVersions && {
              backfillVersions: new Map(baseline.backfillVersions),
            }),
          ...(baseline?.backfillKeyNumbers && {
            backfillKeyNumbers: new Set(baseline.backfillKeyNumbers),
          }),
          ...(nextRowVersions && { rowVersions: nextRowVersions }),
        });
        await conn`select set_config('standard_conforming_strings',${guard.strings},true)`;
      },
    );
  } catch (error) {
    if (error instanceof SqlPolicyError) throw conflict();
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string"
    ) {
      if (error.code === "55P03") throw new OrdinaryDdlGuardError("busy");
      if (/^(22|23|42)/.test(error.code)) throw conflict();
    }
    throw error;
  }
}

/** Apply recorded column default, NULL and type changes to a private row
 * preview copy in their recorded order, so the branch rows are read with the
 * settings the PR would leave. Returns the copy's columns afterwards. */
export async function replayColumnAlterations(
  source: postgres.ISql,
  scratch: postgres.ISql,
  target: Target,
  changes: readonly ApprovedColumnAlteration[],
  columns: readonly PreviewColumn[],
  addedColumns: ReadonlySet<string> = new Set(),
) {
  if (!changes.length) return [...columns];
  const name = relation(target);
  const [table] = await scratch<
    { oid: number }[]
  >`select to_regclass(${name})::oid::int8::float8 as oid`;
  if (!table?.oid) throw conflict();
  const compiler = await createTableApplier(source, scratch, "overlay");
  for (const change of changes) {
    const { before, after } = change;
    const isAdded = addedColumns.has(before.column.name);
    if ((before.column.number === null) !== isAdded) throw conflict();
    const changingType = before.column.type !== after.column.type;
    const meta = await readColumn(
      scratch,
      table.oid,
      before.column.name,
      changingType,
    );
    if (changingType)
      await compiler.columnType(after.column.type, target.schema);
    await scratch.unsafe(
      `alter table only ${name} ${actions(before.column, after.column, meta, before.column.name)}`,
    );
  }
  const current = await scratch<
    { name: string; type: string; notnull: boolean }[]
  >`select a.attname::text as name,t.typname::text as type,a.attnotnull as notnull
    from pg_attribute a join pg_type t on t.oid=a.atttypid
    where a.attrelid=${table.oid}::oid and a.attnum>0 and not a.attisdropped`;
  return columns.map((column) => {
    const now = current.find((c) => c.name === column.name);
    return now ? { ...column, type: now.type, notnull: now.notnull } : column;
  });
}
