import type { ScreenLocation } from "./feature.ts";
import {
  readChangesAddress,
  readEntityAddress,
  readEntityRowAddress,
  readMetricViewAddress,
  readMetricViewCommentsAddress,
  readRetainedAddress,
  readSchemaAddress,
  readSchemaCommentsAddress,
  readTableAddress,
  readTableCommentsAddress,
  readTableHistoryAddress,
} from "./features/structured-data/location.ts";
import { readSqlEditorAddress } from "./features/structured-data/sql-editor-location.ts";
import type { Frame, Layout } from "./layout.ts";

export const historyIssueChanged = "work-system:history-issue-changed";
export const historyAccessChanged = "work-system:history-access-changed";
// These updates can change the visibility of a history item, but do not
// revoke membership in an ordinary conversation.
export class HistoryContentEvent extends Event {}
export type HistoryTarget = Pick<
  ScreenLocation,
  "kind" | "replyId" | "selectedFileMention"
> & { id: string };
export type HistoryUpdate = { location?: ScreenLocation; deleted?: true };
export type HistoryAccessStatus = "checking" | "failed" | "denied";
export type HistoryAccess = {
  epoch: number;
  locations: Record<string, HistoryAccessStatus>;
  deleted?: Record<string, true>;
  visibleChannelVisit?: string;
};
// Keep the verdict pending for every consumer except the open entry itself.
// Symbols don't survive a saved layout or a structured clone.
const visibleEpoch = Symbol("visible channel check");
type HistoryEntry = ScreenLocation & { [visibleEpoch]?: number };
const protectedKinds = new Set([
  "database",
  "database-settings",
  "database-sql-editor",
  "database-local-changes",
  "database-schema",
  "database-comments",
  "database-metric-view-comments",
  "database-metric-view",
  "database-metrics",
  "database-entities",
  "database-entity",
  "database-entity-row",
  "database-schema-comments",
  "database-table-comments",
  "database-table-history",
  "database-table",
  "channel",
  "thread",
  "search-reply",
  "issue",
  "pull-request",
  "project",
  "project-issues",
  "project-files",
  "ipad-repository",
  "project-change-diff",
  "file",
  "fileComments",
  "fileCompare",
  "plugin",
  "plugin-details",
  "plugin-app",
  "local-agent-thread",
  "local-agent-cached",
]);
const keyOf = ({
  kind,
  id,
  replyId,
  selectedFileMention: from,
}: ScreenLocation) =>
  JSON.stringify(
    from
      ? [kind, id, replyId, from.threadId, from.ordinal]
      : [kind, id, replyId],
  );

