import { dataPullCommands } from "@work-system/protocol/data-pulls";
import type { Connection } from "../projects/data.ts";
import { tableRename } from "./branch-names.ts";
import type { Change } from "./device-edits.ts";

export async function readPublishedStructure(
  command: Connection["command"],
  rdb: string,
  pullRequestId: string,
  signal: AbortSignal,
): Promise<Change[]> {
  const summary = await command(
    dataPullCommands.get,
    { pullRequestId: pullRequestId },
    signal,
  );
  const targets = summary.databases
    .flatMap((database) =>
      database.access === "visible" && database.rdbId === rdb
        ? database.targets
        : [],
    )
    .flatMap((target): { schema: string; table?: string }[] => {
      if (!target.structureChanged) return [];
      if (target.targetKind === "schema") return [{ schema: target.name }];
      return target.targetKind === "table" && target.schemaName
        ? [{ schema: target.schemaName, table: target.name }]
        : [];
    });
  // A creation precedes the rows of its table, so the first page usually has it.
  const findStructure = async (
    schema: string,
    table: string | undefined,
    cursor: number,
  ): Promise<Change[]> => {
    const page = await command(
      dataPullCommands.diff,
      {
        pullRequestId: pullRequestId,
        rdb,
        schema,
        cursor,
        ...(table
          ? {
              table,
              includeTableCreates: true as const,
              includeTableDrops: true as const,
              includeRenames: true as const,
            }
          : {
              includeSchemaCreates: true as const,
              includeSchemaEdits: true as const,
            }),
      },
      signal,
    );
    const structure = page.changes.filter((change) =>
      table
        ? change.op === "structure" &&
          change.targetKind === "table" &&
          (change.before === null ||
            change.after === null ||
            !!tableRename(change))
        : change.op === "structure" && change.targetKind === "schema",
    );
    if (structure.length) return structure;
    return page.nextCursor === null
      ? []
      : findStructure(schema, table, page.nextCursor);
  };
  const found = await Promise.all(
    targets.map(({ schema, table }) => findStructure(schema, table, 0)),
  );
  // Preserve the PR's recorded seq order so table renames before and after
  // schema renames replay accurately (08 DE-07, DV-20).
  return found.flat().toSorted((a, b) => a.seq - b.seq);
}
