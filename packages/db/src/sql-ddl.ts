// 08 DE-09. DDL in the SQL editor is recorded as the same structure changes
// the Structure view records. Each supported statement maps to one or more
// structure commands. Row statements and reads run in order between them.
import { parse, scan } from "libpg-query";
import {
  prepareStructuredSql,
  SqlPolicyError,
  type SqlStatement,
} from "./sql-policy.ts";
import { literalText } from "./sql-update-preview.ts";
import { isViewStatement } from "./view-ddl.ts";

type Place = { statement_index: number; line: number };
export type SqlDdlStep = Place &
  (
    | {
        kind: "command";
        name: string;
        input: Record<string, unknown>;
        // DROP SCHEMA without CASCADE fails when the schema has tables.
        restrict?: true;
      }
    | { kind: "rows"; sql: string }
    | { kind: "read"; sql: string }
  );

type Column = {
  name: string;
  type: string;
  defaultValue: string;
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  references?: {
    schema: string;
    table: string;
    column: string;
    onDelete: string;
  };
};
type Token = { start: number; end: number; text: string };
type Fields = Record<string, unknown>;

const rowStatements = new Set([
  "InsertStmt",
  "UpdateStmt",
  "DeleteStmt",
  "TruncateStmt",
  "MergeStmt",
]);

class Unsupported extends Error {}
function unsupported(): never {
  throw new Unsupported();
}

