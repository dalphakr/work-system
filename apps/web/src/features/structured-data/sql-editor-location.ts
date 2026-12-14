import { z } from "zod";
import type { Navigate, ScreenLocation, Session } from "../../feature.ts";
import { readStorageJson, writeStorage } from "../../storage.ts";
import { createUuid } from "../../uuid.ts";
import { readSelectedBranch, selectBranch } from "./branch-selection.ts";

const address = z.union([
  z.tuple([z.string().min(1)]),
  z.tuple([z.string().min(1), z.uuid()]),
]);
// The editor runs on the selector's branch (DV-10, P-307). Drafts saved
// before that kept their own branch, which parsing now drops.
const draft = z.object({
  sql: z.string(),
  database: z.string().optional(),
  columnWidths: z
    .record(z.string(), z.number().int().min(48).max(4096))
    .optional(),
});
const branchId = z.union([z.literal("original"), z.uuid()]);
type Draft = z.output<typeof draft>;
const opening = new Map<string, Draft>();

export function sqlEditorLocation(
  rdb: string,
  draftId?: string,
): ScreenLocation {
  return {
    kind: "database-sql-editor",
    id: JSON.stringify(draftId ? [rdb, draftId] : [rdb]),
  };
}

export function readSqlEditorAddress(id: string | undefined) {
  if (!id) return;
  try {
    return address.safeParse(JSON.parse(id)).data;
  } catch {
    return;
  }
}

/** Opens a draft and makes `branch` the selected data branch it runs on. */
export function openSqlEditor(
  navigate: Navigate,
  session: Session,
  input: { rdb: string; sql: string; branch: string },
) {
  const seed = draft.safeParse(input).data;
  const branch = branchId.safeParse(input.branch).data;
  if (!seed || !branch) return false;
  if (readSelectedBranch(session) !== branch) selectBranch(session, branch);
  const id = createUuid();
  opening.set(id, seed);
  window.setTimeout(() => opening.delete(id), 30_000);
  navigate(sqlEditorLocation(input.rdb, id), { target: "new-tab" });
  return true;
}

function storageKey(
  session: Session,
  rdb: string,
  draftId: string | undefined,
) {
  return JSON.stringify([
    "sql-editor",
    session.workspace.id,
    session.member.id,
    rdb,
    draftId,
  ]);
}

export function loadSqlDraft(
  session: Session,
  rdb: string,
  draftId: string | undefined,
): Draft {
  return (
    draft.safeParse(readStorageJson(storageKey(session, rdb, draftId))).data ??
    (draftId ? opening.get(draftId) : undefined) ?? { sql: "" }
  );
}

export function saveSqlDraft(
  session: Session,
  rdb: string,
  draftId: string | undefined,
  value: Draft,
) {
  if (
    writeStorage(storageKey(session, rdb, draftId), JSON.stringify(value)) &&
    draftId
  )
    opening.delete(draftId);
}

export function tableSelectSql(schema: string, table: string) {
  return `SELECT * FROM "${schema.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}";`;
}
