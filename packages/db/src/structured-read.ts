import {
  type Node,
  parse,
  type SelectStmt,
  type WithClause,
} from "libpg-query";
import type postgres from "postgres";
import {
  type Field,
  ReadCatalog,
  UnprovedRead,
  unproved,
} from "./read-catalog.ts";
import { readSignals } from "./read-signal.ts";
import { prepareStructuredSql, SqlPolicyError } from "./sql-policy.ts";

type Scope = Map<string, Field[]>;
function names(nodes: Node[] | undefined) {
  if (!nodes?.length) unproved();
  return nodes.map((n) =>
    "String" in n && n.String.sval !== undefined ? n.String.sval : unproved(),
  );
}

export type ReadRelation = {
  schema: string;
  table: string;
  relationOid: number;
  kind: string;
};
export class ReadProof {
  constructor(
    readonly catalog: ReadCatalog,
    readonly onRelation?: (relation: ReadRelation) => void,
  ) {}
  readonly verifiedViews = new Set<number>();
  readonly checkingViews = new Set<number>();
  private readonly readableTables = new WeakMap<Node, number>();

  // Only diagnose a bare projection whose exact FROM node passed the reader's
  // relation checks. Views, incomplete scopes and compound expressions keep
  // their normal policy error.
  async missingProjectedColumn(node: Node) {
    if (!("SelectStmt" in node)) return;
    const stmt = node.SelectStmt;
    if (
      Object.keys(stmt).some(
        (key) =>
          !["targetList", "fromClause", "limitOption", "op"].includes(key),
      ) ||
      stmt.fromClause?.length !== 1 ||
      stmt.targetList?.length !== 1
    )
      return;
    const [source] = stmt.fromClause;
    const [target] = stmt.targetList;
    if (
      !source ||
      !("RangeVar" in source) ||
      !target ||
      !("ResTarget" in target)
    )
      return;
    const oid = this.readableTables.get(source);
    const val = target.ResTarget.val;
    if (!oid || !val || !("ColumnRef" in val)) return;
    const fields = val.ColumnRef.fields;
    if (fields?.length !== 1) return;
    const field = fields[0];
    const name = field && "String" in field ? field.String.sval : undefined;
    if (
      !name ||
      name === (source.RangeVar.alias?.aliasname ?? source.RangeVar.relname) ||
      Buffer.byteLength(name) > 63
    )
      return;
    // System attributes are present but intentionally unsupported.
    const found = await this.catalog.conn`select 1 from pg_catalog.pg_attribute
      where attrelid=${oid}::oid and attname=${name} and not attisdropped`.signal(
      this.catalog.signal,
    );
    if (!found.length) return name;
  }
  async expression(
    node: Node | undefined,
    scope: Scope,
    ctes: Scope,
  ): Promise<number> {
    if (!node) unproved();
    if ("A_Const" in node) {
      const c = node.A_Const;
      if (c.ival) return 23;
      if (c.boolval) return 16;
      if (c.sval || c.isnull) return 705;
      if (c.fval?.fval) {
        const literal = c.fval.fval;
        if (/^-?\d+$/.test(literal)) {
          const n = BigInt(literal);
          if (n >= -(1n << 63n) && n < 1n << 63n) return 20;
        }
        return 1700;
      }
    }
    if ("ColumnRef" in node) {
      const parts = names(node.ColumnRef.fields);
      if (parts.length > 2) unproved();
      const fields =
        parts.length === 1
          ? [...scope.values()].flat()
          : (scope.get(parts[0] ?? "") ?? []);
      const matches = fields.filter((f) => f.name === parts.at(-1));
      return matches.length === 1 && matches[0] ? matches[0].type : unproved();
    }
    if ("TypeCast" in node) {
      const target = node.TypeCast.typeName;
      if (
        !target ||
        target.typmods ||
        target.arrayBounds ||
        target.setof ||
        target.pct_type
      )
        unproved();
      return this.catalog.cast(
        names(target.names),
        await this.expression(node.TypeCast.arg, scope, ctes),
      );
    }
    if ("FuncCall" in node) {
      const call = node.FuncCall;
      if (
        call.over ||
        call.agg_order ||
        call.agg_within_group ||
        call.func_variadic
      )
        unproved();
      if (
        call.agg_filter &&
        (await this.expression(call.agg_filter, scope, ctes)) !== 16
      )
        unproved();
      const args: number[] = [];
      for (const arg of call.args ?? [])
        args.push(await this.expression(arg, scope, ctes));
      return this.catalog.call(names(call.funcname), args);
    }
    if ("A_Expr" in node) {
      const op = node.A_Expr;
      if (
        op.kind !== "AEXPR_OP" &&
        op.kind !== "AEXPR_LIKE" &&
        op.kind !== "AEXPR_ILIKE"
      )
        unproved();
      return this.catalog.operator(
        names(op.name),
        op.lexpr ? await this.expression(op.lexpr, scope, ctes) : 0,
        await this.expression(op.rexpr, scope, ctes),
      );
    }
    if ("SubLink" in node) {
      const link = node.SubLink;
      if (
        !link.subselect ||
        !("SelectStmt" in link.subselect) ||
        link.testexpr ||
        link.operName
      )
        unproved();
      const result = await this.select(link.subselect.SelectStmt, ctes);
      if (link.subLinkType === "EXISTS_SUBLINK") return 16;
      if (
        link.subLinkType === "EXPR_SUBLINK" &&
        result.length === 1 &&
        result[0]
      )
        return result[0].type;
      unproved();
    }
    if ("BoolExpr" in node) {
      for (const arg of node.BoolExpr.args ?? [])
        if ((await this.expression(arg, scope, ctes)) !== 16) unproved();
      return 16;
    }
    if ("NullTest" in node) {
      await this.expression(node.NullTest.arg, scope, ctes);
      return 16;
    }
    unproved();
  }
  async source(node: Node | undefined, scope: Scope, ctes: Scope) {
    if (!node) unproved();
    if ("JoinExpr" in node) {
      const j = node.JoinExpr;
      if (j.alias || j.isNatural || j.usingClause || j.join_using_alias)
        unproved();
      await this.source(j.larg, scope, ctes);
      await this.source(j.rarg, scope, ctes);
      if (j.quals && (await this.expression(j.quals, scope, ctes)) !== 16)
        unproved();
      return;
    }
    let alias: string | undefined;
    let fields: Field[];
    if ("RangeSubselect" in node) {
      const r = node.RangeSubselect;
      if (
        r.lateral ||
        r.alias?.colnames ||
        !r.subquery ||
        !("SelectStmt" in r.subquery)
      )
        unproved();
      alias = r.alias?.aliasname;
      fields = await this.select(r.subquery.SelectStmt, ctes);
    } else if ("RangeVar" in node) {
      const r = node.RangeVar;
      if (!r.relname || r.catalogname || r.alias?.colnames) unproved();
      alias = r.alias?.aliasname ?? r.relname;
      const local = !r.schemaname && ctes.get(r.relname);
      if (local) fields = local;
      else {
        const relation = await this.catalog.relation(
          r.schemaname ? [r.schemaname, r.relname] : [r.relname],
        );
        if (
          relation.view &&
          !relation.directory &&
          !this.verifiedViews.has(relation.id)
        ) {
          if (this.checkingViews.has(relation.id)) unproved();
          this.checkingViews.add(relation.id);
          const definition = (await parse(relation.view)).stmts?.[0]?.stmt;
          if (!definition || !("SelectStmt" in definition)) unproved();
          await this.select(definition.SelectStmt, new Map());
          this.checkingViews.delete(relation.id);
          this.verifiedViews.add(relation.id);
        }
        this.onRelation?.({
          schema: relation.schema,
          table: r.relname,
          relationOid: relation.id,
          kind: relation.kind,
        });
        if (relation.kind === "r") this.readableTables.set(node, relation.id);
        fields = relation.fields;
      }
    } else unproved();
    if (!alias || scope.has(alias)) unproved();
    scope.set(alias, fields);
  }
  private async targets(
    targets: Node[] | undefined,
    scope: Scope,
    ctes: Scope,
  ): Promise<Field[]> {
    const output: Field[] = [];
    for (const n of targets ?? []) {
      if (!("ResTarget" in n) || !n.ResTarget.val) unproved();
      const { val, name } = n.ResTarget;
      const fields = "ColumnRef" in val ? val.ColumnRef.fields : undefined;
      const end = fields?.at(-1);
      if (end && "A_Star" in end && fields) {
        const expanded =
          fields.length === 1
            ? [...scope.values()].flat()
            : fields.length === 2
              ? scope.get(names(fields.slice(0, -1))[0] ?? "")
              : undefined;
        if (!expanded) unproved();
        output.push(...expanded);
      } else {
        const resultName =
          name ??
          (end && "String" in end ? end.String.sval : undefined) ??
          ("FuncCall" in val
            ? names(val.FuncCall.funcname).at(-1)
            : undefined) ??
          "?column?";
        output.push({
          name: resultName,
          type: await this.expression(val, scope, ctes),
        });
      }
    }
    return output;
  }
  private async ctes(
    clause: WithClause | undefined,
    outer: Scope,
  ): Promise<Scope> {
    if (clause?.recursive) unproved();
    const ctes = new Map(outer);
    for (const n of clause?.ctes ?? []) {
      if (!("CommonTableExpr" in n)) unproved();
      const c = n.CommonTableExpr;
      if (
        !c.ctename ||
        c.aliascolnames ||
        c.search_clause ||
        c.cycle_clause ||
        !c.ctequery
      )
        unproved();
      ctes.set(c.ctename, await this.statement(c.ctequery, ctes));
    }
    return ctes;
  }

