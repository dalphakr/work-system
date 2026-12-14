// External documents read one named physical relation through a server-built
// SELECT. The release guard and ws_sql_reader role for the general reader
// exist only on the default RDB.
import type { Node } from "libpg-query";
import type postgres from "postgres";
import { consumeStatements } from "./consume-statements.ts";
import { ReadCatalog, UnprovedRead } from "./read-catalog.ts";
import { quote } from "./row-preview.ts";
import {
  parseSqlStatements,
  prepareStructuredSql,
  SqlPolicyError,
} from "./sql-policy.ts";
import { ReadProof } from "./structured-read.ts";

function unsupported(): never {
  throw new SqlPolicyError(
    "Choose one read-only query on a selected external table.",
  );
}
function onlyKeys(value: object, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function column(node: Node | undefined) {
  if (!node || !("ColumnRef" in node)) return;
  const fields = node.ColumnRef.fields;
  const first = fields?.[0];
  if (fields?.length === 1 && first && "String" in first && first.String.sval)
    return first.String.sval;
}

function operand(node: Node | undefined): string {
  const field = column(node);
  if (field) return quote(field);
  if (!node || !("A_Const" in node)) unsupported();
  const value = node.A_Const;
  if (value.isnull) return "null";
  if (value.boolval) return value.boolval.boolval ? "true" : "false";
  if (value.ival) return String(value.ival.ival ?? 0);
  const integer = value.fval?.fval;
  if (integer && /^-?\d+$/.test(integer)) return integer;
  if (value.sval) {
    const text = value.sval.sval ?? "";
    if (text.includes("\0")) unsupported();
    // Explicit escape syntax does not depend on standard_conforming_strings.
    return `E'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
  }
  return unsupported();
}

const comparisons = new Set(["=", "<>", "<", "<=", ">", ">="]);

function predicate(node: Node): string {
  if ("A_Expr" in node) {
    const { kind, name, lexpr, rexpr } = node.A_Expr;
    const parts = name?.map((part) =>
      "String" in part ? part.String.sval : "",
    );
    const op = parts?.at(-1);
    if (
      kind !== "AEXPR_OP" ||
      !op ||
      !comparisons.has(op) ||
      !(
        parts?.length === 1 ||
        (parts?.length === 2 && parts[0] === "pg_catalog")
      )
    )
      unsupported();
    return `(${operand(lexpr)} operator(pg_catalog.${op}) ${operand(rexpr)})`;
  }
  if ("BoolExpr" in node) {
    const { boolop, args = [] } = node.BoolExpr;
    const [first] = args;
    if (boolop === "NOT_EXPR" && args.length === 1 && first)
      return `(not ${predicate(first)})`;
    if (args.length < 2 || (boolop !== "AND_EXPR" && boolop !== "OR_EXPR"))
      unsupported();
    return `(${args.map(predicate).join(boolop === "AND_EXPR" ? " and " : " or ")})`;
  }
  if ("NullTest" in node) {
    const { arg, argisrow, nulltesttype } = node.NullTest;
    if (
      argisrow ||
      (nulltesttype !== "IS_NULL" && nulltesttype !== "IS_NOT_NULL")
    )
      unsupported();
    return `(${operand(arg)} is ${nulltesttype === "IS_NOT_NULL" ? "not " : ""}null)`;
  }
  return operand(node);
}

export async function externalDocumentPlan(input: string) {
  const statements = await parseSqlStatements(input);
  const first = statements[0]?.stmt;
  if (!first) unsupported();
  const from =
    "SelectStmt" in first ? first.SelectStmt.fromClause?.[0] : undefined;
  const target =
    from && "RangeVar" in from
      ? from.RangeVar
      : "DeleteStmt" in first
        ? first.DeleteStmt.relation
        : "UpdateStmt" in first
          ? first.UpdateStmt.relation
          : "InsertStmt" in first
            ? first.InsertStmt.relation
            : undefined;
  const schema = target?.schemaname,
    table = target?.relname;
  if (!schema || !table) unsupported();
  return {
    schema,
    read: (tx: postgres.TransactionSql, limit: number, signal: AbortSignal) =>
      read(tx, input, { schema, table }, limit, signal),
  };
}

function projection(stmt: Node, limit: number) {
  if (!("SelectStmt" in stmt)) unsupported();
  const select = stmt.SelectStmt;
  if (
    !onlyKeys(select, [
      "op",
      "targetList",
      "fromClause",
      "whereClause",
      "sortClause",
      "limitCount",
      "limitOption",
    ]) ||
    select.op !== "SETOP_NONE" ||
    !select.targetList?.length ||
    select.fromClause?.length !== 1
  )
    unsupported();
  const source = select.fromClause[0];
  if (!source || !("RangeVar" in source)) unsupported();
  const { schemaname: schema, relname: table } = source.RangeVar;
  if (
    !schema ||
    !table ||
    !onlyKeys(source.RangeVar, [
      "schemaname",
      "relname",
      "inh",
      "relpersistence",
      "location",
    ])
  )
    unsupported();
  const fields = select.targetList.map((target) => {
    if (!("ResTarget" in target) || target.ResTarget.indirection) unsupported();
    const { name, val } = target.ResTarget;
    const field = column(val);
    let expression: string;
    if (field) expression = quote(field);
    else if (
      val &&
      "ColumnRef" in val &&
      val.ColumnRef.fields?.length === 1 &&
      val.ColumnRef.fields[0] &&
      "A_Star" in val.ColumnRef.fields[0] &&
      !name
    )
      expression = "*";
    else if (
      val &&
      "FuncCall" in val &&
      val.FuncCall.agg_star &&
      onlyKeys(val.FuncCall, [
        "agg_star",
        "funcname",
        "funcformat",
        "location",
      ]) &&
      ["count", "pg_catalog.count"].includes(
        val.FuncCall.funcname
          ?.map((n) => ("String" in n ? n.String.sval : ""))
          .join(".") ?? "",
      )
    )
      expression = "pg_catalog.count(*)";
    else unsupported();
    return name ? `${expression} as ${quote(name)}` : expression;
  });
  const where = select.whereClause
    ? ` where ${predicate(select.whereClause)}`
    : "";
  const order = (select.sortClause ?? []).map((n) => {
    if (!("SortBy" in n)) unsupported();
    const field = column(n.SortBy.node);
    if (
      !field ||
      !["SORTBY_DEFAULT", "SORTBY_ASC", "SORTBY_DESC"].includes(
        n.SortBy.sortby_dir ?? "",
      ) ||
      n.SortBy.sortby_nulls !== "SORTBY_NULLS_DEFAULT" ||
      n.SortBy.useOp
    )
      unsupported();
    return (
      quote(field) + (n.SortBy.sortby_dir === "SORTBY_DESC" ? " desc" : " asc")
    );
  });
  let requestedLimit: number | undefined;
  if (select.limitCount) {
    if (
      select.limitOption !== "LIMIT_OPTION_COUNT" ||
      !("A_Const" in select.limitCount) ||
      !select.limitCount.A_Const.ival
    )
      unsupported();
    const n = select.limitCount.A_Const.ival.ival ?? 0;
    if (!Number.isSafeInteger(n) || n < 0) unsupported();
    requestedLimit = n;
  }
  const relation = `${quote(schema)}.${quote(table)}`;
  const query = `select ${fields.join(", ")} from only ${relation}${where}${order.length ? ` order by ${order.join(", ")}` : ""}`;
  return `${query} limit ${Math.min(requestedLimit ?? limit + 1, limit + 1)}`;
}

async function read(
  tx: postgres.TransactionSql,
  input: string,
  target: { schema: string; table: string },
  limit: number,
  signal: AbortSignal,
) {
  const start = performance.now();
  await tx`set local statement_timeout='30s'`.signal(signal);
  // Keep the ordinary relation definition fixed through result consumption.
  // Only catalog builtins and checked scalar columns can appear in the emitted SQL.
  const relation = `${quote(target.schema)}.${quote(target.table)}`;
  await tx
    .unsafe(`lock table only ${relation} in access share mode`)
    .signal(signal);
  const proof = new ReadProof(
    new ReadCatalog(tx, ["pg_catalog"], signal),
    (r) => {
      if (
        r.kind !== "r" ||
        r.schema !== target.schema ||
        r.table !== target.table
      )
        unsupported();
    },
  );
  let query: string | undefined;
  const checked = await prepareStructuredSql(input, "read", async (batch) => {
    const accepted = batch.map(() => false);
    for (const [i, item] of batch.entries()) {
      try {
        await proof.statement(item.ast, new Map());
        if (!item.writes) query = projection(item.ast, limit);
        accepted[i] = true;
      } catch (e) {
        if (e instanceof UnprovedRead || e instanceof SqlPolicyError) break;
        throw e;
      }
    }
    return accepted;
  });
  if (checked.length !== 1 || !query) unsupported();
  const result = await consumeStatements(
    tx,
    query,
    [query],
    limit,
    signal,
    start,
  );
  return { ...result, resultAt: new Date().toISOString() };
}
