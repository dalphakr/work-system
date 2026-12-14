import { z } from "zod";
import type { Session } from "../../feature";
import { readStorageJson, removeStorage, writeStorage } from "../../storage.ts";
import type { Change } from "./device-edits";

const versions = z.record(z.uuid(), z.int().positive());
const markers = z.record(
  z.uuid(),
  z.object({
    version: z.int().positive(),
    reason: z.string(),
    requestId: z.uuidv7().optional(),
  }),
);
function key(session: Session, rdb: string, part: string) {
  return JSON.stringify([
    "original-apply",
    session.workspace.id,
    session.member.id,
    rdb,
    part,
  ]);
}
export function rememberApplyVersions(
  session: Session,
  rdb: string,
  requestId: string,
  changes: Change[],
) {
  writeStorage(
    key(session, rdb, requestId),
    JSON.stringify(Object.fromEntries(changes.map((c) => [c.id, c.version]))),
  );
}
export function readApplyConflicts(session: Session, rdb: string) {
  return (
    markers.safeParse(readStorageJson(key(session, rdb, "conflicts"))).data ??
    {}
  );
}
export function finishApplyVersions(
  session: Session,
  rdb: string,
  requestId: string,
  conflicts: readonly { id: string; reason: string }[],
) {
  const input = key(session, rdb, requestId);
  const confirmed = versions.safeParse(readStorageJson(input)).data ?? {};
  const previous = readApplyConflicts(session, rdb);
  for (const [id, version] of Object.entries(confirmed)) {
    if (previous[id]?.version === version) delete previous[id];
  }
  for (const { id, reason } of conflicts) {
    const version = confirmed[id];
    if (version) previous[id] = { version, reason, requestId };
  }
  const target = key(session, rdb, "conflicts");
  if (Object.keys(previous).length)
    writeStorage(target, JSON.stringify(previous));
  else removeStorage(target);
  removeStorage(input);
}

export function resolutionFailureMessage(
  error: { code: string; message: string } | undefined,
  selectedStamp: string,
  refreshedStamp?: string,
) {
  if (
    error?.code === "conflict" &&
    error.message ===
      "This conflict is out of date. Reopen it to review the current values." &&
    refreshedStamp !== undefined &&
    selectedStamp !== refreshedStamp
  )
    return "The original changed. Review the current values and choose again.";
  return error?.message ?? "Couldn't resolve this conflict.";
}