  private async addedColumns(
    table: string,
    definitions: Node[],
    scope: Scope,
    ctes: Scope,
  ) {
    const fields = scope.get(table) ?? [];
    scope.set(table, fields);
    const constraints: Node[] = [];
    for (const definition of definitions) {
      if ("Constraint" in definition) {
        constraints.push(definition);
        continue;
      }
      if (!("ColumnDef" in definition)) unproved();
      const c = definition.ColumnDef;
      const type = c.typeName;
      if (
        !c.colname ||
        !type ||
        type.typmods ||
        type.arrayBounds ||
        type.setof ||
        type.pct_type ||
        c.raw_default ||
        c.cooked_default ||
        c.identitySequence ||
        c.fdwoptions ||
        c.collClause ||
        c.compression
      )
        unproved();
      fields.push({
        name: c.colname,
        type: await this.catalog.cast(names(type.names), 705),
      });
      constraints.push(...(c.constraints ?? []));
    }
    for (const n of constraints) {
      if (!("Constraint" in n)) unproved();
      const c = n.Constraint;
      if (c.cooked_expr || c.where_clause || c.options || c.exclusions)
        unproved();
      switch (c.contype) {
        case "CONSTR_NOTNULL":
        case "CONSTR_NULL":
          break;
        case "CONSTR_DEFAULT":
          await this.expression(c.raw_expr, new Map(), ctes);
          break;
        case "CONSTR_CHECK":
          if ((await this.expression(c.raw_expr, scope, ctes)) !== 16)
            unproved();
          break;
        default:
          unproved();
      }
    }
  }

