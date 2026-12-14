import { dataPullHistory } from "@work-system/db/schema/data-pulls";
import { dataChange } from "@work-system/protocol/data-pulls";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import {
  isColumnDrop,
  isColumnNarrow,
  isColumnRestore,
  isNarrowRestore,
  isTableDrop,
  isTableRestore,
} from "../projects/data-pull-table-create.ts";
import type { KeptSource } from "./external-structure.ts";

type Change = z.infer<typeof dataChange>;

/**
 * What each restored column's or table's deletion or narrowing kept, read
 * from the History entries the restores name (08 DH-03). A missing entry
 * leaves its restore without values, which conflicts when it is applied.
 */
export async function loadKeptValues(
  db: CommandContext["db"],
  changes: readonly Change[],
) {
  const kept = new Map<string, KeptSource>();
  const restores = changes.filter(
    (c) => isColumnRestore(c) || isNarrowRestore(c) || isTableRestore(c),
  );
  if (!restores.length) return kept;
  const entries = await db
    .select({
      id: dataPullHistory.id,
      rdbId: dataPullHistory.rdbId,
      changes: dataPullHistory.changes,
    })
    .from(dataPullHistory)
    .where(
      inArray(
        dataPullHistory.id,
        restores.map((r) => r.before.historyId),
      ),
    );
  for (const entry of entries) {
    const history = z.array(dataChange).parse(entry.changes);
    for (const restore of restores) {
      if (
        restore.before.historyId !== entry.id ||
        restore.rdbId !== entry.rdbId
      )
        continue;
      const drop = history.find((c) => c.id === restore.before.changeId);
      if (
        drop &&
        (isColumnDrop(drop) || isColumnNarrow(drop)) &&
        drop.keptValues.kind === "rows"
      )
        kept.set(drop.id, { rows: drop.keptValues.rows });
      if (drop && isTableDrop(drop) && drop.keptValues.kind === "rows")
        kept.set(drop.id, { rows: drop.keptValues.rows, table: drop.before });
    }
  }
  return kept;
}
