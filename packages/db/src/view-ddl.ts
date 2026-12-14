// 08 DE-09, DQ-12. View DDL is calculated on the isolated overlay cluster and
// applied to the original as ws_sql_writer. The original stays read-only
// during calculation, as for every other structure preview.
import type { Node } from "libpg-query";
import type postgres from "postgres";
import { consumeReplayMetric } from "./consume-member-query.ts";
import type { Transaction } from "./index.ts";
import { withCheckedOrdinaryDdlRead } from "./ordinary-ddl-read.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
  withOriginalWriter,
} from "./original-writer.ts";
import { ReadCatalog, UnprovedRead } from "./read-catalog.ts";
import { quote } from "./row-preview.ts";
import {
  checkSchema,
  parseSqlStatements,
  prepareStructuredSql,
  SqlPolicyError,
} from "./sql-policy.ts";
import { ReadProof } from "./structured-read.ts";
import { createTableApplier } from "./table-create-preview.ts";
import type { openWriteOverlay } from "./write-overlay.ts";

export type ViewColumn = {
  name: string;
  type: string;
  description: string | null;
};
export type ViewState = {
  kind: "view";
  schema: string;
  name: string;
  query: string;
  options: string[];
  description: string | null;
  columns: ViewColumn[];
};
export type ViewChange = { before: ViewState | null; after: ViewState | null };

/** How the data branch differs from the original for the relations a view
 * statement can reach. Keys are JSON [schema, name]. */
export type BranchRelations = {
  schemas: ReadonlySet<string>;
  tables: ReadonlyMap<string, { name: string; type: string }[]>;
  addedColumns: ReadonlyMap<string, { name: string; type: string }[]>;
  views: ReadonlyMap<string, ViewState | null>;
  /** Relations whose branch changes a view preview can't reproduce. */
  unsupported: ReadonlySet<string>;
  unsupportedSchemas: ReadonlySet<string>;
};

export class ViewPreviewUnsupported extends Error {
  constructor() {
    super("This branch's structure changes cannot be previewed yet.");
  }
}

const relationKey = (schema: string, name: string) =>
  JSON.stringify([schema, name]);
const searchPath = ["public", "work_system"];

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function reject(): never {
  throw new SqlPolicyError("This statement isn't allowed in Work System.");
}

/** True for statements that create, change or remove views (DE-09). */
export function isViewStatement(ast: Node) {
  if ("ViewStmt" in ast) return true;
  if ("DropStmt" in ast) return ast.DropStmt.removeType === "OBJECT_VIEW";
  if ("RenameStmt" in ast)
    return (
      ast.RenameStmt.renameType === "OBJECT_VIEW" ||
      (ast.RenameStmt.renameType === "OBJECT_COLUMN" &&
        ast.RenameStmt.relationType === "OBJECT_VIEW")
    );
  if ("AlterObjectSchemaStmt" in ast)
    return ast.AlterObjectSchemaStmt.objectType === "OBJECT_VIEW";
  if ("CommentStmt" in ast) return ast.CommentStmt.objtype === "OBJECT_VIEW";
  if ("AlterTableStmt" in ast)
    return ast.AlterTableStmt.objtype === "OBJECT_VIEW";
  return false;
}

type Name = { schema?: string; name: string };

function rangeVarName(node: unknown): Name {
  if (!record(node) || typeof node.relname !== "string" || node.catalogname)
    reject();
  return typeof node.schemaname === "string"
    ? { schema: node.schemaname, name: node.relname }
    : { name: node.relname };
}

function listName(node: unknown): Name {
  const items =
    record(node) && record(node.List) && Array.isArray(node.List.items)
      ? node.List.items
      : undefined;
  const parts = items?.map((item) =>
    record(item) && record(item.String) && typeof item.String.sval === "string"
      ? item.String.sval
      : undefined,
  );
  if (!parts || parts.some((p) => p === undefined)) reject();
  const [first, second] = parts as string[];
  if (parts.length === 1 && first) return { name: first };
  if (parts.length === 2 && first && second)
    return { schema: first, name: second };
  reject();
}