function fields(node: unknown): Fields {
  return node !== null && typeof node === "object" ? (node as Fields) : {};
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function text(value: unknown) {
  return typeof value === "string" ? value : unsupported();
}
function names(items: unknown) {
  return list(items).map((item) => text(fields(fields(item).String).sval));
}
function tagged(node: unknown) {
  const [entry] = Object.entries(fields(node));
  return entry ? { tag: entry[0], value: fields(entry[1]) } : unsupported();
}
function relation(node: unknown) {
  const r = fields(node);
  if (r.catalogname) unsupported();
  return {
    schema: typeof r.schemaname === "string" ? r.schemaname : "public",
    table: text(r.relname),
  };
}
// DROP and COMMENT name objects as [schema.]name lists.
function qualified(parts: string[]) {
  if (parts.length === 1) return { schema: "public", name: parts[0] as string };
  if (parts.length === 2)
    return { schema: parts[0] as string, name: parts[1] as string };
  unsupported();
}

const catalogTypes: Record<string, string> = {
  int8: "bigint",
  int4: "integer",
  int2: "smallint",
  float4: "real",
  float8: "double precision",
  bool: "boolean",
  bpchar: "character",
  timestamptz: "timestamptz",
  timestamp: "timestamp",
  timetz: "timetz",
};
function typeText(node: unknown) {
  const t = fields(node);
  if (t.arrayBounds || t.setof || t.pct_type) unsupported();
  const parts = names(t.names);
  const modifiers = list(t.typmods).map((m) => {
    const constant = fields(fields(m).A_Const);
    const value = fields(constant.ival).ival;
    return typeof value === "number" ? value : 0;
  });
  const base =
    parts[0] === "pg_catalog" && parts.length === 2
      ? (catalogTypes[parts[1] as string] ?? (parts[1] as string))
      : parts.join(".");
  return modifiers.length ? `${base}(${modifiers.join(",")})` : base;
}

const deleteActions: Record<string, string> = {
  a: "NO ACTION",
  r: "RESTRICT",
  c: "CASCADE",
  n: "SET NULL",
  d: "SET DEFAULT",
};
function foreignKey(c: Fields): NonNullable<Column["references"]> {
  const keys = names(c.pk_attrs);
  if (keys.length !== 1 || c.fk_upd_action !== "a" || c.fk_matchtype === "f")
    unsupported();
  const target = relation(c.pktable);
  return {
    schema: target.schema,
    table: target.table,
    column: keys[0] as string,
    onDelete: deleteActions[text(c.fk_del_action)] ?? unsupported(),
  };
}

/** The SQL text of a DEFAULT expression: the tokens after DEFAULT up to the
 * next constraint, the end of the column or the end of the statement. */
function defaultAfter(
  sql: Buffer,
  tokens: readonly Token[],
  keyword: number,
  stops: ReadonlySet<number>,
) {
  const start = tokens.findIndex((t) => t.start === keyword);
  let depth = 0;
  let end = start;
  for (let i = start + 1; i < tokens.length; i++) {
    const token = tokens[i] as Token;
    if (stops.has(token.start) || token.text === ";") break;
    if (token.text === "(") depth++;
    if (token.text === ")" && --depth < 0) break;
    if (token.text === "," && depth === 0) break;
    end = i;
  }
  if (start < 0 || end === start) unsupported();
  return sql
    .subarray((tokens[start + 1] as Token).start, (tokens[end] as Token).end)
    .toString()
    .trim();
}

function columnOf(
  def: Fields,
  sql: Buffer,
  tokens: readonly Token[],
  stops: ReadonlySet<number>,
): Column {
  if (def.collClause || def.raw_default || def.generated || def.identity)
    unsupported();
  const column: Column = {
    name: text(def.colname),
    type: typeText(def.typeName),
    defaultValue: "",
    nullable: true,
    primaryKey: false,
    unique: false,
  };
  for (const item of list(def.constraints)) {
    const c = fields(fields(item).Constraint);
    if (c.conname) unsupported();
    switch (c.contype) {
      case "CONSTR_NOTNULL":
        column.nullable = false;
        break;
      case "CONSTR_NULL":
        column.nullable = true;
        break;
      case "CONSTR_DEFAULT":
        column.defaultValue = defaultAfter(
          sql,
          tokens,
          Number(c.location),
          stops,
        );
        break;
      case "CONSTR_IDENTITY":
        if (c.generated_when !== "d" || c.options) unsupported();
        column.defaultValue = "generated by default as identity";
        break;
      case "CONSTR_PRIMARY":
        column.primaryKey = true;
        column.nullable = false;
        break;
      case "CONSTR_UNIQUE":
        column.unique = true;
        break;
      case "CONSTR_FOREIGN":
        column.references = foreignKey(c);
        break;
      default:
        unsupported();
    }
  }
  return column;
}

// Constraint locations bound DEFAULT expressions in the statement.
function constraintStarts(ast: unknown) {
  const starts = new Set<number>();
  const pending: unknown[] = [ast];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) pending.push(...value);
    else if (value && typeof value === "object") {
      const c = fields((value as Fields).Constraint);
      if (typeof c.location === "number") starts.add(c.location);
      pending.push(...Object.values(value));
    }
  }
  return starts;
}

function createTable(stmt: Fields, sql: Buffer, tokens: readonly Token[]) {
  if (stmt.inhRelations || stmt.partspec || stmt.partbound || stmt.ofTypename)
    unsupported();
  if (stmt.options || stmt.tablespacename || stmt.accessMethod) unsupported();
  if (stmt.oncommit !== "ONCOMMIT_NOOP" || stmt.if_not_exists) unsupported();
  const stops = constraintStarts(stmt);
  const target = relation(stmt.relation);
  if (fields(stmt.relation).relpersistence !== "p") unsupported();
  const columns: Column[] = [];
  const tableConstraints: Fields[] = [];
  for (const element of list(stmt.tableElts)) {
    const { tag, value } = tagged(element);
    if (tag === "ColumnDef") columns.push(columnOf(value, sql, tokens, stops));
    else if (tag === "Constraint") tableConstraints.push(value);
    else unsupported();
  }
  // A table constraint on one column is the same as the column's constraint.
  for (const c of tableConstraints) {
    if (c.conname) unsupported();
    const keyNames = names(
      c.contype === "CONSTR_FOREIGN" ? c.fk_attrs : c.keys,
    );
    const column = columns.find((col) => col.name === keyNames[0]);
    if (keyNames.length !== 1 || !column) unsupported();
    if (c.contype === "CONSTR_PRIMARY") {
      column.primaryKey = true;
      column.nullable = false;
    } else if (c.contype === "CONSTR_UNIQUE") column.unique = true;
    else if (c.contype === "CONSTR_FOREIGN") column.references = foreignKey(c);
    else unsupported();
  }
  return {
    name: "table.create",
    input: { ...target, description: "", columns },
  };
}

