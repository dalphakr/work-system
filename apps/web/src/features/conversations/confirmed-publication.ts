import { useMutation, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import type { MakePublicScope } from "@work-system/ui/patterns/thread/make-public-dialog";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { account } from "../../ipad/repository/identity";
import { useTabletOnline } from "../projects/tablet-review";

class ChangedAccount extends Error {
  constructor() {
    super(
      "The signed-in account changed. Switch back to the original account and reopen the preview.",
    );
  }
}
function accountChanged(error: unknown) {
  return (
    error instanceof ChangedAccount ||
    (error instanceof Error &&
      "code" in error &&
      error.code === "wrong_account")
  );
}

const disconnected =
  "The connection changed. Check the result and confirm again if needed.";
type Connection = Pick<ScreenProps, "command" | "session">;
type Choices = { scope: MakePublicScope; includeWorkLogs: boolean };
const initial: Choices = { scope: "thread_only", includeWorkLogs: true };
type Attempt = {
  signal?: AbortSignal;
  run: (signal?: AbortSignal) => Promise<unknown>;
  complete: () => Promise<void>;
};

export function checkPublication(signal?: AbortSignal) {
  if (signal && (signal.aborted || navigator.onLine === false))
    throw Error(disconnected);
}

/** A reconnect may refresh the preview. It must never carry over a tap to
 * prepare, push, upload, or submit. Capture the reviewed inputs at the tap. */
export function useConfirmedPublication(
  p: Connection,
  target: string | undefined,
) {
  const tablet = isIPad() && target !== undefined;
  const online = useTabletOnline(tablet);
  const active = useRef<AbortController | null>(null);
  const { expectedWorkspaceId, expectedMemberId } = account(p.session);
  // An access recheck can remount the frame. Keep only the visible choices
  // in this account's in-memory cache. Confirmation itself never survives.
  const client = useQueryClient();
  const choiceKey = useMemo(
    () => [
      "tablet-publication-choice",
      expectedWorkspaceId,
      expectedMemberId,
      target,
    ],
    [target, expectedWorkspaceId, expectedMemberId],
  );
  const [opened] = useState(choiceKey);
  const changedTarget =
    tablet &&
    (opened[1] !== expectedWorkspaceId ||
      opened[2] !== expectedMemberId ||
      opened[3] !== target);
  const [local, setLocal] = useState(() => ({
    key: choiceKey,
    value: (tablet && client.getQueryData<Choices>(choiceKey)) || initial,
  }));
  const choices = local.key === choiceKey ? local.value : initial;
  function change(patch: Partial<Choices>) {
    const value = { ...choices, ...patch };
    setLocal({ key: choiceKey, value });
    if (tablet) client.setQueryData(choiceKey, value);
  }
  function forget() {
    if (tablet) client.removeQueries({ queryKey: choiceKey, exact: true });
  }
  useLayoutEffect(() => {
    if (!tablet) return;
    function interrupt() {
      active.current?.abort();
    }
    const events = ["offline", "online", "pagehide", "work-system:reconnected"];
    for (const event of events) window.addEventListener(event, interrupt);
    return () => {
      interrupt();
      for (const event of events) window.removeEventListener(event, interrupt);
    };
  }, [tablet, choiceKey]);
  async function verify(signal: AbortSignal) {
    checkPublication(signal);
    if (changedTarget) throw new ChangedAccount();
    const current = await p.command(accountCommands.getSession, {}, signal);
    checkPublication(signal);
    if (
      !current.member.active ||
      current.workspace.id !== expectedWorkspaceId ||
      current.member.id !== expectedMemberId
    )
      throw new ChangedAccount();
  }
  const mutation = useMutation({
    ...(tablet && { networkMode: "always" as const, retry: false }),
    mutationFn: async ({ signal, run }: Attempt) => {
      if (signal) await verify(signal);
      return run(signal);
    },
    onSuccess: async (_, attempt) => {
      if (!attempt.signal?.aborted) {
        forget();
        await attempt.complete();
      }
    },
    onError: (error) => {
      if (tablet && accountChanged(error)) forget();
    },
    onSettled: () => {
      active.current = null;
    },
  });
  const stale = tablet && (changedTarget || accountChanged(mutation.error));
  // Only reread the preview. Never pass a previous attempt to this action.
  async function reopen(refresh: (signal: AbortSignal) => Promise<unknown>) {
    if (!stale || active.current || !online) return;
    const controller = new AbortController();
    active.current = controller;
    try {
      await verify(controller.signal);
      await refresh(controller.signal);
      checkPublication(controller.signal);
      setLocal({ key: choiceKey, value: initial });
      mutation.reset();
    } finally {
      active.current = null;
    }
  }
  function confirm(run: Attempt["run"], complete: Attempt["complete"]) {
    if (
      stale ||
      active.current ||
      !online ||
      (tablet && navigator.onLine === false)
    )
      return;
    const controller = new AbortController();
    active.current = controller;
    mutation.mutate({
      signal: tablet ? controller.signal : undefined,
      run,
      complete,
    });
  }
  return {
    confirm,
    stale,
    reopen,
    forget,
    ...choices,
    setScope: (scope: MakePublicScope) => change({ scope }),
    setIncludeWorkLogs: (includeWorkLogs: boolean) =>
      change({ includeWorkLogs }),
    pending: mutation.isPending,
    busy: () => !!active.current,
    offline: !online,
    error: !online
      ? "Reconnect and confirm again to publish."
      : mutation.variables?.signal?.aborted && !mutation.isPending
        ? disconnected
        : mutation.error?.message,
  };
}