/** Every relation a query names, apart from its own CTEs. */
function referencedNames(root: unknown): Name[] {
  const ctes = new Set<string>();
  const names: Name[] = [];
  const pending: unknown[] = [root];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) pending.push(...value);
    else if (record(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (key === "RangeVar") names.push(rangeVarName(child));
        if (key === "CommonTableExpr" && record(child))
          if (typeof child.ctename === "string") ctes.add(child.ctename);
        pending.push(child);
      }
    }
  }
  return names.filter((n) => n.schema !== undefined || !ctes.has(n.name));
}

/** The view a statement changes and the relations it reads. */
function statementNames(ast: Node) {
  if ("ViewStmt" in ast) {
    const stmt = ast.ViewStmt;
    if (stmt.view?.relpersistence === "t") reject();
    return {
      targets: [rangeVarName(stmt.view)],
      references: referencedNames(stmt.query),
      schemas: [] as string[],
    };
  }
  if ("DropStmt" in ast)
    return {
      targets: (ast.DropStmt.objects ?? []).map(listName),
      references: [],
      schemas: [],
    };
  if ("RenameStmt" in ast)
    return {
      targets: [rangeVarName(ast.RenameStmt.relation)],
      references: [],
      schemas: [],
    };
  if ("AlterObjectSchemaStmt" in ast) {
    const newSchema = ast.AlterObjectSchemaStmt.newschema;
    if (typeof newSchema !== "string") reject();
    checkSchema(newSchema, false);
    return {
      targets: [rangeVarName(ast.AlterObjectSchemaStmt.relation)],
      references: [],
      schemas: [newSchema],
    };
  }
  if ("CommentStmt" in ast)
    return {
      targets: [listName(ast.CommentStmt.object)],
      references: [],
      schemas: [],
    };
  // ALTER VIEW's column change, SET DEFAULT, has no effect on reads. Its SET
  // and RESET of options are refused like WITH (...) in CREATE VIEW (DQ-12).
  reject();
}

// Read inside a transaction with search_path set to pg_catalog so every name
// in the deparsed query and every type is schema-qualified the same way
// everywhere. The caller's search_path is restored afterwards.
async function readViews(
  conn: postgres.ISql,
  oid?: number,
): Promise<(ViewState & { oid: number })[]> {
  const [saved] = await conn<
    { path: string }[]
  >`select pg_catalog.current_setting('search_path') as path`;
  await conn`select pg_catalog.set_config('search_path', 'pg_catalog', true)`;
  const rows = await conn<
    {
      oid: number;
      schema: string;
      name: string;
      query: string;
      options: string[];
      description: string | null;
      columns: ViewColumn[];
    }[]
  >`select c.oid::int as oid, n.nspname::text as schema, c.relname::text as name,
      pg_catalog.pg_get_viewdef(c.oid, false) as query,
      coalesce(c.reloptions, '{}')::text[] as options,
      pg_catalog.obj_description(c.oid, 'pg_class') as description,
      (select pg_catalog.json_agg(pg_catalog.json_build_object('name', a.attname::text,
          'type', pg_catalog.format_type(a.atttypid, a.atttypmod),
          'description', pg_catalog.col_description(c.oid, a.attnum)) order by a.attnum)
        from pg_catalog.pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'v' and (${oid ?? null}::oid is null or c.oid = ${oid ?? null}::oid)
      and n.nspname not in ('pg_catalog', 'information_schema', 'work_system')
      and n.nspname not like 'pg\_%' and n.nspname not like 'work\_system\_%'
    order by c.oid`;
  await conn`select pg_catalog.set_config('search_path', ${saved?.path ?? "pg_catalog"}, true)`;
  return rows.map((row) => ({
    ...row,
    kind: "view",
    options: [...row.options].sort(),
    columns: row.columns ?? [],
  }));
}

export function viewState(view: ViewState & { oid?: number }): ViewState {
  return {
    kind: "view",
    schema: view.schema,
    name: view.name,
    query: view.query,
    options: view.options,
    description: view.description,
    columns: view.columns,
  };
}

