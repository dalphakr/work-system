// DQ-04/DV-08. SQL executes only on the private, rollback-only writer. The
// signed source lease supplies the table snapshot and verifies its definition.
import { randomUUID } from "node:crypto";
import { type Node, parse } from "libpg-query";
import { consumeStatements } from "./consume-statements.ts";
import { ReadCatalog, UnprovedRead, unproved } from "./read-catalog.ts";
import {
  quote,
  type ReplaySnapshot,
  relation,
  UnsupportedRowPreview,
} from "./row-preview.ts";
import { prepareStructuredSql } from "./sql-policy.ts";
import { ReadProof } from "./structured-read.ts";

type Target = { schema: string; table: string };
type RangeVar = { catalogname?: string; schemaname?: string; relname?: string };

// The text of a constant, null for NULL, or undefined for any expression.
export function literalText(node: Node | undefined): string | null | undefined {
  const unwrapped = node && "TypeCast" in node ? node.TypeCast.arg : node;
  const literal =
    unwrapped && "A_Const" in unwrapped ? unwrapped.A_Const : undefined;
  if (literal?.isnull) return null;
  if (literal?.sval) return literal.sval.sval ?? "";
  if (literal?.ival) return String(literal.ival.ival ?? 0);
  if (literal?.fval) return literal.fval.fval ?? "";
  if (literal?.boolval) return String(literal.boolval.boolval ?? false);
  return undefined;
}

/** 08 DE-09. The table an UPDATE, INSERT, DELETE or TRUNCATE batch writes and
 * the constant values it assigns to each column. Only constants can satisfy
 * the reader's foreign key check on the private copy. wholeTable names the
 * kinds of change a statement without WHERE (or TRUNCATE) makes to every row. */
export async function writeTarget(sql: string): Promise<
  | {
      target: Target;
      literals: Map<string, Set<string>>;
      wholeTable: Set<"update" | "delete">;
    }
  | undefined
