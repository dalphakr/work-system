import { createHash, randomUUID } from "node:crypto";
import {
  type FixedRowsQuery,
  fixedRowSource,
  UnprovedRead,
  withFixedViewRows,
} from "@work-system/db/fixed-row-source";
import { OrdinaryDdlGuardError } from "@work-system/db/ordinary-ddl-read";
import { quote } from "@work-system/db/row-preview";
import { SqlPolicyError } from "@work-system/db/sql-policy";
import type {
  OriginalRowsInput,
  OriginalRowsPage,
} from "@work-system/protocol/rdb-structure";
import { type SQL, sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { builtinReader } from "./builtin-access.ts";
import { listedRelation, listedSchema } from "./catalog-cache.ts";
import type { QueryRuntime } from "./query.ts";
import { rowEditSource } from "./row-edit-source.ts";
import { attachRowReferences } from "./row-references.ts";
import { attachCommentCounts } from "./table-comments.ts";
import { type OriginalTableKey, originalTableKeys } from "./table-keys.ts";

const notFound = () => new CommandError("not_found", "Table not found.", 404);
const invalid = (message: string) => new CommandError("invalid_input", message);
const threshold = 1_000_000;
// Constructed only from validated Entity FK metadata. Several FKs from one
// table form a disjunction, so rows matching two links count only once.
export type EntityRowMatch = { groups: string[][]; key: string[] };
type PageInput = OriginalRowsInput & { entityMatch?: EntityRowMatch };
type Column = { name: string; type: string };

function readOffset(cursor: string | undefined, scope: string) {
  if (!cursor) return 0;
  const parts = cursor.split(".");
  const offset = Number(parts[1]);
  if (
    parts.length !== 2 ||
    parts[0] !== scope ||
    !Number.isSafeInteger(offset) ||
    offset < 1 ||
    String(offset) !== parts[1]
  )
    throw invalid("Invalid cursor for this table and filter.");
  return offset;
}

function identify(
  values: Record<string, string | null>,
  keys: OriginalTableKey[],
): OriginalRowsPage["rows"][number]["rowKey"] {
  const key = keys.find(
    (k) => k.nullsEqual || k.columns.every((c) => values[c.name] !== null),
  );
  if (!key) return null;
  return {
    kind: key.primary ? "primary" : "unique",
    columns: key.columns,
    oldValues: key.columns.map((c) => ({
      type: c.type,
      text: values[c.name] ?? null,
    })),
  };
}

export async function readTableRows(
  input: PageInput,
  ctx: CommandContext,
  runtime?: QueryRuntime,
  branch?: {
    scope: string;
    hasRowChanges: boolean;
    editInput?: Parameters<typeof rowEditSource>[1];
    effective?: unknown[];
  },
): Promise<OriginalRowsPage> {
  const { workspaceId, memberId } = ctx.actor;
  if (input.rdb !== "workspace" && input.rdb !== workspaceId) throw notFound();
  const reader = builtinReader(ctx, workspaceId, false);
  // Product directories are signed per workspace. An ordinary physical
  // table has no workspace discriminator on a shared database.
  const allowed =
    input.schema === "work_system"
      ? sql`exists(${reader})`
      : sql`exists(${reader}) and not exists(select from work_system_internal.ws_workspace where id<>${workspaceId}::uuid)`;
  const [target] = await ctx.db.execute<{
    oid: number;
    kind: string;
  }>(sql`select c.oid::int8::float8 as oid,c.relkind as kind from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace where ${listedSchema} and ${listedRelation}
    and n.nspname::text=${input.schema} and c.relname::text=${input.table} and ${allowed}`);
  if (!target) throw notFound();
  const scope = createHash("sha256")
    .update(
      JSON.stringify([
        workspaceId,
        memberId,
        target.oid,
        ...(branch ? [branch.scope] : []),
        input.sort,
        input.filters ?? [],
        ...(ctx.pluginSqlView ? [ctx.pluginSqlView.frames] : []),
      ]),
    )
    .digest("base64url");
  const sessionId = currentRequest().sessionId;
  try {
    if (
      input.schema !== "work_system" &&
      (target.kind === "v" || target.kind === "m")
    ) {
      if (branch?.hasRowChanges)
        throw new CommandError(
          "invalid_input",
          "This preview cannot replay changes through a view.",
        );
      if (!runtime)
        throw new CommandError(
          "rdb_unavailable",
          "A restricted database reader is required for this view.",
          503,
        );
      if (runtime.workspaceId !== workspaceId) throw notFound();
      const result = await runtime.run(randomUUID(), (signal) =>
        runtime.pool.withProductViewer(
          { db: ctx.db, actor: ctx.actor, sessionId },
          ctx.pluginSqlView ?? "member",
          (conn) =>
            withFixedViewRows(
              conn,
              input,
              target.oid,
              (q) => page(input, q, target.oid, scope, sql`true`),
              signal,
            ),
          { signal },
        ),
      );
      if (!(await ctx.db.execute(sql`select 1 where ${allowed}`)).length)
        throw notFound();
      return result;
    }
    const source = await fixedRowSource(
      ctx.db,
      ctx.actor,
      sessionId,
      input,
      ctx.pluginSqlView,
    );
    if (source.oid !== target.oid) throw notFound();
    const edit =
      input.includeEditSource && target.kind === "r" && !ctx.pluginSqlView
        ? rowEditSource(
            ctx,
            branch?.editInput ?? input,
            target.oid,
            branch?.effective ?? [],
          )
        : undefined;
    const result = await page(
      input,
      source.query,
      target.oid,
      scope,
      allowed,
      edit
        ? {
            marker: sql`concat_ws('/',pg_catalog.pg_relation_filenode(r.tableoid),r.xmin,r.ctid)`,
            decorate(row, marker) {
              if (row.rowKey) row.editStamp = edit(row, marker);
            },
          }
        : undefined,
    );
    if (edit) result.relationOid = target.oid;
    const counted = await attachCommentCounts(ctx, input, result);
    return target.kind === "r"
      ? attachRowReferences(ctx, target.oid, counted, sessionId)
      : counted;
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "sql_setup_required")
      throw new CommandError(
        "rdb_unavailable",
        "A restricted database reader is required for this view.",
        503,
      );
    if (e instanceof UnprovedRead || e instanceof SqlPolicyError)
      throw new CommandError(
        "rdb_unavailable",
        "This relation cannot be read safely with this database reader.",
        503,
      );
    if (e instanceof OrdinaryDdlGuardError)
      throw new CommandError("rdb_unavailable", e.message, 503);
    const cause = e instanceof Error && e.cause ? e.cause : e;
    if (
      cause instanceof Error &&
      "code" in cause &&
      typeof cause.code === "string" &&
      (/^22/.test(cause.code) || cause.code === "42883")
    )
      throw invalid(
        "The comparison or sort is not valid for this column type.",
      );
    throw e;
  }
}