export function sameView(a: ViewState, b: ViewState) {
  return JSON.stringify(viewState(a)) === JSON.stringify(viewState(b));
}

// WITH CHECK OPTION is stored as the check_option option. Other options are
// refused when the DDL is proved, like WITH (...) in the SQL editor.
function viewDdl(view: ViewState, replace: boolean) {
  const checkOption = view.options
    .find((option) => option.startsWith("check_option="))
    ?.slice("check_option=".length);
  if (checkOption !== undefined && !["local", "cascaded"].includes(checkOption))
    reject();
  const others = view.options.filter(
    (option) => !option.startsWith("check_option="),
  );
  const options = others.length ? ` with (${others.join(", ")})` : "";
  const check = checkOption ? ` with ${checkOption} check option` : "";
  return `create ${replace ? "or replace " : ""}view ${quote(view.schema)}.${quote(view.name)}${options} as ${view.query.replace(/;\s*$/, "")}${check}`;
}

// The query text comes from a recorded change. Prove it again with the same
// DQ-12 read check as the SQL editor before PostgreSQL stores it.
async function checkedViewDdl(
  conn: postgres.ISql,
  view: ViewState,
  replace: boolean,
) {
  const ddl = viewDdl(view, replace);
  const [path] = await conn<
    { schemas: string[] }[]
  >`select pg_catalog.current_schemas(true)::pg_catalog.text[] as schemas`;
  const proof = new ReadProof(
    new ReadCatalog(conn, path?.schemas ?? ["pg_catalog"]),
  );
  const [checked] = await prepareStructuredSql(ddl, "write", async (batch) => {
    const decisions: boolean[] = [];
    for (const { ast } of batch) {
      try {
        await proof.statement(ast, new Map());
        decisions.push(batch.length === 1 && "ViewStmt" in ast);
      } catch (e) {
        if (!(e instanceof UnprovedRead)) throw e;
        decisions.push(false);
      }
    }
    return decisions;
  });
  if (!checked) reject();
  return checked;
}

async function setComments(
  conn: postgres.ISql,
  current: ViewState | undefined,
  view: ViewState,
) {
  if ((current?.description ?? null) !== view.description) {
    const [ddl] = await conn<
      { statement: string }[]
    >`select pg_catalog.format('comment on view %I.%I is %L', ${view.schema}::text, ${view.name}::text, ${view.description}::text) as statement`;
    if (ddl) await conn.unsafe(ddl.statement);
  }
  for (const [i, column] of view.columns.entries()) {
    const previous = current?.columns.find((c) => c.name === column.name);
    if (
      current &&
      i < current.columns.length &&
      (previous?.description ?? null) === column.description
    )
      continue;
    if (!current && column.description === null) continue;
    const [ddl] = await conn<
      { statement: string }[]
    >`select pg_catalog.format('comment on column %I.%I.%I is %L', ${view.schema}::text, ${view.name}::text, ${column.name}::text, ${column.description}::text) as statement`;
    if (ddl) await conn.unsafe(ddl.statement);
  }
}

async function viewAt(conn: postgres.ISql, schema: string, name: string) {
  const [row] = await conn<
    { oid: number; kind: string }[]
  >`select c.oid::int as oid, c.relkind::text as kind
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname::text = ${schema} and c.relname::text = ${name}`;
  return row;
}

/** Bring a view from `before` to `after` on a ws_sql_writer connection whose
 * search_path is pg_catalog. Each step is checked against the catalog. */
