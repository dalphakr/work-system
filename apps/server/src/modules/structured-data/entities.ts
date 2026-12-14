import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Transaction } from "@work-system/db";
import type { ExternalSession } from "@work-system/db/external-rdb";
import { fixedQuery } from "@work-system/db/fixed-row-source";
import { entities } from "@work-system/db/schema/entities";
import type { dataChange } from "@work-system/protocol/data-pulls";
import {
  deleteEntity,
  type entityDefinition,
  entityName,
  entitySnapshot,
  entityYamlDefinition,
  linkEntity,
  listEntities,
  saveEntity,
  unlinkEntity,
} from "@work-system/protocol/entities";
import {
  parsedSchemaDrop,
  parsedSchemaRename,
} from "@work-system/protocol/schema-edit";
import { recordedColumnDrop } from "@work-system/protocol/table-column-drop";
import { recordedTableDrop } from "@work-system/protocol/table-drop";
import { parsedRename } from "@work-system/protocol/table-rename";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import { parse, stringify } from "yaml";
import type { z } from "zod";
import {
  type Actor,
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  isColumnAdd,
  isNewTable,
  parseNewTable,
} from "../projects/data-pull-table-create.ts";
import { branchChanges, collectBranchChanges } from "./branch-changes.ts";
import { builtinReader, readableBuiltin } from "./builtin-access.ts";
import { listedSchema } from "./catalog-cache.ts";
import {
  externalDetail,
  externalMembershipTarget,
  externalVisible,
  withExternalCatalogRead,
} from "./external-rdb.ts";
import type { QueryRuntime } from "./query.ts";
import { tablePreviewProof } from "./recording-moves.ts";

type Definition = z.output<typeof entityDefinition>;
type Snapshot = z.output<typeof entitySnapshot>;
type Change = Extract<z.output<typeof dataChange>, { op: "entity" }>;
type EntityEdit = Change & { before: Snapshot | null; after: Snapshot };
// EN-10: a removal keeps the whole removed definition as before.
type EntityRemoval = Change & { before: Snapshot; after: null };
export type EntityChange = EntityEdit | EntityRemoval;
const invalid = (message: string) => new CommandError("invalid_input", message);
const missing = () => new CommandError("not_found", "Database not found.", 404);
type StoredLink = NonNullable<Snapshot["manualLinks"]>[number];
type BoundLink = Exclude<StoredLink, { pending: true }>;
type LinkAddress = Pick<StoredLink, "schema_name" | "table_name" | "columns">;
const addressOf = ({ schema_name, table_name, columns }: LinkAddress) => ({
  schema_name,
  table_name,
  columns,
});
const linkId = (link: LinkAddress) => JSON.stringify(addressOf(link));
function definitionYaml(
  name: string,
  def: Definition,
  links: readonly LinkAddress[] = [],
) {
  return stringify({
    name,
    ...def,
    ...(links.length && { manual_links: links.map(addressOf) }),
  });
}
export function decodeEntity(name: string, snapshot: Snapshot): Definition {
  try {
    const {
      name: stored,
      manual_links,
      ...def
    } = entityYamlDefinition.parse(parse(snapshot.yaml, { maxAliasCount: 0 }));
    const ids = (snapshot.manualLinks ?? []).map(linkId);
    if (
      stored === name &&
      new Set(ids).size === ids.length &&
      snapshot.yaml === definitionYaml(name, def, snapshot.manualLinks)
    )
      return def;
  } catch {}
  throw invalid("Choose a valid Entity definition.");
}
/** The key schema an Entity change reads, from the removed definition for a removal. */
export function entitySchema(c: EntityChange) {
  const snapshot = c.after === null ? c.before : c.after;
  return decodeEntity(c.name, snapshot).key_schema;
}
export function isEntityChange(
  c: z.output<typeof dataChange>,
): c is EntityChange {
  if (c.op !== "entity" || !entityName.safeParse(c.name).success) return false;
  if (c.after === null) {
    const removed = entitySnapshot.safeParse(c.before);
    if (!removed.success) return false;
    decodeEntity(c.name, removed.data);
    return true;
  }
  const next = entitySnapshot.safeParse(c.after);
  if (!next.success) return false;
  decodeEntity(c.name, next.data);
  if (c.before === null) return true;
  const old = entitySnapshot.safeParse(c.before);
  if (!old.success || old.data.id !== next.data.id) return false;
  decodeEntity(c.name, old.data);
  return !isDeepStrictEqual(old.data, next.data);
}

