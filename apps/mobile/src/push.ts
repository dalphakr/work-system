import { useEffect, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type { Session, Workspace } from "./api";
import { isForeground, native, observe } from "./native";

const enrollment = z.object({
  state: z.enum([
    "active",
    "failed",
    "denied",
    "prompt",
    "unavailable",
    "pending",
  ]),
});
type Delivery = z.output<typeof enrollment>["state"];
type Status = {
  state: Delivery;
  previews: boolean;
  previewRisk: boolean;
  issue: "local" | "sync" | "sending" | undefined;
  settingsError: boolean;
};
const local = z.object({
  previews: z.boolean(),
  remote: z.boolean().optional(),
  uncertain: z.boolean().optional(),
});

function read(key: string) {
  try {
    const value = localStorage.getItem(key);
    if (value === null) return { previews: true };
    return local.parse(JSON.parse(value));
  } catch {
    // Never turn previews on to recover from unavailable or invalid storage.
    return { previews: false, remote: true };
  }
}

export function createPhonePush(
  api: Workspace,
  workspaceId: string,
  memberId: string,
) {
  const { origin } = api;
  const key =
    "work-system:phone-push:1:" +
    JSON.stringify([origin, workspaceId, memberId]);
  const stored = read(key);
  let remote = stored.remote;
  // An interrupted opt-in may already have reached the server. Going back to
  // the last confirmed value still needs an acknowledgement in that case.
  let uncertain = stored.uncertain ?? false;
  let active = false;
  let retryLocal: boolean | undefined;
  const listeners = new Set<() => void>();
  let value: Status = {
    state: "pending",
    previews: stored.previews,
    previewRisk: !stored.previews && (uncertain || remote === true),
    issue: undefined,
    settingsError: false,
  };
  let sequence = 0;
  let requested = false;
  let attached = false;
  function update(patch: Partial<Status>) {
    if (!attached || api.lifetime.signal.aborted) return;
    const previews = patch.previews ?? value.previews;
    value = {
      ...value,
      ...patch,
      previewRisk: !previews && (uncertain || remote === true),
    };
    for (const notify of listeners) notify();
  }
  function save(previews: boolean, unconfirmed = uncertain) {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ previews, remote, uncertain: unconfirmed }),
      );
      return true;
    } catch {
      return false;
    }
  }
  async function sync(prompt = false, retry = false) {
    if (!attached || api.lifetime.signal.aborted) return;
    const turn = ++sequence;
    const previews = value.previews;
    const changing = active && (uncertain || remote !== previews);
    if (retry)
      update(
        changing
          ? { issue: "sending" }
          : { state: "pending", settingsError: false },
      );
    const result = await native<unknown>(
      "pushSync",
      {
        origin,
        workspaceId,
        memberId,
        previews,
        sound: true,
        requestPermission: prompt,
        retry,
      },
      api.lifetime.signal,
    ).then(
      (r) => enrollment.safeParse(r).data?.state ?? "unavailable",
      (): Delivery => "failed",
    );
    if (!attached || turn !== sequence || api.lifetime.signal.aborted) return;
    if (
      result === "active" ||
      result === "denied" ||
      result === "prompt" ||
      result === "unavailable"
    ) {
      active = result === "active";
      remote = active ? previews : undefined;
      uncertain = false;
      save(previews);
    }
    const needsRetry =
      (result === "failed" || result === "pending") &&
      (uncertain || (remote !== undefined && remote !== previews));
    if (!needsRetry && result !== "active") active = false;
    update({
      state: needsRetry && active ? "active" : result,
      issue:
        retryLocal !== undefined
          ? "local"
          : needsRetry && active
            ? result === "failed"
              ? "sync"
              : "sending"
            : undefined,
      settingsError: result === "denied" && value.settingsError,
    });
  }
  async function setPreviews(previews: boolean) {
    if (!attached || api.lifetime.signal.aborted) return;
    const changed = uncertain || (remote !== undefined && previews !== remote);
    if (!save(previews, changed)) {
      retryLocal = previews;
      update({ issue: "local" });
      return;
    }
    retryLocal = undefined;
    uncertain = changed;
    update({
      previews,
      issue: active && changed ? "sending" : undefined,
    });
    // An initial enrollment can be waiting on the native retry timer.
    // Update its local copy before it gets a chance to publish stale settings.
    if (
      value.state === "active" ||
      value.state === "pending" ||
      value.state === "failed"
    )
      await sync(false, active && changed);
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => value,
    connect() {
      attached = true;
      function refresh() {
        if (!isForeground()) return;
        const prompt = !requested;
        requested = true;
        void sync(prompt);
      }
      const off = observe((event) => {
        if (
          event.event === "resume" ||
          event.event === "pushChanged" ||
          (event.event === "online" &&
            (value.state === "failed" || value.issue === "sync"))
        )
          refresh();
      });
      document.addEventListener("visibilitychange", refresh);
      window.addEventListener("online", refresh);
      refresh();
      return () => {
        attached = false;
        sequence++;
        off();
        document.removeEventListener("visibilitychange", refresh);
        window.removeEventListener("online", refresh);
      };
    },
    setPreviews,
    async retryPreview() {
      if (retryLocal !== undefined) await setPreviews(retryLocal);
      else await sync(false, true);
    },
    async resolve() {
      if (value.state === "denied") {
        update({ settingsError: false });
        const ok = await native<boolean>(
          "pushSettings",
          {},
          api.lifetime.signal,
        ).catch(() => false);
        if (!ok && value.state === "denied") update({ settingsError: true });
        return;
      }
      await sync(value.state === "prompt", true);
    },
  };
}

export function usePhonePush(api: Workspace, me: Session) {
  const workspace = me.workspace.id,
    member = me.member.id;
  const controller = useMemo(
    () => createPhonePush(api, workspace, member),
    [api, workspace, member],
  );
  const status = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
  );
  useEffect(() => controller.connect(), [controller]);
  return {
    ...status,
    resolve: controller.resolve,
    setPreviews: controller.setPreviews,
    retryPreview: controller.retryPreview,
  };
}
export type PhonePush = ReturnType<typeof usePhonePush>;