async function changeView(conn: postgres.ISql, change: ViewChange) {
  const { before, after } = change;
  let current: (ViewState & { oid: number }) | undefined;
  if (before) {
    const found = await viewAt(conn, before.schema, before.name);
    if (found?.kind !== "v") throw new OriginalInsertError("conflict");
    current = (await readViews(conn, found.oid))[0];
    if (!current || !sameView(current, before))
      throw new OriginalInsertError("conflict");
  }
  if (!after) {
    if (!before) throw new OriginalInsertError("conflict");
    await conn.unsafe(
      `drop view ${quote(before.schema)}.${quote(before.name)}`,
    );
    return;
  }
  for (const state of [after]) checkSchema(state.schema, false);
  if (!current) {
    if (await viewAt(conn, after.schema, after.name))
      throw new OriginalInsertError(
        "conflict",
        "A relation with this name already exists.",
      );
    await conn.unsafe(await checkedViewDdl(conn, after, false));
    await setComments(conn, undefined, after);
  } else {
    let at = { schema: current.schema, name: current.name };
    if (at.schema !== after.schema) {
      await conn.unsafe(
        `alter view ${quote(at.schema)}.${quote(at.name)} set schema ${quote(after.schema)}`,
      );
      at = { ...at, schema: after.schema };
    }
    if (at.name !== after.name) {
      await conn.unsafe(
        `alter view ${quote(at.schema)}.${quote(at.name)} rename to ${quote(after.name)}`,
      );
      at = { ...at, name: after.name };
    }
    for (const [i, column] of current.columns.entries()) {
      const renamed = after.columns[i]?.name;
      if (renamed === undefined || renamed === column.name) continue;
      await conn.unsafe(
        `alter view ${quote(at.schema)}.${quote(at.name)} rename column ${quote(column.name)} to ${quote(renamed)}`,
      );
    }
    const moved = (await readViews(conn, current.oid))[0];
    if (!moved) throw new OriginalInsertError("conflict");
    if (
      moved.query !== after.query ||
      JSON.stringify(moved.options) !== JSON.stringify(after.options) ||
      JSON.stringify(moved.columns.map((c) => [c.name, c.type])) !==
        JSON.stringify(after.columns.map((c) => [c.name, c.type]))
    )
      await conn.unsafe(await checkedViewDdl(conn, after, true));
    await setComments(conn, moved, after);
  }
  const found = await viewAt(conn, after.schema, after.name);
  const result =
    found?.kind === "v" ? (await readViews(conn, found.oid))[0] : undefined;
  if (!result || !sameView(result, after))
    throw new OriginalInsertError("conflict");
}

/** Apply one recorded view change in the merge or Apply changes transaction
 * (08 DE-14, DR-15). A view that no longer matches its recorded previous
 * definition is a conflict (DR-13). */
export async function applyViewChange(
  tx: Transaction,
  scope: OriginalWriteScope,
  change: ViewChange,
) {
  try {
    await withOriginalWriter(tx, scope, [], (conn) => changeView(conn, change));
  } catch (error) {
    if (error instanceof SqlPolicyError)
      throw new OriginalInsertError("conflict", error.message);
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      /^(42|2B|0A)/.test(error.code)
    )
      throw new OriginalInsertError(
        "conflict",
        "Conflicts with original data.",
      );
    throw error;
  }
}

type SourceRelation = {
  oid: number;
  kind: string;
};