export function ordinaryLocation<T extends ScreenLocation>(location: T) {
  const plain: T & HistoryEntry = { ...location };
  delete plain[visibleEpoch];
  delete plain.selectedFileMention;
  return plain;
}
function* storedPlaces(state: Layout) {
  for (const frame of [...Object.values(state.frames), ...state.closed])
    yield* frame.entries;
  for (const visit of state.visits) yield visit.location;
}
export function clearFileMentionVisits(state: Layout) {
  for (const loc of storedPlaces(state)) delete loc.selectedFileMention;
}
export function historyTargets(state: Layout, opening?: ScreenLocation) {
  const targets = new Map<string, HistoryTarget>();
  function add({ kind, id, replyId, selectedFileMention }: ScreenLocation) {
    if (!id || !protectedKinds.has(kind)) return;
    const plain = { kind, id, ...(replyId && { replyId }) };
    targets.set(keyOf(plain), plain);
    if (selectedFileMention) {
      const clicked = { ...plain, selectedFileMention };
      targets.set(keyOf(clicked), clicked);
    }
  }
  for (const loc of storedPlaces(state)) add(loc);
  if (opening) add(opening);
  return [...targets.values()];
}
export function issueVisitAffected(target: HistoryTarget, threadId: string) {
  if (target.kind === "issue") return target.id === threadId;
  if (target.kind === "database-schema")
    return !!readSchemaAddress(target.id)?.[2];
  if (target.kind === "database-table")
    return !!readTableAddress(target.id)?.branch;
  if (target.kind === "database-entity-row")
    return !!readEntityRowAddress(target.id)?.branch;
  if (target.kind === "database-metric-view")
    return !!readMetricViewAddress(target.id)?.[2];
  if (target.kind === "database-sql-editor") return true;
  if (target.kind !== "database-local-changes") return false;
  const retained = readRetainedAddress(target.id);
  if (retained) return retained[1].threadId === threadId;
  // Named branches store an Issue key. The update event carries only its thread ID.
  const address = readChangesAddress(target.id);
  return !!address && address[1] !== "original";
}
export function databaseNameOfLocation(
  location: Pick<ScreenLocation, "kind" | "id">,
): string | undefined {
  switch (location.kind) {
    case "database":
    case "database-settings":
    case "database-comments":
    case "database-metrics":
    case "database-entities":
      return location.id || undefined;
    case "database-sql-editor":
      return readSqlEditorAddress(location.id)?.[0];
    case "database-schema":
      return readSchemaAddress(location.id)?.[0];
    case "database-schema-comments":
      return readSchemaCommentsAddress(location.id)?.[0];
    case "database-table":
      return readTableAddress(location.id)?.database;
    case "database-table-history":
      return readTableHistoryAddress(location.id)?.[0];
    case "database-table-comments":
      return readTableCommentsAddress(location.id)?.[0];
    case "database-entity":
      return readEntityAddress(location.id)?.[0];
    case "database-entity-row":
      return readEntityRowAddress(location.id)?.database;
    case "database-metric-view":
      return readMetricViewAddress(location.id)?.[0];
    case "database-metric-view-comments":
      return readMetricViewCommentsAddress(location.id)?.[0];
    case "database-local-changes":
      return (
        readChangesAddress(location.id)?.[0] ??
        readRetainedAddress(location.id)?.[0]
      );
    default:
      return undefined;
  }
}
export function beginHistoryCheck(
  state: Layout,
  opening?: ScreenLocation,
  revokedDatabase?: string,
) {
  const locations: HistoryAccess["locations"] = {};
  const denied = new Set<string>();
  const deleted = state.historyAccess?.deleted
    ? { ...state.historyAccess.deleted }
    : undefined;
  for (const loc of historyTargets(state, opening)) {
    const key = keyOf(loc);
    if (revokedDatabase && databaseNameOfLocation(loc) === revokedDatabase) {
      locations[key] = "denied";
      denied.add(key);
      delete deleted?.[key];
    } else {
      locations[key] = "checking";
    }
  }
  state.historyAccess = {
    epoch: (state.historyAccess?.epoch ?? 0) + 1,
    locations,
    deleted,
  };
  if (denied.size) forgetTitles(state, denied);
}
export function channelVisit(state: Layout, account: string) {
  const frame = state.frames[state.focus];
  const location = frame?.entries[frame.index];
  if (
    !frame ||
    location?.kind !== "channel" ||
    !location.id ||
    location.replyId ||
    location.selectedFileMention ||
    location.attachmentPostId ||
    location.activityId
  )
    return;
  return JSON.stringify([
    account,
    frame.id,
    frame.index,
    state.visitMarks?.[frame.id]?.mark,
    location.id,
  ]);
}

export function recheckChannelVisit(
  state: Layout,
  account: string,
  visit: string,
) {
  const frame = state.frames[state.focus];
  const entry: HistoryEntry | undefined = frame?.entries[frame.index];
  const keep =
    entry &&
    channelVisit(state, account) === visit &&
    !historyAccessOf(state.historyAccess, entry) &&
    !historyResourceDeleted(state.historyAccess, entry);
  beginHistoryCheck(state);
  if (keep && entry && state.historyAccess) {
    state.historyAccess.visibleChannelVisit = visit;
    entry[visibleEpoch] = state.historyAccess.epoch;
  }
}

