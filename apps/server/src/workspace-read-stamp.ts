import { createHmac, randomBytes } from "node:crypto";
import type { Actor } from "./registry.js";

// Only compare reads served by the same process, login and authorization scope.
// A restart, different backend or session changes the stamp even at the same sequence.
const bootKey = randomBytes(32);
export function workspaceReadStamp(
  actor: Actor,
  sessionId: string,
  sequence: number,
  latestType?: string | null,
) {
  return createHmac("sha256", bootKey)
    .update(
      JSON.stringify([
        actor.workspaceId,
        actor.memberId,
        actor.role,
        sessionId,
        // Starting a summary refresh changes only its progress indicator. Ignore
        // exactly that final event; an earlier access or data change still counts.
        latestType === "context.channelRefreshing" ? sequence - 1 : sequence,
      ]),
    )
    .digest("base64url");
}