type Link = z.output<
  typeof listEntities.output
>["entities"][number]["links"][number];
type Observed = {
  schema: string;
  table: string;
  /** 0 for a table the branch creates; the merge binds the created relation. */
  oid: number;
  attrs: { name: string; num: number; type: number; mod: number }[];
  keys: number[][];
  fks: { schema: string; table: string; columns: string[]; points: number[] }[];
};
const addr = (d: Definition) => JSON.stringify([d.key_schema, d.key_table]);

type StagedForeignKey = {
  schema: string;
  table: string;
  column: string;
  references: { schema: string; table: string; column: string };
};
function projectForeignKeyForBranch(
  fk: Observed["fks"][number],
  changes: readonly z.output<typeof dataChange>[],
  rdb: string,
): Observed["fks"][number] | undefined {
  let schema = fk.schema;
  let table = fk.table;
  let columns = [...fk.columns];
  for (const c of changes) {
    if (c.rdbId !== rdb || c.op !== "structure") continue;
    if (c.targetKind === "schema") {
      if (c.schemaName !== schema) continue;
      const renamed = parsedSchemaRename(c);
      if (renamed) {
        schema = renamed.after.name;
        continue;
      }
      if (parsedSchemaDrop(c)) return undefined;
      continue;
    }
    if (c.schemaName !== schema || c.tableName !== table) continue;
    if (recordedTableDrop.safeParse(c).success) return undefined;
    const rename = parsedRename(c);
    if (rename) {
      if (rename.before.columnNumber === undefined) {
        table = rename.after.name;
      } else {
        columns = columns.map((name) =>
          name === rename.before.name ? rename.after.name : name,
        );
      }
      continue;
    }
    const drop = recordedColumnDrop.safeParse(c);
    if (drop.success && columns.includes(drop.data.before.column.name))
      return undefined;
  }
  return { ...fk, schema, table, columns };
}

// DV-01, DV-05: a foreign key that the branch proposes with a new table or an
// added column links its Entity on that branch before the PR is merged.
function stagedForeignKeys(
  changes: readonly z.output<typeof dataChange>[],
  rdb: string,
) {
  const keys: StagedForeignKey[] = [];
  for (const [index, c] of changes.entries()) {
    if (c.rdbId !== rdb || c.op !== "structure") continue;
    const later = changes.slice(index + 1);
    const addKey = (fk: StagedForeignKey) => {
      const projected = projectForeignKeyForBranch(
        {
          schema: fk.schema,
          table: fk.table,
          columns: [fk.column],
          points: [],
        },
        later,
        rdb,
      );
      const column = projected?.columns[0];
      if (projected && column)
        keys.push({
          schema: projected.schema,
          table: projected.table,
          column,
          references: fk.references,
        });
    };
    if (isNewTable(c)) {
      const { schema, definition } = parseNewTable(c);
      for (const column of definition.columns)
        if (column.references)
          addKey({
            schema,
            table: definition.name,
            column: column.name,
            references: column.references,
          });
    } else if (isColumnAdd(c) && c.after.column.references)
      addKey({
        schema: c.schemaName,
        table: c.tableName,
        column: c.after.column.name,
        references: c.after.column.references,
      });
  }
  return keys;
}

type CatalogQuery = (statement: SQL) => Promise<Observed[]>;
// The built-in RDB exposes what the SQL reader role can read. An external RDB
// exposes what its stored credential can read inside the selected schemas.
const builtinScope = sql`exists(select from pg_catalog.pg_roles reader where reader.rolname='ws_sql_reader'
    and pg_catalog.has_schema_privilege(reader.oid,n.oid,'USAGE') and pg_catalog.has_table_privilege(reader.oid,c.oid,'SELECT'))
  and ${listedSchema}`;
function externalScope(schemas: string[]) {
  return sql`pg_catalog.has_schema_privilege(n.oid,'USAGE') and pg_catalog.has_table_privilege(c.oid,'SELECT')
    and n.nspname::text in (select pg_catalog.jsonb_array_elements_text(${JSON.stringify(schemas)}::text::jsonb))`;
}

