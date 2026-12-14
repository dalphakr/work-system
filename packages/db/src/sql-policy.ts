// P-221 checks SQL syntax before execution. The caller owns the transaction,
// restricted database role, object privileges and viewer identity.
import { type Node as AstNode, hasSqlDetails, parse, scan } from "libpg-query";

export class SqlPolicyError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid_input"
      | "read_only"
      | "sql_error" = "invalid_input",
    readonly statement_index?: number,
    readonly line?: number,
    readonly position?: number,
    readonly sqlstate?: string,
  ) {
    super(message);
  }
}

function reject(): never {
  throw new SqlPolicyError("This statement isn't allowed in Work System.");
}

export function checkSchema(name: unknown, existing: boolean) {
  if (typeof name !== "string") reject();
  if (
    name === "work_system" ||
    name.startsWith("work_system_") ||
    name === "information_schema" ||
    name.startsWith("pg_") ||
    (existing && name === "public")
  )
    throw new SqlPolicyError("This schema name is reserved.");
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function identifier(node: unknown) {
  if (
    !record(node) ||
    !record(node.String) ||
    typeof node.String.sval !== "string"
  )
    reject();
  return node.String.sval;
}

const relations = new Set<unknown>([
  "OBJECT_TABLE",
  "OBJECT_INDEX",
  "OBJECT_VIEW",
]);
const relationParts = new Set<unknown>([
  "OBJECT_COLUMN",
  "OBJECT_TABCONSTRAINT",
]);
const columnAndConstraintChanges = new Set<unknown>([
  "AT_AddColumn",
  "AT_DropColumn",
  "AT_ColumnDefault",
  "AT_DropNotNull",
  "AT_SetNotNull",
  "AT_AlterColumnType",
  "AT_AddConstraint",
  "AT_DropConstraint",
  "AT_AlterConstraint",
  "AT_ValidateConstraint",
  "AT_AddIdentity",
  "AT_SetIdentity",
  "AT_DropIdentity",
  "AT_SetExpression",
  "AT_DropExpression",
]);

function checkStatement(kind: string, stmt: Record<string, unknown>) {
  switch (kind) {
    case "SelectStmt":
    case "InsertStmt":
    case "UpdateStmt":
    case "DeleteStmt":
    case "MergeStmt":
    case "CreateStmt":
    case "TruncateStmt":
    case "ViewStmt":
      return;
    case "IndexStmt":
      if (stmt.concurrent) reject();
      return;
    case "CreateTableAsStmt":
      if (stmt.objtype !== "OBJECT_TABLE") reject();
      return;
    case "CreateSchemaStmt":
      if (stmt.authrole) reject();
      checkSchema(stmt.schemaname, false);
      return;
    case "RenameStmt":
      if (stmt.renameType === "OBJECT_SCHEMA") {
        checkSchema(stmt.subname, true);
        checkSchema(stmt.newname, true);
      } else if (
        !relations.has(stmt.renameType) &&
        !(
          stmt.renameType === "OBJECT_COLUMN" &&
          relations.has(stmt.relationType)
        ) &&
        stmt.renameType !== "OBJECT_TABCONSTRAINT"
      )
        reject();
      return;
    case "DropStmt":
      if (stmt.concurrent) reject();
      if (stmt.removeType === "OBJECT_SCHEMA") {
        if (!Array.isArray(stmt.objects)) reject();
        for (const object of stmt.objects)
          checkSchema(identifier(object), true);
      } else if (!relations.has(stmt.removeType)) reject();
      return;
    case "AlterTableStmt":
      if (!relations.has(stmt.objtype) || !Array.isArray(stmt.cmds)) reject();
      for (const cmd of stmt.cmds)
        if (
          !record(cmd) ||
          !record(cmd.AlterTableCmd) ||
          !columnAndConstraintChanges.has(cmd.AlterTableCmd.subtype)
        )
          reject();
      return;
    case "AlterObjectSchemaStmt":
      if (!relations.has(stmt.objectType)) reject();
      checkSchema(stmt.newschema, false);
      return;
    case "CommentStmt":
      if (!relations.has(stmt.objtype) && !relationParts.has(stmt.objtype))
        reject();
      return;
    default:
      reject();
  }
}

// Roles enforce function EXECUTE privileges and trusted name resolution. Reject
// explicit configuration, file and notification operations even in nested SQL.
const restrictedCalls = new Set([
  "set_config",
  "pg_notify",
  "lo_import",
  "lo_export",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_stat_file",
  "pg_ls_dir",
]);

function checkTree(root: AstNode) {
  if (!record(root)) reject();
  const keys = Object.keys(root);
  if (keys.length !== 1 || !keys[0]?.endsWith("Stmt")) reject();
  let writes = false;
  const pending: unknown[] = [root];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
    } else if (record(value)) {
      for (const [key, child] of Object.entries(value)) {
        // Protobuf node tags are PascalCase. Fields such as InsertStmt.selectStmt
        // contain another tagged node and are visited on the next iteration.
        if (/^[A-Z].*Stmt$/.test(key)) {
          if (!record(child)) reject();
          if (key !== "SelectStmt" || child.intoClause || child.lockingClause)
            writes = true;
          checkStatement(key, child);
        }
        if (key === "FuncCall") {
          if (!record(child) || !Array.isArray(child.funcname)) reject();
          const parts = child.funcname.map(identifier);
          if (
            (parts.length !== 1 &&
              !(parts.length === 2 && parts[0] === "pg_catalog")) ||
            restrictedCalls.has(parts.at(-1) ?? "")
          )
            reject();
        }
        pending.push(child);
      }
    }
  }
  return writes;
}

