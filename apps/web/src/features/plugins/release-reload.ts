import { pluginCommands } from "@work-system/protocol/plugins";
import { CommandError, callCommand } from "../../api.ts";
import type { pluginEdits } from "./editing.ts";
import type { PluginView } from "./gateway.ts";
import type { viewAccess } from "./view-access.ts";

type ReloadFile = Pick<PluginView, "viewId" | "hostViewId" | "hostContext"> & {
  edits: ReturnType<typeof pluginEdits>;
  access: ReturnType<typeof viewAccess>;
};

/** Recheck this grant without unmounting the old guest during a save. */
export async function saveBeforeReleaseReload(
  view: ReloadFile,
  save: ((cleanWithoutFileSync: boolean) => Promise<boolean>) | undefined,
  signal: AbortSignal,
) {
  const active = () => !signal.aborted && view.access.get().state === "active";
  if (!active()) return false;
  const canWrite = () => {
    const status = view.access.get();
    return !signal.aborted && status.state === "active" && status.writable;
  };
  const status = await callCommand(
    pluginCommands.viewStatus,
    { viewId: view.hostViewId ?? view.viewId },
    signal,
  ).catch((error: unknown) => {
    if (
      !signal.aborted &&
      error instanceof CommandError &&
      ["not_found", "forbidden", "unauthenticated"].includes(error.code)
    )
      view.access.revoke();
    return undefined;
  });
  if (!status || !active()) return false;
  const editable = view.hostContext.writable && view.hostContext.file?.writable;
  if (
    status.state !== "active" ||
    (editable && status.writable !== canWrite())
  ) {
    void view.access.refresh();
    return false;
  }
  if (!editable || !status.writable) return !view.edits.dirty;
  if (!save) return false;
  // The guest may already have input while the first dirty notification is in flight.
  try {
    const saved = await view.edits.save(
      async () => canWrite() && (await save(!view.edits.dirty)) && canWrite(),
      true,
    );
    return saved && canWrite();
  } catch {
    return false;
  }
}
