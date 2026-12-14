import { dataHistoryCommands } from "@work-system/protocol/data-history";
import {
  parsedSchemaDrop,
  parsedSchemaRename,
} from "@work-system/protocol/schema-edit";
import { recordedTableDrop } from "@work-system/protocol/table-drop";
import type { z } from "zod";
import type { Connection } from "../projects/data.ts";
import { tableRename } from "./branch-names.ts";
import type { Change } from "./device-edits.ts";

type Address = { schema: string; table?: string };
type Cursor = z.output<typeof dataHistoryCommands.list.input>["cursor"];

function transition(change: Change, address: Address) {
  if (change.op !== "structure" || change.schemaName !== address.schema)
    return undefined;
  const renameSchema = parsedSchemaRename(change);
  if (renameSchema) return { ...address, schema: renameSchema.after.name };
  if (parsedSchemaDrop(change)) return null;
  if (
    !address.table ||
    !("tableName" in change) ||
    change.tableName !== address.table
  )
    return undefined;
  if (recordedTableDrop.safeParse(change).success) return null;
  const rename = tableRename(change);
  return rename && { ...address, table: rename.after.name };
}

// Read only after the live catalog cannot open this address. History is
// authorized separately, and the caller confirms any destination in the catalog.
export async function resolveAppliedStructureAddress(
  command: Connection["command"],
  rdb: string,
  address: Address,
  signal: AbortSignal,
  pages: Map<string, Promise<z.output<typeof dataHistoryCommands.list.output>>>,
): Promise<Address | null | undefined> {
  const visited = new Set<string>();
  let current = address;
  let renamed = false;
  let since: string | undefined;
  for (;;) {
    const key = JSON.stringify(current);
    if (visited.has(key)) return undefined;
    visited.add(key);
    let cursor: Cursor;
    let next: Address | null | undefined;
    let appliedAt: string | undefined;
    do {
      const input = { rdb, schema: current.schema, cursor };
      const pageKey = JSON.stringify(input);
      let request = pages.get(pageKey);
      if (!request) {
        request = command(dataHistoryCommands.list, input, signal);
        pages.set(pageKey, request);
      }
      const page = await request;
      for (const item of page.items) {
        if (since && item.createdAt < since) break;
        let stepped: Address | null = current;
        let changed = false;
        for (const change of item.changes) {
          if (stepped === null) break;
          const result = transition(change, stepped);
          if (result === undefined) continue;
          stepped = result;
          changed = true;
        }
        if (!changed) continue;
        if (next !== undefined && item.createdAt === appliedAt) continue;
        next = stepped;
        appliedAt = item.createdAt;
      }
      if (next !== undefined && !since) break;
      cursor = page.nextCursor;
      if (since && cursor && cursor.createdAt < since) break;
    } while (cursor);
    if (next === null) return null;
    if (!next) return renamed ? current : undefined;
    current = next;
    since = appliedAt;
    renamed = true;
  }
}