> {
  // Discovery does not authorize execution. Resolve all statements again on
  // the populated scratch connection, with its actual role and search path.
  const parsed = await parse(sql).catch(async (cause) => {
    await prepareStructuredSql(sql, "write", async () => []);
    throw cause;
  });
  let target: Target | undefined;
  const literals = new Map<string, Set<string>>();
  const expressions = new Set<string>();
  const wholeTable = new Set<"update" | "delete">();
  const assign = (name: string, value: Node | undefined) => {
    const text = literalText(value);
    if (text === undefined) {
      expressions.add(name);
      return;
    }
    const ids = literals.get(name) ?? new Set<string>();
    if (text !== null) ids.add(text);
    literals.set(name, ids);
  };
  const write = (r: RangeVar | undefined) => {
    if (r?.relname)
      target ??= { schema: r.schemaname ?? "public", table: r.relname };
  };
  for (const { stmt } of parsed.stmts ?? []) {
    if (!stmt) continue;
    if ("UpdateStmt" in stmt) {
      write(stmt.UpdateStmt.relation);
      if (!stmt.UpdateStmt.whereClause) wholeTable.add("update");
      for (const item of stmt.UpdateStmt.targetList ?? []) {
        if (!("ResTarget" in item) || !item.ResTarget.name) continue;
        assign(item.ResTarget.name, item.ResTarget.val);
      }
    } else if ("InsertStmt" in stmt) {
      const insert = stmt.InsertStmt;
      write(insert.relation);
      const source =
        insert.selectStmt && "SelectStmt" in insert.selectStmt
          ? insert.selectStmt.SelectStmt
          : undefined;
      const rows = (source?.valuesLists ?? []).map((row) =>
        "List" in row ? (row.List.items ?? []) : [],
      );
      for (const [i, item] of (insert.cols ?? []).entries()) {
        if (!("ResTarget" in item) || !item.ResTarget.name) continue;
        const name = item.ResTarget.name;
        // INSERT ... SELECT computes its values.
        if (!rows.length) expressions.add(name);
        for (const row of rows) assign(name, row[i]);
      }
    } else if ("DeleteStmt" in stmt) {
      write(stmt.DeleteStmt.relation);
      if (!stmt.DeleteStmt.whereClause) wholeTable.add("delete");
    } else if ("TruncateStmt" in stmt) {
      const [first] = stmt.TruncateStmt.relations ?? [];
      if (first && "RangeVar" in first) write(first.RangeVar);
      wholeTable.add("delete");
    }
  }
  for (const name of expressions) literals.delete(name);
  if (target) return { target, literals, wholeTable };
}
function singleLevel(node: Node) {
  // Other writers in a CTE must not escape row tracking. A batch may read
  // its preceding writes, but only outer statements can change rows.
  const children: unknown[] = Object.values(node);
  while (children.length) {
    const x = children.pop();
    if (!x || typeof x !== "object") continue;
    for (const [k, v] of Object.entries(x)) {
      // Node tags are PascalCase. Fields such as InsertStmt.selectStmt are not.
      if (/^[A-Z]\w*Stmt$/.test(k) && k !== "SelectStmt") return false;
      children.push(v);
    }
  }
  return true;
}
export async function executeWriteSnapshot(
  snapshot: ReplaySnapshot,
  target: Target,
  sql: string,
  signal: AbortSignal,
  limit: number,
  blocked: { update: ReadonlySet<string>; insert: ReadonlySet<string> },
  // P-284. Only a caller that follows the moved keys' foreign keys may let
  // an UPDATE assign the key. Other callers keep refusing it.
  options: { moveKeys?: boolean } = {},
) {
  const { scratch, keys } = snapshot;
  const name = relation(target),
    start = performance.now();
  const [session] =
    await scratch`select session_user as login,current_user as role`.signal(
      signal,
    );
  if (session?.login !== "ws_sql_sandbox" || session.role !== "ws_sql_writer")
    throw new UnsupportedRowPreview();
  const columns = await scratch<
    { name: string; type: string; generated: boolean }[]
  >`select a.attname as name,t.typname as type,a.attgenerated<>'' as generated
    from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid where a.attrelid=pg_catalog.to_regclass(${name}) and a.attnum>0 and not a.attisdropped order by a.attnum`.signal(
    signal,
  );
  const key =
    keys.find((k) => k.primary) ??
    keys.find((k) =>
      k.columns.every((n) =>
        snapshot.columns.some((c) => c.name === n && c.notnull),
      ),
    );
  if (!key) throw new UnsupportedRowPreview();
  const keyColumns = key.columns.map((n) => {
    const col = columns.find((c) => c.name === n);
    if (!col) throw new UnsupportedRowPreview();
    return { name: n, type: col.type };
  });
  const proof = new ReadProof(
    new ReadCatalog(scratch, ["pg_catalog", "public", "work_system"], signal),
    (r) => {
      if (
        r.schema !== target.schema ||
        r.table !== target.table ||
        r.kind !== "r"
      )
        unproved();
    },
  );
  const isTarget = (r: RangeVar | undefined) =>
    r &&
    !r.catalogname &&
    (r.schemaname ?? "public") === target.schema &&
    r.relname === target.table;
  // P-284. An UPDATE that assigns the key moves rows to new keys. The copy
  // records each move so the before and after of a row are paired by the row,
  // not by its key, and the caller can follow its foreign keys.
  let movesKey = false;
  const statements = await prepareStructuredSql(sql, "write", async (batch) => {
    const decisions = batch.map(() => false);
    for (const [i, s] of batch.entries()) {
      const n = s.ast;
      try {
        if (!singleLevel(n)) unproved();
        if ("UpdateStmt" in n) {
          const u = n.UpdateStmt;
          if (!isTarget(u.relation) || u.withClause || u.fromClause) unproved();
          for (const col of u.targetList ?? []) {
            if (
              !("ResTarget" in col) ||
              !col.ResTarget.name ||
              col.ResTarget.indirection
            )
              unproved();
            const field = col.ResTarget.name;
            if (
              blocked.update.has(field) ||
              !columns.some((c) => c.name === field)
            )
              unproved();
            if (key.columns.includes(field)) {
              if (!options.moveKeys) unproved();
              movesKey = true;
            }
          }
        } else if ("InsertStmt" in n) {
          const ins = n.InsertStmt;
          if (!isTarget(ins.relation) || ins.withClause || ins.onConflictClause)
            unproved();
          const named = (ins.cols ?? []).map((c) =>
            "ResTarget" in c ? c.ResTarget.name : undefined,
          );
          // Without a column list the values fill columns by position, so a
          // column that only takes a checked constant can't be told apart.
          if (
            named.length
              ? named.some(
                  (field) =>
                    !field ||
                    blocked.insert.has(field) ||
                    !columns.some((c) => c.name === field),
                )
              : blocked.insert.size
          )
            unproved();
        } else if ("DeleteStmt" in n) {
          const d = n.DeleteStmt;
          if (!isTarget(d.relation) || d.withClause || d.usingClause)
            unproved();
        } else if ("TruncateStmt" in n) {
          const t = n.TruncateStmt;
          const [only, ...rest] = t.relations ?? [];
          // RESTART IDENTITY and CASCADE change rows or sequences the
          // calculation doesn't record.
          if (
            !only ||
            rest.length ||
            !("RangeVar" in only) ||
            !isTarget(only.RangeVar) ||
            t.restart_seqs ||
            t.behavior === "DROP_CASCADE"
          )
            unproved();
        } else if (!("SelectStmt" in n) || s.writes) unproved();
        await proof.statement(n, new Map());
        decisions[i] = true;
      } catch (e) {
        if (!(e instanceof UnprovedRead)) throw e;
        break;
      }
    }
    return decisions;
  });
  const image = quote("ws_before_" + randomUUID().replaceAll("-", ""));
  // This relation is created after the entire batch has been checked.
  await scratch
    .unsafe(
      `create temporary table ${image} on commit drop as select * from ${name}`,
    )
    .signal(signal);
  await scratch`set local search_path=pg_catalog,public,work_system,pg_temp`.signal(
    signal,
  );
  const suffix = randomUUID().replaceAll("-", "");
  const moves = quote("ws_key_moves_" + suffix);
  const keyJson = (alias: string) =>
    `pg_catalog.jsonb_build_array(${key.columns.map((c) => `${alias}.${quote(c)}::pg_catalog.text`).join(",")})`;
  if (movesKey) {
    const statement = "ws_key_statement_" + suffix;
    await scratch
      .unsafe(`create temporary sequence pg_temp.${statement}`)
      .signal(signal);
    await scratch
      .unsafe(
        `create temporary table ${moves} (n bigserial primary key, statement bigint not null,
          old_key jsonb not null, new_key jsonb) on commit drop`,
      )
      .signal(signal);
    await scratch
      .unsafe(
        `create function pg_temp.${statement}() returns trigger language plpgsql as $f$
          begin
            perform pg_catalog.nextval('pg_temp.${statement}');
            if tg_op = 'TRUNCATE' then
              insert into pg_temp.${moves}(statement,old_key,new_key)
                select pg_catalog.currval('pg_temp.${statement}'), ${keyJson("t")}, null from ${name} t;
            end if;
            return null;
          end $f$`,
      )
      .signal(signal);
    // A deleted row keeps no key, so a later row can take the key it had.
    await scratch
      .unsafe(
        `create function pg_temp.ws_key_move_${suffix}() returns trigger language plpgsql as $f$
          begin
            if tg_op = 'DELETE' then
              insert into pg_temp.${moves}(statement, old_key, new_key)
                values (pg_catalog.currval('pg_temp.${statement}'), ${keyJson("old")}, null);
            elsif ${keyJson("old")} is distinct from ${keyJson("new")} then
              insert into pg_temp.${moves}(statement, old_key, new_key)
                values (pg_catalog.currval('pg_temp.${statement}'), ${keyJson("old")}, ${keyJson("new")});
            end if;
            return null;
          end $f$`,
      )
      .signal(signal);
    await scratch
      .unsafe(
        `create trigger ${quote("ws_key_statement_" + suffix)} before update or delete or truncate on ${name}
          for each statement execute function pg_temp.${statement}()`,
      )
      .signal(signal);
    await scratch
      .unsafe(
        `create trigger ${quote("ws_key_move_" + suffix)} after update or delete on ${name}
          for each row execute function pg_temp.ws_key_move_${suffix}()`,
      )
      .signal(signal);
  }
  const result = await consumeStatements(
    scratch,
    sql,
    statements,
    limit,
    signal,
    start,
  );
  const stored = columns.filter((c) => !c.generated);
  const projection = (alias: "a" | "b") =>
    columns
      .map(
        (c) => `${alias}.${quote(c.name)}::pg_catalog.text as ${quote(c.name)}`,
      )
      .join(",");
  const different = stored
    .map(
      (c) =>
        `a.${quote(c.name)}::pg_catalog.text is distinct from b.${quote(c.name)}::pg_catalog.text`,
    )
    .join(" or ");
  type Changed = {
    deleted: boolean;
    inserted: boolean;
    before: Record<string, string | null>;
    after: Record<string, string | null>;
  };
  const rowJson = (alias: "a" | "b") =>
    `(select pg_catalog.row_to_json(x) from (select ${projection(alias)}) x)`;
  // Pairs each row of the copy with the row it was before the batch.
  const pairMovedRows = async () => {
    // Follow each original row through the statements that moved it. Moves
    // of one statement happen at once, so a swap of two keys stays a swap.
    type Move = { statement: string; from: string; to: string | null };
    const recorded = await scratch
      .unsafe<Move[]>(
        `select statement::pg_catalog.text as statement,old_key::pg_catalog.text as "from",
          new_key::pg_catalog.text as "to" from pg_temp.${moves} order by n`,
      )
      .signal(signal);
    const byStatement = new Map<string, Move[]>();
    for (const m of recorded) {
      const group = byStatement.get(m.statement);
      if (group) group.push(m);
      else byStatement.set(m.statement, [m]);
    }
    const at = new Map<string, string | null>();
    for (const group of byStatement.values()) {
      const identityOf = new Map(
        [...at].map(([identity, current]) => [current, identity]),
      );
      const moved = group.flatMap((m) => {
        const original = identityOf.get(m.from);
        // A later INSERT can reuse a key an original row has already left.
        if (original === undefined && at.has(m.from)) return [];
        return [[original ?? m.from, m.to] as const];
      });
      for (const [identity, to] of moved) at.set(identity, to);
    }
    const map = quote("ws_key_map_" + suffix);
    await scratch
      .unsafe(
        `create temporary table ${map} (old_key jsonb primary key, new_key jsonb) on commit drop`,
      )
      .signal(signal);
    await scratch
      .unsafe(
        `insert into pg_temp.${map} select e.key::jsonb,e.value::jsonb
          from pg_catalog.jsonb_each_text($1::pg_catalog.text::jsonb) e`,
        [JSON.stringify(Object.fromEntries(at))],
      )
      .signal(signal);
    return `select a.ws_present is null as deleted,b.ws_present is null as inserted,
           ${rowJson("b")} as before,${rowJson("a")} as after
         from (select x.*,true as ws_present,${keyJson("x")} as ws_identity from ${name} x) a
         full join (select i.*,true as ws_present,
             case when m.old_key is null then ${keyJson("i")} else m.new_key end as ws_identity
           from pg_temp.${image} i left join pg_temp.${map} m on m.old_key=${keyJson("i")}) b
         on a.ws_identity=b.ws_identity
         where a.ws_present is null or b.ws_present is null or ${different || "false"}
         order by coalesce(b.ws_identity,a.ws_identity) limit 10001`;
  };
  // A row missing from the copy was deleted and a row missing from the
  // image was added. Without a key assignment a row keeps its key.
  const changed = await scratch
    .unsafe<Changed[]>(
      movesKey
        ? await pairMovedRows()
        : `select a.ctid is null as deleted,b.ctid is null as inserted,
       ${rowJson("b")} as before,${rowJson("a")} as after
     from ${name} a full join pg_temp.${image} b using(${key.columns.map(quote).join(",")})
     where a.ctid is null or b.ctid is null or ${different || "false"}
     order by ${key.columns.map(quote).join(",")} limit 10001`,
    )
    .signal(signal);
  return {
    result,
    changed,
    columns: stored.map(({ name, type }) => ({ name, type })),
    key: {
      kind: key.primary ? ("primary" as const) : ("unique" as const),
      columns: keyColumns,
    },
    primaryKey: keys.find((k) => k.primary)?.columns ?? [],
  };
}
