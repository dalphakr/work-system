import { isDeepStrictEqual as equal } from "node:util";
import type postgres from "postgres";
import type { Transaction } from "./index.ts";
import {
  OriginalInsertError,
  type OriginalWriteScope,
} from "./original-writer.ts";
import { readSignals } from "./read-signal.ts";
import { quote, relation } from "./row-preview.ts";
import { SqlPolicyError } from "./sql-policy.ts";
import { type Baselines, inspectTarget } from "./table-column-add.ts";
import { exclusive, writeRetained } from "./table-column-drop.ts";
import { snapshot } from "./table-comment.ts";

type Table = { schema: string; table: string };
export type IndexDefinition = { name: string; columns: string[] };
export type ObservedIndex = IndexDefinition & { indexOid: number | null };
type Binding = { relationOid: number; definitionHash: string };
export type ApprovedIndexCreate = {
  before: Binding & { index: null };
  after: Binding & { index: IndexDefinition };
};
export type ApprovedIndexDrop = {
  before: Binding & { index: ObservedIndex };
  after: Binding & { index: null };
};
type IndexEdit = {
  before: Binding & { index: ObservedIndex | null };
  after: Binding & { index: IndexDefinition | null };
};
const invalid = () =>
  new SqlPolicyError(
    "Choose an independent non-unique B-tree index on ordinary table columns.",
  );

export async function checkIndexColumns(
  c: postgres.ISql,
  oid: number,
  columns: string[],
) {
  if (
    !columns.length ||
    columns.length > 32 ||
    new Set(columns).size !== columns.length
  )
    throw invalid();
  // Select a built-in operator class explicitly. Varchar uses the binary-compatible text class.
  const rows = await c<{ name: string; opclass: string }[]>`
 select a.attname::text as name,oc.opcname::text as opclass
 from pg_attribute a join pg_type t on t.oid=a.atttypid
 join pg_opclass oc on oc.opcintype=case when t.oid='varchar'::regtype then 'text'::regtype else t.oid end
 join pg_am am on am.oid=oc.opcmethod and am.amname='btree'
 where a.attrelid=${oid}::oid and a.attnum>0 and not a.attisdropped and a.attgenerated=''
 and t.typnamespace='pg_catalog'::regnamespace and t.oid<16384 and a.attcollation=t.typcollation
 and oc.opcnamespace='pg_catalog'::regnamespace and oc.oid<16384 and oc.opcdefault
 and a.attname::text in (select jsonb_array_elements_text(${JSON.stringify(columns)}::text::jsonb))`.signal(
    readSignals.get(c),
  );
  const classes = new Map(rows.map((r) => [r.name, r.opclass]));
  return columns.map((name) => {
    const cls = classes.get(name);
    if (!cls) throw invalid();
    return quote(name) + " pg_catalog." + quote(cls);
  });
}

export async function checkIndexNameAvailable(
  c: postgres.ISql,
  schema: string,
  index: string,
  ignoredOids?: readonly number[],
) {
  const [occupied] = ignoredOids?.length
    ? await c`select 1 from pg_class r join pg_namespace n on n.oid=r.relnamespace where n.nspname::text=${schema} and r.relname::text=${index} and not (r.oid = any(${ignoredOids}::oid[]))`.signal(
        readSignals.get(c),
      )
    : await c`select 1 from pg_class r join pg_namespace n on n.oid=r.relnamespace where n.nspname::text=${schema} and r.relname::text=${index}`.signal(
        readSignals.get(c),
      );
  if (occupied)
    throw new SqlPolicyError("A relation with this name already exists.");
}

// A constraint's backing index cannot be removed or recreated independently.
export async function ordinaryIndexes(
  c: postgres.ISql,
  oid: number,
  name?: string,
) {
  const rows = await c<
    { name: string; indexOid: number; columns: string[]; ordinary: boolean }[]
  >`
 select idx.relname::text as name,idx.oid::bigint::float8 as "indexOid",
 array(select a.attname::text from unnest(i.indkey) with ordinality k(n,ord)
 join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.n order by k.ord) as columns,
 (idx.relkind='i' and idx.relowner=r.relowner and idx.relnamespace=r.relnamespace and am.amname='btree'
 and not i.indisunique and not i.indisprimary and not i.indisexclusion and i.indisvalid and i.indisready and i.indislive
 and not i.indisclustered and not i.indisreplident and i.indnkeyatts=i.indnatts and i.indexprs is null and i.indpred is null
 and idx.reloptions is null and idx.reltablespace=0 and obj_description(idx.oid,'pg_class') is null
 and not exists(select from pg_description d where d.classoid='pg_class'::regclass and d.objoid=idx.oid)
 and not exists(select from pg_attribute ia where ia.attrelid=idx.oid and ia.attnum>0 and
  (ia.attstattarget is not null or exists(select from unnest(ia.attoptions) opt where opt !~ '^pg_attver=[0-9]+$')))
 and not exists(select from pg_depend d where d.classid='pg_class'::regclass and d.objid=idx.oid and d.deptype='e')
 and not exists(select from pg_seclabel l where l.classoid='pg_class'::regclass and l.objoid=idx.oid)
 and not exists(select from unnest(i.indkey,i.indclass,i.indcollation,i.indoption) k(num,op,coll,opt)
 left join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.num
 left join pg_opclass oc on oc.oid=k.op left join pg_type ty on ty.oid=a.atttypid
 where a.attnum is null or a.attnum<=0 or a.attisdropped or a.attgenerated<>''
 or ty.typnamespace<>'pg_catalog'::regnamespace or ty.oid>=16384 or a.attcollation<>ty.typcollation
 or oc.opcnamespace<>'pg_catalog'::regnamespace or k.opt<>0 or k.coll<>a.attcollation or not oc.opcdefault or oc.oid>=16384
 or oc.opcintype<>case when a.atttypid='varchar'::regtype then 'text'::regtype else a.atttypid end)
 ) as ordinary
 from pg_index i join pg_class r on r.oid=i.indrelid join pg_class idx on idx.oid=i.indexrelid join pg_am am on am.oid=idx.relam
 where r.oid=${oid}::oid and (${name ?? null}::text is null or idx.relname::text=${name ?? null}::text)
 and not exists(select from pg_constraint k where k.conindid=idx.oid) order by idx.relname::text collate "C"`.signal(
    readSignals.get(c),
  );
  return Array.from(rows, (row) => {
    if (!row.ordinary || new Set(row.columns).size !== row.columns.length)
      throw invalid();
    return { name: row.name, columns: row.columns, indexOid: row.indexOid };
  });
}