async function inspect(
  query: CatalogQuery,
  scope: SQL,
  definitions: Definition[],
  links: LinkAddress[] = [],
) {
  const wanted = [
    ...definitions.map((d) => ({ s: d.key_schema, t: d.key_table })),
    ...links.map((l) => ({ s: l.schema_name, t: l.table_name })),
  ];
  const rows = await query(sql`
    with visible as (select c.oid,n.nspname::text as schema,c.relname::text as tbl
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where ${scope} and n.nspname<>'work_system' and c.relkind in ('r','p'))
    select v.schema,v.tbl as "table",v.oid::int8::float8 as oid,
      (select coalesce(jsonb_agg(jsonb_build_object('name',a.attname,'num',a.attnum,'type',a.atttypid::int8,'mod',a.atttypmod)),'[]') from pg_catalog.pg_attribute a
        where a.attrelid=v.oid and a.attnum>0 and not a.attisdropped) attrs,
      (select coalesce(jsonb_agg(to_jsonb(k.conkey[1:i.indnkeyatts])),'[]') from pg_catalog.pg_constraint k
        join pg_catalog.pg_index i on k.conindid=i.indexrelid where k.conrelid=v.oid and k.contype in ('p','u') and i.indisvalid) keys,
      (select coalesce(jsonb_agg(jsonb_build_object('schema',src.schema,'table',src.tbl,
         'columns',array(select a.attname::text from unnest(k.conkey) with ordinality x(n,pos)
           join pg_catalog.pg_attribute a on a.attrelid=k.conrelid and a.attnum=x.n order by x.pos),
         'points',k.confkey) order by src.schema,src.tbl,k.conname),'[]')
       from pg_catalog.pg_constraint k join visible src on src.oid=k.conrelid
       where k.contype='f' and k.confrelid=v.oid and k.conparentid=0) fks
      from visible v where exists(select from pg_catalog.jsonb_to_recordset(${JSON.stringify(wanted)}::text::jsonb) as wanted(s text,t text)
        where wanted.s=v.schema and wanted.t=v.tbl)`);
  return new Map(rows.map((r) => [JSON.stringify([r.schema, r.table]), r]));
}
function builtinInspect(db: Transaction) {
  return (definitions: Definition[], links?: LinkAddress[]) =>
    inspect(
      (statement) => db.execute<Observed>(statement),
      builtinScope,
      definitions,
      links,
    );
}
function externalInspect({ tx }: ExternalSession, schemas: string[]) {
  const query = fixedQuery(tx);
  return (definitions: Definition[], links?: LinkAddress[]) =>
    inspect(
      (statement) => query<Observed>(statement),
      externalScope(schemas),
      definitions,
      links,
    );
}
async function inspectAt(
  ctx: CommandContext,
  rdb: string,
  definitions: Definition[],
  links: LinkAddress[] = [],
  changes: readonly z.output<typeof dataChange>[] = [],
) {
  if (!definitions.length) return new Map<string, Observed>();
  if (rdb === ctx.actor.workspaceId) {
    const catalog = await builtinInspect(ctx.db)(definitions, links);
    for (const table of await stagedTables(ctx.db, rdb, changes)) {
      const key = JSON.stringify([table.schema, table.table]);
      if (!catalog.has(key)) catalog.set(key, table);
    }
    return catalog;
  }
  return withExternalCatalogRead(ctx, rdb, (session, schemas) =>
    externalInspect(session, schemas)(definitions, links),
  );
}
// DV-01, DV-05: a table the Issue branch creates can be an Entity key or a
// manual link source before the PR is merged. Its columns get the attribute
// numbers PostgreSQL assigns to a new table and the types the merge resolves.
async function stagedTables(
  db: Transaction,
  rdb: string,
  changes: readonly z.output<typeof dataChange>[],
) {
  const tables: Observed[] = [];
  for (const c of changes) {
    if (c.rdbId !== rdb || c.op !== "structure" || !isNewTable(c)) continue;
    const { schema, definition } = parseNewTable(c);
    const types = await db.execute<{ n: number; type: number; mod: number }>(
      sql`select x.n::int as n,
        coalesce(pg_catalog.to_regtype(lower(btrim(x.t))),pg_catalog.to_regtype(format('%I.%I',${schema}::text,x.t)),
          pg_catalog.to_regtype(format('public.%I',x.t)))::oid::int8::float8 as type,
        coalesce(pg_catalog.to_regtypemod(lower(btrim(x.t))),-1) as mod
        from pg_catalog.jsonb_array_elements_text(${JSON.stringify(definition.columns.map((col) => col.type))}::text::jsonb)
          with ordinality as x(t,n)`,
    );
    const attrs = definition.columns.flatMap((column, index) => {
      const resolved = types.find((t) => t.n === index + 1);
      return resolved?.type
        ? [{ name: column.name, num: index + 1, ...resolved }]
        : [];
    });
    const primary = definition.columns.flatMap((column, index) =>
      column.primaryKey ? [index + 1] : [],
    );
    const unique = definition.columns.flatMap((column, index) =>
      column.unique ? [[index + 1]] : [],
    );
    tables.push({
      schema,
      table: definition.name,
      oid: 0,
      attrs: attrs.map(({ name, num, type, mod }) => ({
        name,
        num,
        type,
        mod,
      })),
      keys: primary.length ? [primary, ...unique] : unique,
      fks: [],
    });
  }
  return tables;
}

