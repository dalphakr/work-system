import { pluginBridge, pluginCommands } from "@work-system/protocol/plugins";
import { CommandError, callCommand } from "../../api.ts";

type Status = ReturnType<typeof pluginCommands.viewStatus.output.parse>;
type Access = Status | { state: "checking" | "offline" | "revoked" };
const checking: Access = { state: "checking" };
const changedEvent = "work-system:plugin-access-changed";

export { changedEvent as pluginAccessChanged };

// Refreshes can narrow an open grant but cannot promote a read-only frame.
export function filePermissions(
  original: { writable: boolean; canComment: boolean },
  access: Access,
) {
  if (access.state !== "active") return;
  return {
    writable: original.writable && access.writable,
    canComment: original.canComment && access.canComment,
  };
}

/** One authorization check per mounted grant; superseded replies cannot reveal its contents. */
export function viewAccess(
  viewId: string,
  fileUri: string | undefined,
  projectFile = false,
) {
  const bound =
    projectFile && fileUri?.startsWith("ws-file://")
      ? new URL(fileUri)
      : undefined;
  const readChildren = new Set<string>();
  let access: Access = checking;
  let request: AbortController | undefined;
  const listeners = new Set<() => void>();
  function publish(next: Access) {
    access = next;
    for (const listener of listeners) listener();
  }
  let check: Promise<void> | undefined;
  function refresh() {
    check = readStatus();
    return check;
  }
  async function readStatus() {
    if (access.state === "revoked") return;
    request?.abort();
    const current = new AbortController();
    request = current;
    publish(checking);
    try {
      const next = await callCommand(
        pluginCommands.viewStatus,
        { viewId },
        current.signal,
      );
      if (!current.signal.aborted) publish(next);
    } catch (error) {
      if (current.signal.aborted) return;
      const revoked =
        error instanceof CommandError &&
        ["forbidden", "not_found", "unauthenticated"].includes(error.code);
      publish({ state: revoked ? "revoked" : "offline" });
    }
  }
  function assertAllowed(method?: string, params?: unknown) {
    if (access.state === "active") {
      if (bound && !access.writable && method === "openai/resources/write") {
        const write = pluginBridge["openai/resources/write"]
          .strict()
          .safeParse(params).data;
        if (
          write &&
          !write.assetOperationIds &&
          (write.text !== undefined || write.blob !== undefined) &&
          (write.uri === fileUri || readChildren.has(write.uri))
        )
          throw new CommandError("read_only", "This file is read-only.", 403);
      }
      // 07 CF-23: a SQLite transaction is only for a writable File view.
      if (method === "work-system/sqlite.exec" && !access.writable)
        throw new CommandError("read_only", "This file is read-only.", 403);
      const write =
        method === "openai/resources/write" ||
        method === "work-system/resources/writeBatch" ||
        method === "work-system/files/writeCompanion" ||
        method === "work-system/resources/delete" ||
        method === "work-system/resources/saveImage" ||
        method === "work-system/resources/readDraft" ||
        method === "work-system/resources/readWithDraft" ||
        (method === "work-system/editing" &&
          typeof params === "object" &&
          params !== null &&
          "dirty" in params &&
          params.dirty === true) ||
        method === "work-system/resources/keepDraft" ||
        method === "work-system/resources/discardDraft" ||
        method === "work-system/assets.paste";
      if (
        (!write || access.writable) &&
        (method !== "work-system/comments.create" || access.canComment)
      )
        return;
    }
    if (
      access.state === "save_only" &&
      access.writable &&
      typeof params === "object" &&
      params !== null
    ) {
      if (
        method === "openai/resources/write" &&
        fileUri &&
        "uri" in params &&
        params.uri === fileUri
      )
        return;
      if (
        method === "work-system/editing" &&
        "dirty" in params &&
        params.dirty === false
      )
        return;
    }
    throw new CommandError(
      "forbidden",
      "Access to this plugin view is restricted.",
      403,
    );
  }
  return {
    get: () => access,
    recordRead(uri: string) {
      if (
        !bound ||
        access.state !== "active" ||
        access.writable ||
        !uri.startsWith("ws-file://")
      )
        return;
      const child = new URL(uri);
      if (
        child.host === bound.host &&
        child.search === bound.search &&
        child.pathname.startsWith(bound.pathname + "/")
      )
        readChildren.add(uri);
    },
    revoke() {
      request?.abort();
      publish({ state: "revoked" });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    assertAllowed,
    async confirmWriteReply(method: string, params: unknown) {
      // A write admitted before Disable can finish while a newer access check is pending.
      let latest: Promise<void> | undefined;
      do {
        latest = check;
        await latest;
      } while (latest !== check);
      if (
        access.state === "save_only" &&
        access.writable &&
        (method === "openai/resources/write" ||
          method === "work-system/resources/writeBatch")
      )
        return;
      assertAllowed(method, params);
    },
    watch(events: EventTarget) {
      const recheck = () => void refresh();
      events.addEventListener(changedEvent, recheck);
      events.addEventListener("work-system:reconnected", recheck);
      recheck();
      return () => {
        events.removeEventListener(changedEvent, recheck);
        events.removeEventListener("work-system:reconnected", recheck);
        request?.abort();
      };
    },
  };
}