export async function createOrdinaryIndex(
  c: postgres.ISql,
  t: Table,
  oid: number,
  definition: IndexDefinition,
) {
  const keys = await checkIndexColumns(c, oid, definition.columns);
  await c.unsafe(
    `create index ${quote(definition.name)} on ${relation(t)} using btree (${keys.join(",")})`,
  );
  const [created] = await c<
    { oid: number }[]
  >`select idx.oid::bigint::float8 as oid from pg_index i join pg_class idx on idx.oid=i.indexrelid
    where i.indrelid=${oid}::oid and idx.relname::text=${definition.name}`;
  if (!created) throw new OriginalInsertError("conflict");
  return created.oid;
}

export async function observeIndexEdit(
  c: postgres.ISql,
  t: Table,
  index: string,
  columns?: string[],
) {
  const { at, relationOid, definitionHash } = await inspectTarget(c, t);
  const binding = { relationOid, definitionHash };
  let old: IndexEdit["before"]["index"] = null;
  if (columns) {
    await checkIndexColumns(c, relationOid, columns);
    await checkIndexNameAvailable(c, t.schema, index);
  } else {
    const [found] = await ordinaryIndexes(c, relationOid, index);
    if (!found) throw invalid();
    old = found;
  }
  return {
    structureReadAt: at,
    before: { ...binding, index: old },
    after: { ...binding, index: columns ? { name: index, columns } : null },
  };
}
export async function applyIndexEdit(
  tx: Transaction,
  scope: OriginalWriteScope,
  t: Table,
  approved: IndexEdit,
  baselines?: Baselines,
) {
  await writeRetained(tx, scope, [approved.before.relationOid], async (c) => {
    await exclusive(c, t);
    const index = approved.after.index ?? approved.before.index;
    if (!index) throw new OriginalInsertError("conflict");
    const observed = await observeIndexEdit(
      c,
      t,
      index.name,
      approved.after.index?.columns,
    );
    const previous = baselines?.get(observed.before.relationOid);
    const baseline =
      previous?.current === observed.before.definitionHash
        ? previous
        : undefined;
    const hash = baseline?.approved ?? observed.before.definitionHash;
    let expectedBefore: IndexEdit["before"] = {
      ...observed.before,
      definitionHash: hash,
    };
    const expectedAfter = { ...observed.after, definitionHash: hash };
    if (approved.before.index) {
      if (!observed.before.index) throw new OriginalInsertError("conflict");
      const createdOid = baseline?.createdIndexes?.get(index.name);
      if (approved.before.index.indexOid === null) {
        if (
          createdOid === undefined ||
          observed.before.index.indexOid !== createdOid
        )
          throw new OriginalInsertError("conflict");
        expectedBefore = {
          ...expectedBefore,
          index: { ...observed.before.index, indexOid: null },
        };
      } else if (createdOid !== undefined) {
        throw new OriginalInsertError("conflict");
      } else if (
        observed.before.index.indexOid !== null &&
        baseline?.rebuiltIndexes?.has(observed.before.index.indexOid)
      ) {
        expectedBefore = {
          ...expectedBefore,
          index: {
            ...observed.before.index,
            indexOid:
              baseline.rebuiltIndexes.get(observed.before.index.indexOid) ??
              observed.before.index.indexOid,
          },
        };
      }
    }
    if (
      !equal(expectedBefore, approved.before) ||
      !equal(expectedAfter, approved.after)
    )
      throw new OriginalInsertError("conflict");
    const createdIndexes = new Map(baseline?.createdIndexes);
    if (approved.after.index) {
      const createdOid = await createOrdinaryIndex(
        c,
        t,
        observed.before.relationOid,
        approved.after.index,
      );
      createdIndexes.set(approved.after.index.name, createdOid);
    } else {
      await c.unsafe(
        `drop index ${relation({ schema: t.schema, table: index.name })} restrict`,
      );
      createdIndexes.delete(index.name);
    }
    if (baselines) {
      const current = await snapshot(c, t);
      if (!current) throw new OriginalInsertError("conflict");
      baselines.set(observed.before.relationOid, {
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
        ...(baseline?.defaults && { defaults: new Map(baseline.defaults) }),
        ...(baseline?.added && { added: new Map(baseline.added) }),
        ...(createdIndexes.size && { createdIndexes }),
        ...(baseline?.rebuiltIndexes && {
          rebuiltIndexes: new Map(baseline.rebuiltIndexes),
        }),
        ...(baseline?.verifiedWitnesses && {
          verifiedWitnesses: new Map(baseline.verifiedWitnesses),
        }),
        ...(baseline?.backfillVersions && {
          backfillVersions: new Map(baseline.backfillVersions),
        }),
        ...(baseline?.backfillKeyNumbers && {
          backfillKeyNumbers: new Set(baseline.backfillKeyNumbers),
        }),
        ...(baseline?.rowVersions && { rowVersions: baseline.rowVersions }),
      });
    }
  });
}