type EntityBranchInput = {
  rdb: string;
  branch: string;
  local_changes: unknown[];
};
// Resolves the RDB an Entity command names and checks the caller's access to it.
async function entityRdb(
  ctx: CommandContext,
  key: string,
  intent: "read" | "write",
  localChanges: boolean,
) {
  if (key === "workspace" || key === ctx.actor.workspaceId) {
    const access = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
    if (!access) throw missing();
    return ctx.actor.workspaceId;
  }
  if (ctx.pluginSqlView) throw missing();
  const target = await externalMembershipTarget(ctx, key, false);
  if (!target.role && (intent === "write" || localChanges))
    throw new CommandError("forbidden", "Join the database to edit it.", 403);
  return target.id;
}
export async function entityChanges(
  input: EntityBranchInput,
  ctx: CommandContext,
  runtime: QueryRuntime | undefined,
  intent: "read" | "write",
) {
  const rdb = await entityRdb(
    ctx,
    input.rdb,
    intent,
    input.local_changes.length > 0,
  );
  if (rdb === ctx.actor.workspaceId)
    return { rdb, changes: await branchChanges(input, ctx, runtime, intent) };
  if (
    intent === "write" &&
    input.branch === "original" &&
    (await externalDetail(ctx, rdb)).require_review
  )
    throw new CommandError(
      "review_required",
      "Use an Issue branch to make this change.",
      409,
    );
  return {
    rdb,
    changes: await collectBranchChanges(input, ctx, intent, rdb),
  };
}

function binding(def: Definition, row: Observed | undefined) {
  if (!row) return;
  const attrs = new Map(row.attrs.map((a) => [a.name, a.num]));
  const keyAttnums = def.key_columns.map((k) => attrs.get(k) ?? 0);
  if (
    !row.keys.some(
      (k) =>
        k.length === keyAttnums.length &&
        keyAttnums.every((n) => k.includes(n)),
    )
  )
    return;
  const labelAttnum =
    def.label_column === null ? null : attrs.get(def.label_column);
  if (labelAttnum === undefined) return;
  return { relationOid: row.oid, keyAttnums, labelAttnum };
}
function matches(s: Snapshot, def: Definition, row: Observed | undefined) {
  const observed = binding(def, row);
  if ("pending" in s) return !!observed;
  return (
    !!observed &&
    observed.relationOid === s.relationOid &&
    observed.labelAttnum === s.labelAttnum &&
    isDeepStrictEqual(observed.keyAttnums, s.keyAttnums)
  );
}
function bindLink(
  def: Definition,
  key: Observed | undefined,
  catalog: Map<string, Observed>,
  link: LinkAddress,
): BoundLink | undefined {
  const source = catalog.get(
    JSON.stringify([link.schema_name, link.table_name]),
  );
  if (!key || !source || link.columns.length !== def.key_columns.length) return;
  const attnums: number[] = [];
  const types: [number, number][] = [];
  for (const [index, name] of link.columns.entries()) {
    const column = source.attrs.find((a) => a.name === name);
    const keyColumn = key.attrs.find((a) => a.name === def.key_columns[index]);
    if (
      !column ||
      !keyColumn ||
      column.type !== keyColumn.type ||
      column.mod !== keyColumn.mod
    )
      return;
    attnums.push(column.num);
    types.push([column.type, column.mod]);
  }
  return { ...addressOf(link), relationOid: source.oid, attnums, types };
}
// A link whose source table the branch creates stays an address until the merge.
function storedLink(link: BoundLink): StoredLink {
  return link.relationOid ? link : { ...addressOf(link), pending: true };
}
function sameLink(link: StoredLink, bound: BoundLink | undefined) {
  if (!bound) return false;
  return "pending" in link
    ? linkId(link) === linkId(bound)
    : isDeepStrictEqual(link, bound);
}
function linksMatch(
  snap: Snapshot,
  def: Definition,
  catalog: Map<string, Observed>,
) {
  return (snap.manualLinks ?? []).every((link) =>
    sameLink(link, bindLink(def, catalog.get(addr(def)), catalog, link)),
  );
}
// Removing an exact subset never binds a replacement relation. A reviewer can
// remove a stale link even if another recorded table or the key has disappeared.
function onlyRemovesLinks(c: EntityEdit, def: Definition) {
  if (!c.before?.manualLinks) return false;
  const { manualLinks: old, yaml: _oldYaml, ...oldKey } = c.before;
  const { manualLinks: next = [], yaml: _nextYaml, ...nextKey } = c.after;
  if (
    next.length >= old.length ||
    !isDeepStrictEqual(oldKey, nextKey) ||
    !isDeepStrictEqual(decodeEntity(c.name, c.before), def)
  )
    return false;
  const retained = new Set(next.map(linkId));
  return isDeepStrictEqual(
    old.filter((link) => retained.has(linkId(link))),
    next,
  );
}
type Writer = Pick<Actor, "workspaceId" | "memberId">;
function savedWhere(
  actor: Pick<Actor, "workspaceId">,
  rdb: string,
  name: string,
) {
  return and(
    eq(entities.workspaceId, actor.workspaceId),
    eq(entities.rdbId, rdb),
    eq(entities.name, name),
  );
}
const entityConflict = () =>
  new CommandError(
    "not_mergeable",
    "The original Entity or its key has changed.",
    409,
  );