export type QueryTable = {
  columns: { name: string; type: string }[];
  rows: string[];
};
async function branchCatalog(
  conn: postgres.ISql,
  writer: postgres.ISql,
  branch: BranchRelations,
  readRows?: AbortSignal,
  projections?: ReadonlyMap<string, QueryTable>,
) {
  const applier = await createTableApplier(conn, writer, "overlay");
  const done = new Set<string>();
  const schemas = new Set<string>(["public"]);

  async function sourceRelation(schema: string, name: string) {
    const [row] = await conn<
      SourceRelation[]
    >`select c.oid::int as oid, c.relkind::text as kind
          from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname::text = ${schema} and c.relname::text = ${name}
            and c.relkind in ('r','p','v','m','f')`;
    return row;
  }
  async function schemaExists(schema: string) {
    if (branch.unsupportedSchemas.has(schema))
      throw new ViewPreviewUnsupported();
    if (branch.schemas.has(schema)) return true;
    const [row] =
      await conn`select 1 from pg_catalog.pg_namespace where nspname::text = ${schema}`;
    return Boolean(row);
  }
  async function ensureSchema(schema: string) {
    if (schemas.has(schema)) return;
    checkSchema(schema, false);
    if (!(await schemaExists(schema))) return;
    await writer.unsafe(`create schema if not exists ${quote(schema)}`);
    schemas.add(schema);
  }
  async function exists(schema: string, name: string) {
    const key = relationKey(schema, name);
    if (branch.views.has(key)) return branch.views.get(key) !== null;
    if (branch.tables.has(key)) return true;
    if (branch.unsupported.has(key)) throw new ViewPreviewUnsupported();
    if (branch.unsupportedSchemas.has(schema)) return false;
    return Boolean(await sourceRelation(schema, name));
  }
  async function resolve(n: Name, creating = false) {
    if (n.schema) return { schema: n.schema, name: n.name };
    for (const schema of searchPath)
      if (await exists(schema, n.name)) return { schema, name: n.name };
    return creating ? { schema: "public", name: n.name } : undefined;
  }
  async function ensureType(typeOid: number) {
    const [type] = await conn<
      {
        schema: string;
        name: string;
        kind: string;
        element: number;
        labels: string[] | null;
      }[]
    >`select n.nspname::text as schema, t.typname::text as name, t.typtype::text as kind, t.typelem::int as element,
            (select pg_catalog.array_agg(e.enumlabel::text order by e.enumsortorder) from pg_catalog.pg_enum e where e.enumtypid = t.oid) as labels
          from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace where t.oid = ${typeOid}::oid`;
    if (!type) throw new ViewPreviewUnsupported();
    if (type.schema === "pg_catalog") return;
    if (type.kind === "b" && type.element) return ensureType(type.element);
    if (type.kind !== "e" || !type.labels) throw new ViewPreviewUnsupported();
    await ensureSchema(type.schema);
    const [existing] =
      await writer`select 1 from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
          where n.nspname::text = ${type.schema} and t.typname::text = ${type.name}`;
    if (existing) return;
    const [ddl] = await writer<
      { statement: string }[]
    >`select pg_catalog.format('create type %I.%I as enum (%s)', ${type.schema}::text, ${type.name}::text,
            (select pg_catalog.string_agg(pg_catalog.quote_literal(l), ',') from pg_catalog.unnest(${type.labels}::text[]) l)) as statement`;
    if (ddl) await writer.unsafe(ddl.statement);
  }
  async function createTable(
    schema: string,
    name: string,
    columns: { name: string; type: string }[],
  ) {
    await ensureSchema(schema);
    await writer.unsafe(
      `create table ${quote(schema)}.${quote(name)} (${columns.map((c) => `${quote(c.name)} ${c.type}`).join(", ")})`,
    );
  }
  async function branchColumns(
    schema: string,
    columns: { name: string; type: string }[],
  ) {
    const result = [];
    for (const column of columns)
      result.push({
        ...column,
        type: await applier.columnType(column.type, schema),
      });
    return result;
  }
  async function createView(view: ViewState) {
    for (const ref of referencedNames(
      (await parseSqlStatements(view.query))[0]?.stmt,
    ))
      if (ref.schema) await materialize(ref.schema, ref.name);
    await ensureSchema(view.schema);
    await writer.unsafe(await checkedViewDdl(writer, view, false));
    await setComments(writer, undefined, view);
  }
  // Recreate one relation as the branch sees it: a table's columns or a
  // view's definition with the relations it reads.
  async function materialize(schema: string, name: string): Promise<void> {
    const key = relationKey(schema, name);
    if (done.has(key)) return;
    done.add(key);
    if (branch.unsupported.has(key) || branch.unsupportedSchemas.has(schema))
      throw new ViewPreviewUnsupported();
    if (branch.views.has(key)) {
      const view = branch.views.get(key);
      if (view) await createView(view);
      return;
    }
    const projected = projections?.get(key);
    if (projected) {
      await createTable(
        schema,
        name,
        await branchColumns(schema, projected.columns),
      );
      const target = quote(schema) + "." + quote(name);
      for (let offset = 0; offset < projected.rows.length; offset += 256) {
        await writer
          .unsafe(
            `insert into ${target} select * from pg_catalog.json_populate_recordset(null::${target}, $1::text::json)`,
            ["[" + projected.rows.slice(offset, offset + 256).join(",") + "]"],
          )
          .signal(readRows);
      }
      return;
    }
    const created = branch.tables.get(key);
    if (created) {
      await createTable(schema, name, await branchColumns(schema, created));
      return;
    }
    const found = await sourceRelation(schema, name);
    if (!found) return;
    const qualified = quote(schema) + "." + quote(name);
    // Validate the original relation and all underlying read dependencies on the member lease.
    await conn`set local search_path=public,work_system`;
    await withCheckedOrdinaryDdlRead(
      conn,
      "select * from " + qualified,
      async () => {},
    );
    await conn`set local search_path=pg_catalog,pg_temp`;
    if (found.kind === "v") {
      const [view] = await readViews(conn, found.oid);
      if (!view) throw new ViewPreviewUnsupported();
      await createView(view);
      return;
    }
    const columns = await conn<
      { name: string; type: string; typeOid: number }[]
    >`select a.attname::text as name,
            pg_catalog.format_type(a.atttypid, a.atttypmod) as type, a.atttypid::int as "typeOid"
          from pg_catalog.pg_attribute a where a.attrelid = ${found.oid}::oid and a.attnum > 0 and not a.attisdropped
          order by a.attnum`;
    for (const column of columns) await ensureType(column.typeOid);
    await createTable(schema, name, [
      ...columns,
      ...(await branchColumns(schema, branch.addedColumns.get(key) ?? [])),
    ]);
    if (readRows) {
      const fields = columns.map((c) => quote(c.name)).join(", ");
      const copy = `insert into ${qualified} (${fields}) select ${fields} from pg_catalog.json_populate_recordset(null::${qualified}, $1::text::json)`;
      for await (const batch of conn
        .unsafe<{ encoded: string }[]>(
          `select pg_catalog.row_to_json(r)::text as encoded from ${qualified} r`,
        )
        .signal(readRows)
        .cursor(256)) {
        await writer
          .unsafe(copy, ["[" + batch.map((row) => row.encoded).join(",") + "]"])
          .signal(readRows);
      }
    }
  }
  return { resolve, ensureSchema, materialize, sourceRelation };
}