export async function page(
  input: PageInput,
  query: FixedRowsQuery,
  oid: number,
  scope: string,
  authorized: SQL,
  display?: {
    source?: SQL;
    marker: SQL;
    decorate: (row: OriginalRowsPage["rows"][number], marker: string) => void;
  },
): Promise<OriginalRowsPage> {
  const offset = readOffset(input.cursor, scope);
  const [metadata] = await query<{
    columns: Column[];
    keys: OriginalTableKey[];
    estimate: number | null;
  }>(sql`
    select coalesce((select jsonb_agg(jsonb_build_object('name',a.attname,'type',t.typname) order by a.attnum)
      from pg_attribute a join pg_type t on t.oid=a.atttypid where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),'[]') as columns,
      ${originalTableKeys(oid)} as keys,
      case when c.relkind in ('r','m') and not pg_catalog.row_security_active(c.oid) and c.reltuples>${threshold} then floor(c.reltuples::float8) end as estimate
    from pg_class c where c.oid=${oid}::oid`);
  if (!metadata) throw notFound();
  const { columns, keys } = metadata;
  const column = (name: string) => {
    if (!columns.some((c) => c.name === name)) throw invalid("Unknown column.");
    return sql.raw(`r.${quote(name)}`);
  };
  const where: SQL[] = [];
  for (const filter of input.filters ?? []) {
    const c = column(filter.column);
    if (filter.operator === "is null") where.push(sql`${c} is null`);
    else if (filter.operator === "is not null")
      where.push(sql`${c} is not null`);
    else if ("value" in filter) {
      if (filter.operator === "contains")
        where.push(
          sql`${c} is not null and pg_catalog.strpos(${c}::pg_catalog.text,${filter.value})>0`,
        );
      else
        where.push(
          sql`${c} ${sql.raw(filter.operator === "≠" ? "<>" : filter.operator)} ${filter.value}`,
        );
    }
  }
  if (input.entityMatch) {
    const { groups, key } = input.entityMatch;
    const alternatives = groups.map(
      (group) =>
        sql`(${sql.join(
          group.map((name, index) => sql`${column(name)} = ${key[index]}`),
          sql` and `,
        )})`,
    );
    where.push(sql`(${sql.join(alternatives, sql` or `)})`);
  }
  const predicate = where.length
    ? sql`where ${sql.join(where, sql` and `)}`
    : sql.empty();
  const cells = columns.map((c) => sql`${column(c.name)}::pg_catalog.text`);
  const ordering: SQL[] = [];
  if (input.sort)
    ordering.push(
      sql`${column(input.sort.column)} ${input.sort.direction === "desc" ? sql`desc` : sql`asc`}`,
    );
  const editableKeys = keys.filter((key) => !key.deferrable);
  const primary = keys.find((k) => k.primary);
  if (primary) {
    for (const c of primary.columns) {
      if (c.name !== input.sort?.column) ordering.push(column(c.name));
    }
  } else if (input.sort) {
    // OFFSET pages may use different top-N plans. Order ties by every returned
    // cell, even for nullable UNIQUEs and views. Identical copies compare equal.
    ordering.push(
      sql`array[${sql.join(cells, sql`, `)}]::pg_catalog.text[] collate pg_catalog."C"`,
    );
  }
  if (display?.source) ordering.push(display.marker);
  const order = ordering.length
    ? sql`order by ${sql.join(ordering, sql`, `)}`
    : sql.empty();
  const source =
    display?.source ?? sql.raw(`${quote(input.schema)}.${quote(input.table)}`);

  // Count and page use one MVCC snapshot. Fetch one extra row even when the
  // bounded count no longer tells us whether there is another page.
  const pageCells = display ? [...cells, display.marker] : cells;
  const [data] = await query<{
    n: number;
    items: (string | null)[][];
  }>(sql`
    select (select count(*)::int from (select from ${source} r ${predicate} limit 1000001) counted) as n,
      (select coalesce(jsonb_agg(p.cells),'[]') from (
        select array[${sql.join(pageCells, sql`, `)}]::text[] as cells from ${source} r ${predicate} ${order}
          limit ${input.limit + 1} offset ${offset}) p) as items
    where ${authorized}`);
  if (!data) throw notFound();
  const estimate =
    where.length === 0 && input.schema !== "work_system"
      ? metadata.estimate
      : null;
  const countKind =
    data.n <= threshold
      ? "exact"
      : estimate !== null
        ? "estimated"
        : "lower_bound";
  return {
    rows: data.items.slice(0, input.limit).map((cells) => {
      const values: Record<string, string | null> = Object.fromEntries(
        columns.map((c, i) => [c.name, cells[i] ?? null]),
      );
      const primaryValues = primary?.columns.map((c) => values[c.name]);
      const row: OriginalRowsPage["rows"][number] = {
        values,
        ...(primary &&
          primaryValues?.every((v) => typeof v === "string") && {
            row_anchor: { columns: primary.columns, values: primaryValues },
          }),
        rowKey: identify(values, editableKeys),
        branch_status: null,
        thread_count: 0,
      };
      if (display) display.decorate(row, cells[columns.length] ?? "");
      return row;
    }),
    row_count: countKind === "exact" ? data.n : (estimate ?? threshold),
    count_kind: countKind,
    next_cursor:
      data.items.length > input.limit
        ? `${scope}.${offset + input.limit}`
        : null,
  };
}