export function historyAccessOf(
  access: HistoryAccess | undefined,
  location: HistoryEntry,
) {
  const status = access?.locations[keyOf(location)];
  if (
    status === "checking" &&
    access?.visibleChannelVisit &&
    location[visibleEpoch] === access.epoch
  )
    return;
  return status;
}
export function historyResourceDeleted(
  access: HistoryAccess | undefined,
  location: ScreenLocation,
) {
  return access?.deleted?.[keyOf(location)];
}
export function clearMaskedTitles(state: Layout) {
  if (!state.historyAccess) return;
  for (const loc of storedPlaces(state)) {
    if (!historyAccessOf(state.historyAccess, loc)) continue;
    delete loc.title;
    delete loc.tabIcon;
  }
}
function forgetTitles(state: Layout, keys: Set<string>) {
  for (const loc of storedPlaces(state)) {
    if (keys.has(keyOf(loc))) {
      delete loc.title;
      delete loc.tabIcon;
    }
  }
}
export function finishHistoryCheck(
  state: Layout,
  epoch: number,
  targets: readonly HistoryTarget[],
  readable: readonly boolean[],
  updates?: ReadonlyMap<HistoryTarget, HistoryUpdate>,
) {
  const access = state.historyAccess;
  if (!access || access.epoch !== epoch || targets.length !== readable.length)
    return;
  const denied = new Set<string>();
  const moves = new Map<string, ScreenLocation>();
  targets.forEach((loc, i) => {
    const key = keyOf(loc);
    if (access.locations[key] !== "checking") return;
    if (readable[i]) {
      delete access.locations[key];
      const update = updates?.get(loc);
      if (update?.location && keyOf(update.location) !== key)
        moves.set(key, update.location);
      if (update?.deleted) {
        access.deleted ??= {};
        access.deleted[key] = true;
      } else delete access.deleted?.[key];
    } else {
      access.locations[key] = "denied";
      delete access.deleted?.[key];
      denied.add(key);
    }
  });
  if (denied.size) forgetTitles(state, denied);
  if (moves.size) {
    for (const loc of storedPlaces(state)) {
      const next = moves.get(keyOf(loc));
      if (!next) continue;
      loc.kind = next.kind;
      loc.id = next.id;
      loc.title = next.title;
    }
  }
}
// A check may resolve only part of a batch. Leave those verdicts intact.
export function failUnresolvedHistoryChecks(
  state: Layout,
  epoch: number,
  targets: readonly HistoryTarget[],
) {
  const access = state.historyAccess;
  if (!access || access.epoch !== epoch) return;
  delete access.visibleChannelVisit;
  for (const loc of targets) {
    const key = keyOf(loc);
    if (access.locations[key] === "checking") access.locations[key] = "failed";
  }
}
export function denyFrameLocation(
  state: Layout,
  frameId: string,
  location: ScreenLocation,
  epoch: number,
) {
  const frame = state.frames[frameId];
  const current = frame?.entries[frame.index];
  if (
    !current ||
    keyOf(current) !== keyOf(location) ||
    (state.historyAccess?.epoch ?? 0) !== epoch
  )
    return;
  state.historyAccess ??= { epoch, locations: {} };
  const key = keyOf(location);
  state.historyAccess.locations[key] = "denied";
  forgetTitles(state, new Set([key]));
}
export function historySteps(
  frame: Frame,
  access: HistoryAccess | undefined,
  direction: number,
  limit = 10,
) {
  const steps: number[] = [];
  const delta = Math.sign(direction);
  if (!delta) return steps;
  for (
    let i = frame.index + delta;
    i >= 0 && i < frame.entries.length && steps.length < limit;
    i += delta
  ) {
    const loc = frame.entries[i];
    if (loc && !historyAccessOf(access, loc)) steps.push(i);
  }
  return steps;
}