// The approved definition must still bind to the same key, label and links.
async function checkEntityCatalog(
  c: EntityChange,
  observe: (
    definitions: Definition[],
    links?: LinkAddress[],
  ) => Promise<Map<string, Observed>>,
) {
  // Removing an Entity binds nothing, so a broken definition can still be removed.
  if (c.after === null) return;
  const def = decodeEntity(c.name, c.after);
  const catalog = await observe([def], c.after.manualLinks);
  const observed = catalog.get(addr(def));
  if (
    !onlyRemovesLinks(c, def) &&
    (!matches(c.after, def, observed) || !linksMatch(c.after, def, catalog))
  )
    throw entityConflict();
}
// `retry` accepts a definition this same change already saved.
async function writeEntity(
  db: Transaction,
  actor: Writer,
  c: EntityChange,
  retry: boolean,
) {
  const where = savedWhere(actor, c.rdbId, c.name);
  const [current] = await db.select().from(entities).where(where).for("update");
  const saved = current?.snapshot ?? null;
  if (retry && isDeepStrictEqual(saved, c.after)) return;
  if (!isDeepStrictEqual(saved, c.before)) throw entityConflict();
  if (c.after === null) {
    await db.delete(entities).where(where);
    return;
  }
  const update = {
    snapshot: c.after,
    updatedBy: actor.memberId,
    updatedAt: sql`statement_timestamp()`,
  };
  if (current) await db.update(entities).set(update).where(where);
  else if (
    !(
      await db
        .insert(entities)
        .values({
          id: c.after.id,
          workspaceId: actor.workspaceId,
          rdbId: c.rdbId,
          name: c.name,
          ...update,
        })
        .onConflictDoNothing()
        .returning({ id: entities.id })
    ).length
  )
    throw entityConflict();
}
const hasPending = (s: Snapshot | null) =>
  !!s && ("pending" in s || !!s.manualLinks?.some((link) => "pending" in link));
// A merge or an Original apply runs changes in seq order in one transaction, so
// tables created earlier in the same changes exist before their Entity binds here.
async function bindPending(
  name: string,
  s: Snapshot,
  observe: ReturnType<typeof builtinInspect>,
): Promise<Snapshot> {
  if (!hasPending(s)) return s;
  const def = decodeEntity(name, s);
  const catalog = await observe([def], s.manualLinks);
  const key = catalog.get(addr(def));
  const observed =
    "pending" in s
      ? binding(def, key)
      : {
          relationOid: s.relationOid,
          keyAttnums: s.keyAttnums,
          labelAttnum: s.labelAttnum,
        };
  if (!observed?.relationOid) throw entityConflict();
  const links = (s.manualLinks ?? []).map((link) => {
    if (!("pending" in link)) return link;
    const bound = bindLink(def, key, catalog, link);
    if (!bound?.relationOid) throw entityConflict();
    return bound;
  });
  return {
    id: s.id,
    yaml: s.yaml,
    ...observed,
    ...(links.length && { manualLinks: links }),
  };
}
export async function applyEntityChange(ctx: CommandContext, c: EntityChange) {
  if (c.rdbId !== ctx.actor.workspaceId || !isEntityChange(c))
    throw invalid("Choose this database's Entity.");
  const [guard] = await ctx.db.execute<{ ok: boolean }>(
    sql`select pg_catalog.pg_try_advisory_xact_lock_shared(128006,12) as ok`,
  );
  if (!guard?.ok) throw new CommandError("busy", "The database is busy.", 409);
  const observe = builtinInspect(ctx.db);
  const bound: EntityChange =
    c.after === null
      ? { ...c, before: await bindPending(c.name, c.before, observe) }
      : {
          ...c,
          before: c.before && (await bindPending(c.name, c.before, observe)),
          after: await bindPending(c.name, c.after, observe),
        };
  await checkEntityCatalog(bound, observe);
  await writeEntity(ctx.db, ctx.actor, bound, false);
}

