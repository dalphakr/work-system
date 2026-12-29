import type { deviceChangeScope } from "@work-system/protocol/device-data";
import type { z } from "zod";

type Snapshot = (
  scope: z.output<typeof deviceChangeScope>,
  signal?: AbortSignal,
) => Promise<unknown>;

// A server-only client has no journal. Once attached, snapshot failures
// must surface instead of silently dropping pending changes from the query.
export let tabletPluginSnapshot: Snapshot | undefined;
export function setTabletPluginSnapshot(read: Snapshot) {
  tabletPluginSnapshot = read;
}
