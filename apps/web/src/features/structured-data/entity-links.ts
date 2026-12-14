import { useQuery } from "@tanstack/react-query";
import { listEntities } from "@work-system/protocol/entities";
import type { z } from "zod";
import { CommandError, refusedInput } from "../../api.ts";
import type { ScreenProps } from "../../feature";
import type { Change } from "./device-edits";

export type Entity = z.output<typeof listEntities.output>["entities"][number];

/**
 * Reads with manual links (08 EN-04). A server from before #1933 rejects the
 * input key, and then the read falls back to foreign-key links only.
 */
export async function withManualLinks<T>(
  read: (manual: { includeManualLinks?: true }) => Promise<T>,
) {
  try {
    return await read({ includeManualLinks: true });
  } catch (error) {
    if (
      error instanceof CommandError &&
      error.status === 400 &&
      error.code === "invalid_input" &&
      refusedInput(error) === 'Unrecognized key: "includeManualLinks"'
    )
      return read({});
    throw error;
  }
}

/**
 * One row per foreign-key column, and one row per manual group so that its
 * removal removes the whole group (08 EN-04).
 */
export function definitionLinks(entity: Pick<Entity, "links">) {
  return entity.links.flatMap((link) =>
    link.kind === "manual"
      ? [
          {
            schema: link.schema_name,
            table: link.table_name,
            column:
              link.columns.length > 1
                ? `(${link.columns.join(", ")})`
                : link.columns.join(""),
            columns: link.columns,
            source: "manual" as "manual" | "foreign-key",
          },
        ]
      : link.columns.map((column) => ({
          schema: link.schema_name,
          table: link.table_name,
          column,
          columns: [column],
          source: "foreign-key" as "manual" | "foreign-key",
        })),
  );
}

/**
 * Entity definitions as the data branch sees them (08 DV-01, DV-05). Without a
 * branch, or on Original with no device changes, the saved definitions.
 */
export function useEntityDefinitions(
  p: ScreenProps,
  rdb?: string,
  overlay?: { branch: string; changes: Change[]; hash?: string },
) {
  const branchInput =
    overlay && (overlay.branch !== "original" || overlay.changes.length)
      ? { branch: overlay.branch, local_changes: overlay.changes }
      : {};
  return useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "entities",
      rdb,
      overlay?.branch,
      // Requests sent without device changes must not share a cache entry with the overlaid list.
      overlay?.changes.length ? overlay.hash : undefined,
    ],
    enabled: !!rdb,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => {
      if (!rdb) throw new Error("Missing database.");
      return withManualLinks((manual) =>
        p.command(listEntities, { rdb, ...manual, ...branchInput }, signal),
      );
    },
  });
}

export function entityCellTarget(
  entities: readonly Entity[],
  schema: string,
  table: string,
  column: string,
  values: Record<string, string | null>,
) {
  const targets = new Map<
    string,
    { entity: string; entityId: string; key: string[] }
  >();
  for (const entity of entities) {
    if (entity.broken) continue;
    const groups =
      entity.key_schema === schema && entity.key_table === table
        ? [entity.key_columns]
        : [];
    for (const link of entity.links) {
      if (link.schema_name === schema && link.table_name === table)
        groups.push(link.columns);
    }
    for (const group of groups) {
      if (!group.includes(column)) continue;
      const key = group.map((name) => values[name]);
      if (!key.every((value): value is string => typeof value === "string"))
        continue;
      const target = { entity: entity.name, entityId: entity.id, key };
      targets.set(JSON.stringify([target.entityId, key]), target);
    }
  }
  if (targets.size === 1) return targets.values().next().value;
}