// External Entity definitions live in Work System. The reviewed apply checks
// them inside the external transaction, then saves them in the same Work
// System commit as its witness, so the two commit or retry together.
export async function checkExternalEntityChanges(
  ctx: CommandContext,
  session: ExternalSession,
  schemas: string[],
  changes: EntityChange[],
) {
  for (const c of changes) {
    if (!isEntityChange(c)) throw invalid("Choose this database's Entity.");
    // External databases have no branch-created tables to bind.
    if (hasPending(c.before) || hasPending(c.after)) throw entityConflict();
    await checkEntityCatalog(c, externalInspect(session, schemas));
    const [current] = await ctx.db
      .select({ snapshot: entities.snapshot })
      .from(entities)
      .where(savedWhere(ctx.actor, c.rdbId, c.name));
    const saved = current?.snapshot ?? null;
    if (
      !isDeepStrictEqual(saved, c.before) &&
      !isDeepStrictEqual(saved, c.after)
    )
      throw entityConflict();
  }
}
export async function saveExternalEntityChanges(
  db: Transaction,
  actor: Writer,
  changes: EntityChange[],
) {
  for (const c of changes) await writeEntity(db, actor, c, true);
}
// Undo only definitions this apply saved, when its external transaction did not commit.
export async function revertExternalEntityChanges(
  db: Transaction,
  actor: Writer,
  changes: EntityChange[],
) {
  for (const c of [...changes].reverse()) {
    const where = savedWhere(actor, c.rdbId, c.name);
    const [current] = await db
      .select()
      .from(entities)
      .where(where)
      .for("update");
    if (c.after === null) {
      if (!current)
        await db.insert(entities).values({
          id: c.before.id,
          workspaceId: actor.workspaceId,
          rdbId: c.rdbId,
          name: c.name,
          snapshot: c.before,
          updatedBy: actor.memberId,
        });
      continue;
    }
    if (!current || !isDeepStrictEqual(current.snapshot, c.after)) continue;
    if (c.before === null) await db.delete(entities).where(where);
    else await db.update(entities).set({ snapshot: c.before }).where(where);
  }
}

const entityIdOf = (c: EntityChange) => {
  const snapshot = c.after ?? c.before;
  if (!snapshot) throw invalid("Choose this database's Entity.");
  return snapshot.id;
};
export function emitEntityChange(ctx: CommandContext, c: EntityChange) {
  return ctx.emit(
    "entity.updated",
    { rdbId: c.rdbId, id: entityIdOf(c), name: c.name },
    { type: "rdb", id: c.rdbId },
  );
}

async function entitySnapshotAt(
  ctx: CommandContext,
  rdb: string,
  name: string,
  changes: z.output<typeof dataChange>[],
) {
  const [row] = await ctx.db
    .select()
    .from(entities)
    .where(savedWhere(ctx.actor, rdb, name));
  let before = row ? entitySnapshot.parse(row.snapshot) : null;
  for (const change of changes) {
    if (change.op !== "entity" || change.name !== name || change.rdbId !== rdb)
      continue;
    if (!isEntityChange(change) || !isDeepStrictEqual(change.before, before))
      throw new CommandError(
        "conflict",
        "The Entity definition has changed.",
        409,
      );
    before = change.after;
  }
  return before;
}

export async function entityViewAt(
  ctx: CommandContext,
  rdb: string,
  name: string,
  changes: z.output<typeof dataChange>[],
  includeManualLinks = false,
) {
  const snap = await entitySnapshotAt(ctx, rdb, name, changes);
  if (!snap) throw new CommandError("not_found", "Entity not found.", 404);
  const def = decodeEntity(name, snap);
  return {
    snapshot: snap,
    entity: entityView(
      rdb,
      name,
      snap,
      def,
      await inspectAt(
        ctx,
        rdb,
        [def],
        includeManualLinks ? snap.manualLinks : [],
        changes,
      ),
      includeManualLinks,
      stagedForeignKeys(changes, rdb),
      changes,
    ),
  };
}