function alterTable(stmt: Fields, sql: Buffer, tokens: readonly Token[]) {
  if (stmt.objtype !== "OBJECT_TABLE" || stmt.missing_ok) unsupported();
  const target = relation(stmt.relation);
  const stops = constraintStarts(stmt);
  // AlterTableCmd has no location. Each SET DEFAULT follows its own SET token.
  const setDefaults = tokens
    .filter(
      (t, i) =>
        t.text.toUpperCase() === "DEFAULT" &&
        tokens[i - 1]?.text.toUpperCase() === "SET",
    )
    .map((t) => t.start);
  return list(stmt.cmds).map((item) => {
    const cmd = fields(fields(item).AlterTableCmd);
    if (cmd.behavior === "DROP_CASCADE" || cmd.missing_ok) unsupported();
    const column = typeof cmd.name === "string" ? cmd.name : undefined;
    const def = fields(cmd.def);
    const change = (input: Fields) => ({
      name: "table.alter",
      input: { ...target, ...input },
    });
    switch (cmd.subtype) {
      case "AT_AddColumn":
        return change({
          addColumn: columnOf(fields(def.ColumnDef), sql, tokens, stops),
        });
      case "AT_DropColumn":
        return change({ dropColumn: column ?? unsupported() });
      case "AT_AlterColumnType": {
        const definition = fields(def.ColumnDef);
        if (definition.raw_default || definition.collClause) unsupported();
        return change({
          column: column ?? unsupported(),
          alterColumn: { type: typeText(definition.typeName) },
        });
      }
      case "AT_ColumnDefault":
        return change({
          column: column ?? unsupported(),
          alterColumn: {
            defaultValue: cmd.def
              ? defaultAfter(
                  sql,
                  tokens,
                  setDefaults.shift() ?? unsupported(),
                  stops,
                )
              : "",
          },
        });
      case "AT_SetNotNull":
      case "AT_DropNotNull":
        return change({
          column: column ?? unsupported(),
          alterColumn: { nullable: cmd.subtype === "AT_DropNotNull" },
        });
      default:
        return unsupported();
    }
  });
}

function rename(stmt: Fields) {
  if (stmt.missing_ok) unsupported();
  const newName = text(stmt.newname);
  switch (stmt.renameType) {
    case "OBJECT_SCHEMA":
      return {
        name: "schema.rename",
        input: { schema: text(stmt.subname), newName },
      };
    case "OBJECT_TABLE":
      return {
        name: "table.rename",
        input: { ...relation(stmt.relation), newName },
      };
    case "OBJECT_COLUMN":
      if (stmt.relationType !== "OBJECT_TABLE") unsupported();
      return {
        name: "table.alter",
        input: {
          ...relation(stmt.relation),
          column: text(stmt.subname),
          newName,
        },
      };
    default:
      unsupported();
  }
}

function drop(stmt: Fields) {
  if (stmt.missing_ok || stmt.concurrent) unsupported();
  const cascade = stmt.behavior === "DROP_CASCADE";
  switch (stmt.removeType) {
    case "OBJECT_SCHEMA":
      // schema.drop also removes the schema's tables (DE-08), as CASCADE does.
      return list(stmt.objects).map((o) => ({
        name: "schema.drop",
        input: { schema: text(fields(fields(o).String).sval) },
        ...(!cascade && { restrict: true as const }),
      }));
    case "OBJECT_TABLE":
      if (cascade) unsupported();
      return list(stmt.objects).map((o) => {
        const { schema, name } = qualified(names(fields(fields(o).List).items));
        return { name: "table.drop", input: { schema, table: name } };
      });
    case "OBJECT_INDEX":
      if (cascade) unsupported();
      return list(stmt.objects).map((o) => {
        const { schema, name } = qualified(names(fields(fields(o).List).items));
        // The server finds the index's table on the branch.
        return { name: "index.drop", input: { schema, index: name } };
      });
    default:
      unsupported();
  }
}

