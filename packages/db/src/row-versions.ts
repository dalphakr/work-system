import type postgres from "postgres";
import { OriginalInsertError } from "./original-writer.ts";
import { readSignals } from "./read-signal.ts";
import { quote, relation } from "./row-preview.ts";

export type VersionKey = { name: string; type: string };
export type VersionRun = { version: string; count: number };
export type RowVersionsBaseline = {
  keys: VersionKey[];
  original: VersionRun[];
  current: VersionRun[];
  rowCount: number;
  filenode: string;
};

// Include the transaction epoch so a wrapped 32-bit xmin cannot match an old
// row. A changed tuple needs a fresh observation even when its key is reused.
export const versionSql = `case when xmin::text::bigint>=3 and age(xmin)>=0 then
  (pg_snapshot_xmax(pg_current_snapshot())::text::numeric -
  mod(pg_snapshot_xmax(pg_current_snapshot())::text::numeric-xmin::text::numeric+4294967296,4294967296))::text end`;

// A heap rewrite inside the writer's transaction can assign a subtransaction
// XID ahead of snapshot xmax. Expand it in the epoch nearest pg_current_xact_id().
export const currentVersionSql = `case when xmin::text::numeric>=3 then
  (xmin::text::numeric + 4294967296*floor((pg_current_xact_id()::text::numeric-xmin::text::numeric+2147483648)/4294967296))::text end`;

export function pushVersionRun(runs: VersionRun[], version: string) {
  const last = runs.at(-1);
  if (last && last.version === version) last.count++;
  else runs.push({ version, count: 1 });
}

export function createRunCursor(runs: readonly VersionRun[]) {
  let runIndex = 0;
  let offset = 0;
  return {
    next(): string | undefined {
      while (runIndex < runs.length) {
        const run = runs[runIndex];
        if (!run) return undefined;
        if (offset < run.count) {
          offset++;
          return run.version;
        }
        runIndex++;
        offset = 0;
      }
      return undefined;
    },
    done(): boolean {
      while (runIndex < runs.length) {
        const run = runs[runIndex];
        if (run && offset < run.count) return false;
        runIndex++;
        offset = 0;
      }
      return true;
    },
  };
}

export function expandVersionRuns(runs: readonly VersionRun[]): string[] {
  const out: string[] = [];
  for (const run of runs)
    for (let i = 0; i < run.count; i++) out.push(run.version);
  return out;
}

export async function readTableFilenode(conn: postgres.ISql, oid: number) {
  const [row] = await conn<{ filenode: string | null }[]>`
    select pg_relation_filenode(${oid}::oid)::text as filenode`.signal(
    readSignals.get(conn),
  );
  if (!row?.filenode) throw new OriginalInsertError("conflict");
  return row.filenode;
}

export async function readPrimaryKeys(
  conn: postgres.ISql,
  oid: number,
): Promise<VersionKey[] | undefined> {
  const keys = await conn<VersionKey[]>`
    select a.attname::text as name, format_type(a.atttypid, a.atttypmod) as type
    from pg_constraint k cross join lateral unnest(k.conkey) with ordinality p(num, ord)
    join pg_attribute a on a.attrelid=k.conrelid and a.attnum=p.num
    where k.conrelid=${oid}::oid and k.contype='p' order by p.ord`.signal(
    readSignals.get(conn),
  );
  if (
    !keys.length ||
    keys.some(
      (k) =>
        !/^(smallint|integer|bigint|text|uuid|character varying(?:\([0-9]+\))?)$/.test(
          k.type,
        ),
    )
  )
    return undefined;
  return Array.from(keys, (k) => ({ name: k.name, type: k.type }));
}

export async function scanVersionRuns(
  conn: postgres.ISql,
  target: { schema: string; table: string },
  keys: readonly VersionKey[],
  mode: "committed" | "current",
) {
  const expr = mode === "committed" ? versionSql : currentVersionSql;
  const order = keys.map((k) => quote(k.name)).join(",");
  const runs: VersionRun[] = [];
  let rowCount = 0;
  const signal = readSignals.get(conn);
  await conn
    .unsafe(
      `declare ws_version_runs no scroll cursor for select ${expr} as x from only ${relation(target)} order by ${order}`,
    )
    .signal(signal);
  try {
    for (;;) {
      const page = await conn
        .unsafe<{ x: string | null }[]>(
          "fetch forward 256 from ws_version_runs",
        )
        .signal(signal);
      for (const row of page) {
        if (!row.x) throw new OriginalInsertError("conflict");
        pushVersionRun(runs, row.x);
        rowCount++;
      }
      if (page.length < 256) break;
    }
  } finally {
    await conn.unsafe("close ws_version_runs");
  }
  return { runs, rowCount };
}