export function readViewBranch(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  branch: BranchRelations,
  sql: string,
  limit: number,
  signal: AbortSignal,
  projections: ReadonlyMap<string, QueryTable>,
) {
  return withCheckedOrdinaryDdlRead(source, "select 1", (conn) =>
    overlay.preview(async (writer) => {
      const catalog = await branchCatalog(
        conn,
        writer,
        branch,
        signal,
        projections,
      );
      for (const stmt of await parseSqlStatements(sql)) {
        for (const ref of referencedNames(stmt.stmt)) {
          const resolved = await catalog.resolve(ref);
          if (resolved)
            await catalog.materialize(resolved.schema, resolved.name);
        }
      }
      return consumeReplayMetric(writer, sql, limit, signal);
    }),
  );
}

/** Calculate the view changes of one SQL statement on the data branch. The
 * caller has already resolved the branch's changes into `branch`. */
export function previewViewDdl(
  source: postgres.ISql,
  overlay: Awaited<ReturnType<typeof openWriteOverlay>>,
  branch: BranchRelations,
  sql: string,
) {
  return withCheckedOrdinaryDdlRead(source, "select 1", (conn) =>
    overlay.preview(async (writer) => {
      const statements = await parseSqlStatements(sql);
      if (statements.length !== 1 || !statements[0]?.stmt) reject();
      const ast = statements[0].stmt;
      if (!isViewStatement(ast)) reject();
      const names = statementNames(ast);
      const { resolve, ensureSchema, materialize, sourceRelation } =
        await branchCatalog(conn, writer, branch);
      // Views that read a target make DROP without CASCADE and an incompatible
      // replacement fail the same way they would on the original.
      async function materializeDependents(schema: string, name: string) {
        const found = await sourceRelation(schema, name);
        if (found) {
          const dependents = await conn<
            { schema: string; name: string }[]
          >`select distinct n.nspname::text as schema, v.relname::text as name
            from pg_catalog.pg_depend d join pg_catalog.pg_rewrite r on r.oid = d.objid
            join pg_catalog.pg_class v on v.oid = r.ev_class join pg_catalog.pg_namespace n on n.oid = v.relnamespace
            where d.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass and d.refobjid = ${found.oid}::oid and v.oid <> ${found.oid}::oid`;
          for (const d of dependents) {
            const key = relationKey(d.schema, d.name);
            if (branch.views.has(key) && !branch.views.get(key)) continue;
            await materialize(d.schema, d.name);
            await materializeDependents(d.schema, d.name);
          }
        }
        for (const [key, view] of branch.views) {
          if (!view) continue;
          const refs = referencedNames(
            (await parseSqlStatements(view.query))[0]?.stmt,
          );
          if (refs.some((r) => r.schema === schema && r.name === name)) {
            await materialize(view.schema, view.name);
            const [s, n] = JSON.parse(key) as [string, string];
            await materializeDependents(s, n);
          }
        }
      }

      for (const schema of names.schemas) await ensureSchema(schema);
      for (const ref of names.references) {
        const resolved = await resolve(ref);
        if (resolved) await materialize(resolved.schema, resolved.name);
      }
      for (const target of names.targets) {
        const resolved = await resolve(target, "ViewStmt" in ast);
        if (!resolved) continue;
        await ensureSchema(resolved.schema);
        await materialize(resolved.schema, resolved.name);
        await materializeDependents(resolved.schema, resolved.name);
      }

      await writer`set local search_path = pg_catalog`;
      const before = await readViews(writer);
      const dependencies = await writer<
        { view: number; uses: number }[]
      >`select distinct r.ev_class::int as view, d.refobjid::int as uses
        from pg_catalog.pg_rewrite r join pg_catalog.pg_depend d on d.objid = r.oid and d.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
        where d.refobjid <> r.ev_class`;
      await writer`set local search_path = public, work_system`;
      const [path] = await writer<
        { schemas: string[] }[]
      >`select pg_catalog.current_schemas(true)::pg_catalog.text[] as schemas`;
      const proof = new ReadProof(
        new ReadCatalog(writer, path?.schemas ?? searchPath),
      );
      const [checked] = await prepareStructuredSql(
        sql,
        "write",
        async (batch) => {
          const decisions: boolean[] = [];
          for (const item of batch) {
            try {
              if ("ViewStmt" in item.ast)
                await proof.statement(item.ast, new Map());
              decisions.push(isViewStatement(item.ast));
            } catch (e) {
              if (!(e instanceof UnprovedRead)) throw e;
              decisions.push(false);
            }
          }
          return decisions;
        },
      );
      if (!checked) reject();
      await writer.unsafe(checked);
      await writer`set local search_path = pg_catalog`;
      const after = await readViews(writer);
      const [observed] = await conn<
        { at: Date }[]
      >`select pg_catalog.statement_timestamp() as at`;
      const afterByOid = new Map(after.map((v) => [v.oid, v]));
      const beforeOids = new Set(before.map((v) => v.oid));
      const changes: ViewChange[] = [];
      for (const view of before) {
        const next = afterByOid.get(view.oid);
        if (!next) changes.push({ before: viewState(view), after: null });
        else if (!sameView(view, next))
          changes.push({ before: viewState(view), after: viewState(next) });
      }
      for (const view of after)
        if (!beforeOids.has(view.oid))
          changes.push({ before: null, after: viewState(view) });
      // A view is removed before the views it reads (DROP ... CASCADE).
      const oidOf = new Map(
        before.map((v) => [relationKey(v.schema, v.name), v.oid]),
      );
      const reads = (a: ViewChange, b: ViewChange) => {
        const aOid =
          a.before && oidOf.get(relationKey(a.before.schema, a.before.name));
        const bOid =
          b.before && oidOf.get(relationKey(b.before.schema, b.before.name));
        return dependencies.some((d) => d.view === aOid && d.uses === bOid);
      };
      changes.sort((a, b) => (reads(a, b) ? -1 : reads(b, a) ? 1 : 0));
      return {
        changes,
        structureReadAt: new Date(observed?.at ?? Date.now()).toISOString(),
      };
    }),
  );
}