function createIndex(stmt: Fields) {
  if (
    stmt.unique ||
    stmt.primary ||
    stmt.isconstraint ||
    stmt.whereClause ||
    stmt.indexIncludingParams ||
    stmt.options ||
    stmt.tableSpace ||
    stmt.if_not_exists ||
    stmt.nulls_not_distinct ||
    stmt.accessMethod !== "btree"
  )
    unsupported();
  const target = relation(stmt.relation);
  const columns = list(stmt.indexParams).map((param) => {
    const element = fields(fields(param).IndexElem);
    if (
      element.expr ||
      element.collation ||
      element.opclass ||
      element.ordering !== "SORTBY_DEFAULT" ||
      element.nulls_ordering !== "SORTBY_NULLS_DEFAULT"
    )
      unsupported();
    return text(element.name);
  });
  const index =
    typeof stmt.idxname === "string"
      ? stmt.idxname
      : [target.table, ...columns, "idx"].join("_");
  return { name: "index.create", input: { ...target, index, columns } };
}

function comment(stmt: Fields) {
  const parts = names(fields(fields(stmt.object).List).items);
  const description = typeof stmt.comment === "string" ? stmt.comment : null;
  if (stmt.objtype === "OBJECT_TABLE") {
    const { schema, name } = qualified(parts);
    return { name: "comment.set", input: { schema, table: name, description } };
  }
  if (stmt.objtype === "OBJECT_COLUMN") {
    const column = parts.pop() ?? unsupported();
    const { schema, name } = qualified(parts);
    return {
      name: "comment.set",
      input: { schema, table: name, column, description },
    };
  }
  unsupported();
}

function createSchema(stmt: Fields) {
  if (stmt.schemaElts || stmt.if_not_exists || stmt.authrole) unsupported();
  return { name: "schema.create", input: { schema: text(stmt.schemaname) } };
}

async function commandsOf(statement: SqlStatement) {
  // Locations are byte offsets within the statement's own text.
  const sql = Buffer.from(statement.sql);
  const [parsed] = (await parse(statement.sql)).stmts ?? [];
  const { tag, value } = tagged(parsed?.stmt);
  const tokens = (await scan(statement.sql)).tokens.filter(
    (t) => t.tokenName !== "SQL_COMMENT" && t.tokenName !== "C_COMMENT",
  );
  switch (tag) {
    case "CreateSchemaStmt":
      return [createSchema(value)];
    case "CreateStmt":
      return [createTable(value, sql, tokens)];
    case "AlterTableStmt":
      return alterTable(value, sql, tokens);
    case "RenameStmt":
      return [rename(value)];
    case "DropStmt":
      return drop(value);
    case "IndexStmt":
      return [createIndex(value)];
    case "CommentStmt":
      return [comment(value)];
    default:
      unsupported();
  }
}

/** The ordered steps for a batch with DDL, or undefined for a batch without
 * DDL. A batch with any statement Work System can't record is rejected before
 * any step runs (DQ-04, DQ-12). */
export async function sqlDdlPlan(
  sql: string,
): Promise<SqlDdlStep[] | undefined> {
  let statements: readonly SqlStatement[] = [];
  await prepareStructuredSql(sql, "write", async (batch) => {
    statements = batch;
    return batch.map(() => true);
  });
  const kinds = statements.map((s) => Object.keys(s.ast)[0] ?? "");
  if (kinds.every((kind) => kind === "SelectStmt" || rowStatements.has(kind)))
    return;
  const steps: SqlDdlStep[] = [];
  for (const [i, statement] of statements.entries()) {
    const place = {
      statement_index: statement.statement_index,
      line: statement.line,
    };
    const kind = kinds[i] as string;
    if (rowStatements.has(kind)) {
      steps.push({ ...place, kind: "rows", sql: statement.sql });
      continue;
    }
    if (kind === "SelectStmt" && !statement.writes) {
      steps.push({ ...place, kind: "read", sql: statement.sql });
      continue;
    }
    if (isViewStatement(statement.ast)) {
      steps.push({
        ...place,
        kind: "command",
        name: "view.execute",
        input: { sql: statement.sql },
      });
      continue;
    }
    try {
      for (const command of await commandsOf(statement))
        steps.push({ ...place, kind: "command", ...command });
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      throw new SqlPolicyError(
        "This statement isn't supported in the SQL editor yet.",
        "invalid_input",
        place.statement_index,
        place.line,
      );
    }
  }
  return steps;
}

