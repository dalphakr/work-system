import type { QueryClient } from "@tanstack/react-query";
import { createContext } from "react";
import type { ScreenLocation } from "./feature.ts";
import { readTableAddress } from "./features/structured-data/location.ts";

export function serverReadLocation(location?: ScreenLocation) {
  if (location?.selectedFileMention) return false;
  if (location?.kind === "thread") return true;
  if (location?.kind !== "database-table") return false;
  const table = readTableAddress(location.id);
  return (
    table?.database === "workspace" &&
    !table.branch &&
    !table.row &&
    !table.entityLink
  );
}

// Missing stamps (older servers), a different login, and subsequent connections
// all take the ordinary permission and data refresh path.
export function unchangedInitialRead(
  firstConnection: boolean,
  stamp: string | undefined,
  payload: unknown,
) {
  return (
    firstConnection &&
    !!stamp &&
    typeof payload === "object" &&
    payload !== null &&
    "initialReadStamp" in payload &&
    stamp === payload.initialReadStamp
  );
}

// Both notifications from a single events.ready carry the same origin. A plain
// history-access-changed event can mean lost access and must still block.
export class WorkspaceReadyEvent extends Event {}
export class UnchangedInitialReadEvent extends WorkspaceReadyEvent {}

export const InitialReadStamp = createContext<string | undefined>(undefined);

export function observeInitialReads(client: QueryClient) {
  // Query data can also come from an optimistic update or an access-check
  // seed. Only a completed query in this window is evidence of a screen read.
  const reads = new WeakSet<object>();
  const stopObserving = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { action, query } = event;
    if (action.type === "success" && !action.manual) reads.add(query);
    else if (
      action.type === "success" ||
      action.type === "error" ||
      action.type === "invalidate" ||
      action.type === "setState"
    )
      reads.delete(query);
  });
  return { reads, stopObserving };
}