  async statement(node: Node, outer: Scope): Promise<Field[]> {
    if ("SelectStmt" in node) return this.select(node.SelectStmt, outer);
    if ("ViewStmt" in node || "CreateTableAsStmt" in node) {
      const stmt = "ViewStmt" in node ? node.ViewStmt : node.CreateTableAsStmt;
      if (
        !stmt.query ||
        !("SelectStmt" in stmt.query) ||
        ("options" in stmt && stmt.options) ||
        ("into" in stmt && (stmt.into?.options || stmt.into?.accessMethod))
      )
        unproved();
      return this.select(stmt.query.SelectStmt, outer);
    }
    if ("InsertStmt" in node || "UpdateStmt" in node || "DeleteStmt" in node) {
      const stmt =
        "InsertStmt" in node
          ? node.InsertStmt
          : "UpdateStmt" in node
            ? node.UpdateStmt
            : node.DeleteStmt;
      if (!stmt.relation || stmt.returningClause?.options) unproved();
      const ctes = await this.ctes(stmt.withClause, outer);
      const scope: Scope = new Map();
      await this.source({ RangeVar: stmt.relation }, scope, new Map());
      if ("InsertStmt" in node) {
        const ins = node.InsertStmt;
        if (
          ins.onConflictClause ||
          ins.cols?.some(
            (col) => !("ResTarget" in col) || col.ResTarget.indirection,
          )
        )
          unproved();
        if (ins.selectStmt) {
          if (!("SelectStmt" in ins.selectStmt)) unproved();
          await this.select(ins.selectStmt.SelectStmt, ctes);
        }
      } else {
        const sources =
          "UpdateStmt" in node
            ? node.UpdateStmt.fromClause
            : node.DeleteStmt.usingClause;
        for (const item of sources ?? []) await this.source(item, scope, ctes);
        if (
          "whereClause" in stmt &&
          stmt.whereClause &&
          (await this.expression(stmt.whereClause, scope, ctes)) !== 16
        )
          unproved();
        if ("UpdateStmt" in node) {
          for (const target of node.UpdateStmt.targetList ?? []) {
            if (!("ResTarget" in target) || target.ResTarget.indirection)
              unproved();
            await this.expression(target.ResTarget.val, scope, ctes);
          }
        }
      }
      return this.targets(stmt.returningClause?.exprs, scope, ctes);
    }
    if ("CreateStmt" in node) {
      const s = node.CreateStmt;
      if (
        !s.relation?.relname ||
        s.inhRelations ||
        s.partbound ||
        s.partspec ||
        s.ofTypename ||
        s.options ||
        (s.accessMethod && s.accessMethod !== "heap")
      )
        unproved();
      await this.addedColumns(
        s.relation.relname,
        [
          ...(s.tableElts ?? []),
          ...(s.constraints ?? []),
          ...(s.nnconstraints ?? []),
        ],
        new Map(),
        outer,
      );
      return [];
    }
    if ("AlterTableStmt" in node) {
      const s = node.AlterTableStmt;
      if (!s.relation?.relname || s.objtype !== "OBJECT_TABLE") unproved();
      const scope: Scope = new Map();
      await this.source({ RangeVar: s.relation }, scope, new Map());
      for (const n of s.cmds ?? []) {
        if (!("AlterTableCmd" in n)) unproved();
        const cmd = n.AlterTableCmd;
        if (
          (cmd.subtype === "AT_AddColumn" ||
            cmd.subtype === "AT_AddConstraint") &&
          cmd.def
        )
          await this.addedColumns(s.relation.relname, [cmd.def], scope, outer);
        else if (cmd.subtype === "AT_ColumnDefault") {
          if (cmd.def) await this.expression(cmd.def, new Map(), outer);
        } else if (
          cmd.def ||
          ![
            "AT_DropColumn",
            "AT_DropConstraint",
            "AT_DropNotNull",
            "AT_SetNotNull",
          ].includes(cmd.subtype ?? "")
        )
          unproved();
      }
      return [];
    }
    if ("IndexStmt" in node) {
      const s = node.IndexStmt;
      if (
        !s.relation ||
        s.accessMethod !== "btree" ||
        s.options ||
        s.excludeOpNames
      )
        unproved();
      const scope: Scope = new Map();
      await this.source({ RangeVar: s.relation }, scope, new Map());
      for (const n of [
        ...(s.indexParams ?? []),
        ...(s.indexIncludingParams ?? []),
      ]) {
        if (!("IndexElem" in n)) unproved();
        const e = n.IndexElem;
        if (e.opclass || e.opclassopts || e.collation) unproved();
        if (e.expr) await this.expression(e.expr, scope, outer);
        else if (
          !e.name ||
          ![...scope.values()].flat().some((f) => f.name === e.name)
        )
          unproved();
      }
      if (
        s.whereClause &&
        (await this.expression(s.whereClause, scope, outer)) !== 16
      )
        unproved();
      return [];
    }
    // Name-only DDL has no expression whose binding needs catalog proof.
    if (
      "DropStmt" in node ||
      "TruncateStmt" in node ||
      "RenameStmt" in node ||
      "AlterObjectSchemaStmt" in node ||
      "CommentStmt" in node ||
      ("CreateSchemaStmt" in node && !node.CreateSchemaStmt.schemaElts)
    )
      return [];
    // Other DDL and MERGE require write-specific expression scopes. Never
    // classify those as permitted writes on the strength of their root tag.
    unproved();
  }
  async select(stmt: SelectStmt, outer: Scope): Promise<Field[]> {
    if (
      stmt.op !== "SETOP_NONE" ||
      stmt.intoClause?.options ||
      stmt.intoClause?.accessMethod ||
      stmt.windowClause ||
      stmt.withClause?.recursive
    )
      unproved();
    const ctes = await this.ctes(stmt.withClause, outer);
    if (stmt.valuesLists) {
      if (stmt.sortClause || stmt.limitCount || stmt.limitOffset) unproved();
      let fields: Field[] | undefined;
      for (const row of stmt.valuesLists) {
        if (!("List" in row)) unproved();
        const current: Field[] = [];
        for (const item of row.List.items ?? [])
          current.push({
            name: `column${current.length + 1}`,
            type: await this.expression(item, new Map(), ctes),
          });
        if (
          fields &&
          (fields.length !== current.length ||
            fields.some((f, i) => f.type !== current[i]?.type))
        )
          unproved();
        fields = current;
      }
      return (fields ?? []).map((f) =>
        f.type === 705 ? { ...f, type: 25 } : f,
      );
    }
    const scope: Scope = new Map();
    for (const n of stmt.fromClause ?? []) await this.source(n, scope, ctes);
    for (const n of [stmt.whereClause, stmt.havingClause])
      if (n && (await this.expression(n, scope, ctes)) !== 16) unproved();
    const output = await this.targets(stmt.targetList, scope, ctes);
    for (const n of [
      ...(stmt.groupClause ?? []),
      ...(stmt.distinctClause ?? []),
    ]) {
      if (Object.keys(n).length) await this.expression(n, scope, ctes);
    }
    for (const n of stmt.sortClause ?? []) {
      if (!("SortBy" in n) || n.SortBy.useOp || !n.SortBy.node) unproved();
      const key = n.SortBy.node;
      if ("ColumnRef" in key) {
        const parts = names(key.ColumnRef.fields);
        if (
          parts.length === 1 &&
          output.filter((f) => f.name === parts[0]).length === 1
        )
          continue;
      }
      await this.expression(key, scope, ctes);
    }
    for (const n of [stmt.limitOffset, stmt.limitCount])
      if (
        n &&
        ![20, 21, 23, 705].includes(await this.expression(n, scope, ctes))
      )
        unproved();
    // PostgreSQL resolves untyped string/NULL output columns of a SELECT to text.
    return output.map((field) =>
      field.type === 705 ? { ...field, type: 25 } : field,
    );
  }
}

