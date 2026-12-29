import { z } from "zod";
import { WorkspaceSaveBlocked } from "./ipad/workspace-save-blocked.ts";
import type { RegistrationIdentity } from "./registered-workspaces";

const counts = z.object({
  dataChanges: z.number().int().nonnegative(),
  agentThreads: z.number().int().nonnegative(),
});
type Counts = z.output<typeof counts>;
const removal = z.discriminatedUnion("removed", [
  z.object({ removed: z.literal(true) }),
  z.object({ removed: z.literal(false), counts }),
]);
export interface RegistrationRemovalBridge {
  countLocalWork?(key: RegistrationIdentity): Promise<unknown>;
  removeIfUnchanged?(
    key: RegistrationIdentity,
    expected: Counts,
  ): Promise<unknown>;
}
export type RemovalState =
  | { state: "counting"; retrying?: boolean }
  | { state: "failed" }
  | ({ state: "counted"; changed?: boolean; pending?: boolean } & Counts);

export function registrationRemoval(
  bridge: RegistrationRemovalBridge | undefined,
  registration: RegistrationIdentity,
  change: (state: RemovalState) => void,
  showEditor?: () => void,
) {
  const { origin, workspaceId, memberId } = registration;
  const key = { origin, workspaceId, memberId };
  let generation = 0;
  let state: RemovalState = { state: "counting" };
  function publish(next: RemovalState) {
    state = next;
    change(next);
  }
  return {
    cancel() {
      generation++;
    },
    async count() {
      if (state.state === "counted" && state.pending) return;
      const request = ++generation;
      publish(
        state.state === "failed"
          ? { state: "counting", retrying: true }
          : { state: "counting" },
      );
      try {
        if (!bridge?.countLocalWork || !bridge.removeIfUnchanged)
          throw new Error("Workspace counts unavailable");
        const current = counts.parse(await bridge.countLocalWork(key));
        if (request === generation) publish({ state: "counted", ...current });
      } catch {
        if (request === generation) publish({ state: "failed" });
      }
    },
    async confirm() {
      if (
        state.state !== "counted" ||
        state.pending ||
        !bridge?.removeIfUnchanged
      )
        return false;
      const request = ++generation;
      const expected = counts.parse(state);
      const previous = state;
      publish({ ...previous, pending: true });
      try {
        const result = removal.parse(
          await bridge.removeIfUnchanged(key, expected),
        );
        if (request !== generation) return false;
        if (result.removed) return true;
        publish({ state: "counted", ...result.counts, changed: true });
      } catch (error) {
        if (request !== generation) return false;
        if (error instanceof WorkspaceSaveBlocked) {
          publish(previous);
          showEditor?.();
        } else publish({ state: "failed" });
      }
      return false;
    },
  };
}