function entityView(
  rdb: string,
  name: string,
  snap: Snapshot,
  def: Definition,
  catalog: Map<string, Observed>,
  includeManualLinks: boolean,
  staged: readonly StagedForeignKey[] = [],
  branchChangesList: readonly z.output<typeof dataChange>[] = [],
) {
  const table = catalog.get(addr(def));
  const broken = !matches(snap, def, table);
  const links: Link[] = [];
  const keyAttnums = binding(def, table)?.keyAttnums ?? [];
  if (table && !broken)
    for (const rawFk of table.fks) {
      const fk = branchChangesList.length
        ? projectForeignKeyForBranch(rawFk, branchChangesList, rdb)
        : rawFk;
      if (!fk || fk.points.length !== keyAttnums.length) continue;
      const columns = keyAttnums.flatMap(
        (n) => fk.columns[fk.points.indexOf(n)] ?? [],
      );
      if (columns.length === keyAttnums.length)
        links.push({
          kind: "foreign_key",
          schema_name: fk.schema,
          table_name: fk.table,
          columns,
        });
    }
  const [keyColumn, ...compound] = def.key_columns;
  if (table && !broken && keyColumn && !compound.length) {
    const known = new Set(links.map(linkId));
    for (const fk of staged) {
      const link = {
        kind: "foreign_key" as const,
        schema_name: fk.schema,
        table_name: fk.table,
        columns: [fk.column],
      };
      if (
        fk.references.schema === def.key_schema &&
        fk.references.table === def.key_table &&
        fk.references.column === keyColumn &&
        !known.has(linkId(link))
      ) {
        known.add(linkId(link));
        links.push(link);
      }
    }
  }
  if (!broken && includeManualLinks) {
    const automatic = new Set(links.map(linkId));
    for (const link of snap.manualLinks ?? []) {
      if (
        !automatic.has(linkId(link)) &&
        sameLink(link, bindLink(def, table, catalog, link))
      )
        links.push({ kind: "manual", ...addressOf(link) });
    }
  }
  return { id: snap.id, rdb_id: rdb, name, ...def, broken, links };
}

function calculated<
  Before extends Snapshot | null,
  After extends Snapshot | null,