/** Preflight only. A success describes the objects visible during this check.
 * Execution needs a separate contract which also fences independent DDL. */
export async function checkStructuredRead(
  conn: postgres.ISql,
  input: string,
): Promise<void> {
  await checkedReadStatements(conn, input);
}

/** Internal to the fenced execution path. */
export async function checkedReadStatements(
  conn: postgres.ISql,
  input: string,
  onRelation?: (relation: ReadRelation) => void,
) {
  const signal = readSignals.get(conn);
  signal?.throwIfAborted();
  const [context] = await conn<
    {
      role: string;
      login: string;
      ro: string;
      path: string;
      schemas: string[];
    }[]
  >`select current_user as role,session_user as login,
    pg_catalog.current_setting('transaction_read_only') as ro,pg_catalog.current_setting('search_path') as path,pg_catalog.current_schemas(true)::pg_catalog.text[] as schemas`.signal(
    signal,
  );
  if (
    context?.role !== "ws_sql_reader" ||
    context.login !== "ws_sql_sandbox" ||
    context.ro !== "on" ||
    context.path !== "public, work_system"
  )
    throw new Error("A default RDB reader transaction is required.");
  // Resolve client names with the captured path. The checker's own catalog
  // statements must never resolve their helper functions in user schemas.
  const proof = new ReadProof(
    new ReadCatalog(conn, context.schemas, signal),
    onRelation,
  );
  // Listing pg_temp last also keeps temporary relations behind the real catalogs.
  await conn`set local search_path = pg_catalog, pg_temp`.signal(signal);
  try {
    return await prepareStructuredSql(input, "read", async (batch) => {
      const decisions = batch.map(() => false);
      for (const [i, s] of batch.entries()) {
        try {
          await proof.statement(s.ast, new Map());
          decisions[i] = true;
        } catch (e) {
          if (!(e instanceof UnprovedRead)) throw e;
          const missing = await proof.missingProjectedColumn(s.ast);
          if (missing)
            throw new SqlPolicyError(
              `column "${missing}" does not exist`,
              "sql_error",
              s.statement_index,
              s.line,
              undefined,
              "42703",
            );
          break;
        }
      }
      return decisions;
    });
  } finally {
    if (!signal?.aborted)
      await conn`set local search_path = public, work_system`.signal(signal);
  }
}