/** 08 DE-09. A single `INSERT ... VALUES` of constants, the form that adds
 * rows to a table this branch creates. `DEFAULT` is undefined. */
export async function literalInsertRows(sql: string): Promise<
  | {
      schema: string;
      table: string;
      columns: string[] | undefined;
      rows: (string | null | undefined)[][];
    }
  | undefined
> {
  const parsed = await parse(sql);
  const [only, ...rest] = parsed.stmts ?? [];
  const stmt = only?.stmt;
  if (rest.length || !stmt || !("InsertStmt" in stmt)) return;
  const insert = stmt.InsertStmt;
  const source =
    insert.selectStmt && "SelectStmt" in insert.selectStmt
      ? insert.selectStmt.SelectStmt
      : undefined;
  if (
    !insert.relation?.relname ||
    !source?.valuesLists?.length ||
    insert.onConflictClause ||
    insert.returningClause ||
    insert.withClause
  )
    return;
  const columns: string[] = [];
  for (const item of insert.cols ?? []) {
    const name = "ResTarget" in item ? item.ResTarget.name : undefined;
    if (!name) return;
    columns.push(name);
  }
  const rows: (string | null | undefined)[][] = [];
  for (const row of source.valuesLists) {
    const values: (string | null | undefined)[] = [];
    for (const item of "List" in row ? (row.List.items ?? []) : []) {
      if ("SetToDefault" in item) {
        values.push(undefined);
        continue;
      }
      const value = literalText(item);
      if (value === undefined) return;
      values.push(value);
    }
    rows.push(values);
  }
  return {
    schema: insert.relation.schemaname ?? "public",
    table: insert.relation.relname,
    columns: insert.cols ? columns : undefined,
    rows,
  };
}

/** The read-only source of a single INSERT. Token positions are byte offsets. */
export async function insertSource(sql: string) {
  const statements = (await parse(sql)).stmts;
  const ast = statements?.[0]?.stmt;
  if (statements?.length !== 1 || !ast || !("InsertStmt" in ast)) return;
  const ins = ast.InsertStmt;
  if (
    !ins.selectStmt ||
    ins.withClause ||
    ins.onConflictClause ||
    ins.returningClause ||
    !ins.relation?.relname ||
    ins.relation.catalogname ||
    ins.relation.alias ||
    (ins.override && ins.override !== "OVERRIDING_NOT_SET")
  )
    return;
  const tokens = (await scan(sql)).tokens.filter(
    (t) => t.tokenName !== "SQL_COMMENT" && t.tokenName !== "C_COMMENT",
  );
  const index = tokens.findIndex((t) => t.start === ins.relation?.location);
  if (index < 0) return;
  let i = index + (ins.relation.schemaname ? 3 : 1);
  const columns: string[] = [];
  if (ins.cols?.length) {
    for (const col of ins.cols) {
      if (
        !("ResTarget" in col) ||
        !col.ResTarget.name ||
        col.ResTarget.indirection
      )
        return;
      columns.push(col.ResTarget.name);
    }
    i += 2 * columns.length + 1;
  }
  const start = tokens[i];
  if (!start) return;
  const query = Buffer.from(sql).subarray(start.start).toString("utf8");
  return {
    schema: ins.relation.schemaname ?? "public",
    table: ins.relation.relname,
    columns: columns.length ? columns : undefined,
    query,
  };
}