>(
  ctx: CommandContext,
  rdb: string,
  input: { name: string; branch: string; recordingRunId?: string },
  before: Before,
  after: After,
) {
  if (isDeepStrictEqual(before, after)) return { changes: [] };
  const change = {
    op: "entity" as const,
    targetKind: "entity" as const,
    name: input.name,
    branch: input.branch,
    rdbId: rdb,
    before,
    after,
  };
  return {
    changes: [change],
    ...(input.recordingRunId && {
      calculationProof: tablePreviewProof(
        ctx,
        input.recordingRunId,
        change,
        "entity",
      ),
    }),
  };
}
export function registerEntities(
  registry: Registry,
  current: () => QueryRuntime | undefined,
) {
  registry.register(saveEntity, async (input, ctx) => {
    const { rdb, changes } = await entityChanges(
      input,
      ctx,
      current(),
      "write",
    );
    const before = await entitySnapshotAt(ctx, rdb, input.name, changes);
    const def = input.definition;
    const catalog = await inspectAt(
      ctx,
      rdb,
      [def],
      before?.manualLinks,
      changes,
    );
    const observed = binding(def, catalog.get(addr(def)));
    if (before && !linksMatch(before, def, catalog))
      throw invalid(
        "Remove incompatible manual links before changing the Entity key.",
      );
    if (!observed)
      throw invalid(
        "Choose an existing primary or unique key and a visible label column.",
      );
    const after = {
      id: before?.id ?? randomUUID(),
      yaml: definitionYaml(input.name, def, before?.manualLinks),
      ...(before?.manualLinks && { manualLinks: before.manualLinks }),
      ...(observed.relationOid ? observed : { pending: true as const }),
    };
    if (
      before?.manualLinks &&
      !input.includeManualLinks &&
      !isDeepStrictEqual(before, after)
    )
      throw new CommandError(
        "conflict",
        "Refresh with manual Entity link support before editing this definition.",
        409,
      );
    return calculated(ctx, rdb, input, before, after);
  });
  registry.register(deleteEntity, async (input, ctx) => {
    const { rdb, changes } = await entityChanges(
      input,
      ctx,
      current(),
      "write",
    );
    const before = await entitySnapshotAt(ctx, rdb, input.name, changes);
    if (!before || before.id !== input.entityId)
      throw new CommandError("not_found", "Entity not found.", 404);
    return calculated(ctx, rdb, input, before, null);
  });
  for (const command of [linkEntity, unlinkEntity]) {
    registry.register(command, async (input, ctx) => {
      const { rdb, changes } = await entityChanges(
        input,
        ctx,
        current(),
        "write",
      );
      const before = await entitySnapshotAt(ctx, rdb, input.name, changes);
      if (!before || before.id !== input.entityId)
        throw new CommandError("not_found", "Entity not found.", 404);
      const def = decodeEntity(input.name, before);
      const old = before.manualLinks ?? [];
      const id = linkId(input);
      let links = old.filter((l) => linkId(l) !== id);
      if (command === linkEntity) {
        const catalog = await inspectAt(
          ctx,
          rdb,
          [def],
          [...old, input],
          changes,
        );
        const view = entityView(
          rdb,
          input.name,
          before,
          def,
          catalog,
          true,
          stagedForeignKeys(changes, rdb),
          changes,
        );
        if (view.broken)
          throw invalid("The Entity key is no longer available.");
        if (view.links.some((l) => linkId(l) === id)) return { changes: [] };
        const link = bindLink(def, catalog.get(addr(def)), catalog, input);
        if (!link)
          throw invalid(
            "Choose visible columns with the same types in Entity key order.",
          );
        if (links.length !== old.length)
          throw new CommandError(
            "conflict",
            "Remove the stale link before linking the new columns.",
            409,
          );
        links = [...links, storedLink(link)];
      }
      const { manualLinks, ...key } = before;
      const after = {
        ...key,
        yaml: definitionYaml(input.name, def, links),
        ...(links.length && { manualLinks: links }),
      };
      return calculated(ctx, rdb, input, before, after);
    });
  }
  registry.register(listEntities, async (input, ctx) => {
    const { rdb, includeManualLinks } = input;
    if (ctx.pluginSqlView && input.local_changes?.length)
      throw invalid("This view cannot supply device changes.");
    const { rdb: id, changes } = input.branch
      ? await entityChanges(
          {
            rdb,
            branch: input.branch,
            local_changes: input.local_changes ?? [],
          },
          ctx,
          current(),
          "read",
        )
      : {
          rdb: await entityRdb(ctx, rdb, "read", !!input.local_changes?.length),
          changes: [],
        };
    const builtin = id === ctx.actor.workspaceId;
    const visible = async () =>
      builtin
        ? !!(await readableBuiltin(ctx, id, false))
        : externalVisible(ctx, id);
    const rows = await ctx.db
      .select({ name: entities.name, snapshot: entities.snapshot })
      .from(entities)
      .where(
        and(
          eq(entities.workspaceId, ctx.actor.workspaceId),
          eq(entities.rdbId, id),
          builtin ? sql`exists (${builtinReader(ctx, id, false)})` : undefined,
        ),
      )
      .orderBy(asc(entities.name));
    const snapshots = new Map(
      rows.map((r) => [r.name, entitySnapshot.parse(r.snapshot)]),
    );
    // Branch definitions overlay the saved ones in recorded order, as entity.get does.
    for (const change of changes) {
      if (change.op !== "entity" || change.rdbId !== id) continue;
      if (
        !isEntityChange(change) ||
        !isDeepStrictEqual(change.before, snapshots.get(change.name) ?? null)
      )
        throw new CommandError(
          "conflict",
          "The Entity definition has changed.",
          409,
        );
      if (change.after) snapshots.set(change.name, change.after);
      else snapshots.delete(change.name);
    }
    const defs = [...snapshots]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, snap]) => ({ name, snap, def: decodeEntity(name, snap) }));
    const catalog = await inspectAt(
      ctx,
      id,
      defs.map((d) => d.def),
      includeManualLinks ? defs.flatMap((d) => d.snap.manualLinks ?? []) : [],
      changes,
    );
    const staged = stagedForeignKeys(changes, id);
    const items = defs.map(({ name, snap, def }) => {
      return entityView(
        id,
        name,
        snap,
        def,
        catalog,
        !!includeManualLinks,
        staged,
        changes,
      );
    });
    if (!(await visible())) throw missing();
    return { entities: items };
  });
}