export interface SqlStatement {
  readonly writes: boolean;
  readonly sql: string;
  readonly ast: AstNode;
  readonly statement_index: number;
  readonly line: number;
}

/** Check the statically accepted prefix, up to the first static rejection.
 * Resolve actual objects/overloads (including implicit calls) using the execution
 * connection's catalog and search path. Approve only supported relations and safe
 * built-ins. Return one decision per statement, in order, before executing any. */
export type CheckSqlObjects = (
  batch: readonly SqlStatement[],
) => Promise<readonly boolean[]>;

async function syntaxError(sql: string, message: string, cursor: number) {
  // libpg-query reports a zero-based character position, not a UTF-8 byte offset.
  const prefix = Array.from(sql).slice(0, cursor).join("");
  const { tokens } = await scan(prefix);
  let index = 1;
  let started = false;
  for (const token of tokens) {
    if (token.tokenName === "C_COMMENT" || token.tokenName === "SQL_COMMENT")
      continue;
    if (token.text === ";") {
      if (started) index++;
      started = false;
    } else started = true;
  }
  return new SqlPolicyError(
    message,
    "sql_error",
    index,
    prefix.split("\n").length,
    cursor + 1,
    "42601",
  );
}

export async function parseSqlStatements(sql: string) {
  if (sql.includes("\0")) reject();
  const parsed = await parse(sql).catch(async (error: unknown) => {
    if (hasSqlDetails(error))
      throw await syntaxError(
        sql,
        error.message,
        error.sqlDetails?.cursorPosition ?? 0,
      );
    throw error;
  });
  if (!parsed.stmts?.length) throw new SqlPolicyError("SQL query is empty.");
  return parsed.stmts;
}

/** Validate every statement and its resolved objects before returning executable
 * SQL. Execute the result in order on the caller's transaction (DQ-04, DV-08). */
export async function prepareStructuredSql(
  sql: string,
  access: "read" | "write",
  checkObjects: CheckSqlObjects,
): Promise<readonly string[]> {
  if (access !== "read" && access !== "write") reject();
  const statements = await parseSqlStatements(sql);
  const bytes = Buffer.from(sql);
  let line = 1;
  let offset = 0;
  const batch: SqlStatement[] = [];
  let staticError: SqlPolicyError | undefined;
  for (const [
    i,
    { stmt, stmt_location = 0, stmt_len },
  ] of statements.entries()) {
    for (; offset < stmt_location; offset++) if (bytes[offset] === 10) line++;
    const statement_index = i + 1;
    try {
      if (!stmt) reject();
      const writes = checkTree(stmt);
      batch.push({
        ast: stmt,
        statement_index,
        line,
        writes,
        sql: bytes
          .subarray(
            stmt_location,
            stmt_len ? stmt_location + stmt_len : bytes.length,
          )
          .toString(),
      });
    } catch (error) {
      if (!(error instanceof SqlPolicyError)) throw error;
      staticError = new SqlPolicyError(
        error.message,
        error.code,
        statement_index,
        line,
      );
      break;
    }
  }
  const decisions =
    batch.length && typeof checkObjects === "function"
      ? await checkObjects(batch)
      : [];
  for (const item of batch) {
    if (
      !Array.isArray(decisions) ||
      decisions.length !== batch.length ||
      decisions[item.statement_index - 1] !== true
    )
      throw new SqlPolicyError(
        "This statement isn't allowed in Work System.",
        "invalid_input",
        item.statement_index,
        item.line,
      );
  }
  if (staticError) throw staticError;
  const write = access === "read" && batch.find((item) => item.writes);
  if (write)
    throw new SqlPolicyError(
      "This query is read-only.",
      "read_only",
      write.statement_index,
      write.line,
    );
  return batch.map((item) => item.sql);
}
