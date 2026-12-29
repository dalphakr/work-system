import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  messageOf,
  RequestError,
  refreshChat,
  type Thread,
  unavailable,
} from "./api";
import type { Draft } from "./drafts";
import {
  beginEdit,
  type EditState,
  editableTarget,
  editDecision,
  editScrollOffset,
  endEdit,
} from "./message-edit-state";
import { readableBranch } from "./private-threads";
import { useApp, useRead } from "./workspace";

export type MessageEdits = ReturnType<typeof useMessageEdits>;

// Owned by the keyed timeline. Sheet and native commands receive its
// callback, so neither needs to look up a global composer or change routes.
export function useMessageEdits(
  viewport: RefObject<HTMLDivElement | null>,
  writable: boolean,
  current: (id: string) => Thread | undefined,
  onlyVisibleRoot?: string,
) {
  const { me } = useApp();
  const [state, set] = useState<EditState<Thread>>({ drafts: [] });
  const { active, saved } = state;
  // A page boundary can move during refresh. Missing rows are checked by
  // the editor's own scoped detail read. Explicit revocations take priority.
  const allowed = !state.drafts.length
    ? state.drafts
    : state.drafts.filter((base) => {
        const row = current(base.id);
        return (
          writable &&
          (!onlyVisibleRoot || onlyVisibleRoot === base.id) &&
          (!row ||
            (row.subChannel?.canPost !== false &&
              editableTarget(base, row, me.member.id)))
        );
      });
  const editing = allowed.some((row) => row.id === active) ? active : undefined;
  const target = editing ?? saved;
  useLayoutEffect(() => {
    if (allowed.length !== state.drafts.length)
      set({ drafts: allowed, active: editing });
  }, [allowed, state, editing]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => {
      set((old) => (old.saved === saved ? { drafts: old.drafts } : old));
    }, 2600);
    return () => clearTimeout(timer);
  }, [saved]);

  useLayoutEffect(() => {
    const port = viewport.current;
    if (!port || !target) return;
    const selector = `article[data-post="${CSS.escape(target)}"]`;
    const row = port.querySelector<HTMLElement>(selector);
    if (!row) return;
    const tabs = row.closest(".m-thread-panel")
      ? port.querySelector<HTMLElement>(".m-line-tabs")
      : null;
    function reveal() {
      if (!port || !row?.isConnected || !row.offsetHeight) return;
      const bounds = port.getBoundingClientRect();
      const top =
        bounds.top +
        (tabs && getComputedStyle(tabs).position === "sticky"
          ? tabs.offsetHeight
          : 0);
      const delta = editScrollOffset(
        row.getBoundingClientRect(),
        top,
        bounds.bottom,
      );
      if (Math.abs(delta) >= 0.5) port.scrollTop += delta;
    }
    reveal();
    if (
      saved &&
      !document.querySelector("dialog[open]") &&
      document.documentElement.dataset.input === "keyboard"
    )
      row.focus({ preventScroll: true });
    // Keep ordinary touch scrolling intact. React only to layout changes,
    // including keyboard transitions, growing messages and incoming media.
    const resize = new ResizeObserver(reveal);
    resize.observe(port);
    resize.observe(row);
    if (tabs) resize.observe(tabs);
    if (port.firstElementChild) resize.observe(port.firstElementChild);
    return () => resize.disconnect();
  }, [viewport, state, target, saved]);

  return {
    drafts: allowed,
    editing,
    saved,
    begin: (post: Thread) => set((old) => beginEdit(old, post)),
    pause: () => set((old) => (old.active ? { drafts: old.drafts } : old)),
    finish: (post: Thread, success: boolean) =>
      set((old) => endEdit(old, post, success)),
  };
}

// A scoped detail subscription follows visibility changes even when new
// messages push an older target out of the current page of results.
export function useEditSave(
  initial: Thread,
  done: (result: Thread) => void,
  cancel: () => void,
) {
  const { api, me } = useApp();
  const cache = useQueryClient();
  const detail = useRead(c.getThread, { threadId: initial.id });
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, fail] = useState<string>();
  const member = me.member.id;
  const revoked =
    unavailable(detail.error) ||
    (detail.data &&
      (!editableTarget(initial, detail.data.thread, member) ||
        !readableBranch(detail.data, member)));

  useLayoutEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    if (revoked) cancel();
  }, [revoked, cancel]);

  async function save(body: string, file_mentions: Draft["mentions"]) {
    if (revoked || request.current || api.lifetime.signal.aborted) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setPending(true);
    fail(undefined);
    const threadId = initial.id;
    try {
      const latest = await api.call(c.getThread, { threadId }, signal);
      if (signal.aborted || api.lifetime.signal.aborted) return;
      const { thread } = latest;
      if (
        !editableTarget(initial, thread, member) ||
        !readableBranch(latest, member)
      ) {
        cancel();
        void refreshChat(cache);
        return;
      }
      const change = { body, file_mentions };
      const decision = editDecision(initial, thread, change);
      if (decision === "conflict") {
        fail(
          "This message changed. Copy your changes and reopen it to edit the latest version.",
        );
        void refreshChat(cache);
        return;
      }
      const result =
        decision === "saved"
          ? thread
          : await api.call(
              c.editThread,
              {
                threadId,
                ...change,
                expectedPost: {
                  isPrivate: thread.isPrivate,
                  body: thread.body,
                },
              },
              signal,
            );
      if (signal.aborted || api.lifetime.signal.aborted) return;
      void refreshChat(cache);
      done(result);
    } catch (reason) {
      if (signal.aborted || api.lifetime.signal.aborted) return;
      if (unavailable(reason)) {
        cancel();
        void refreshChat(cache);
      } else {
        fail(
          reason instanceof RequestError &&
            (reason.status > 0 || reason.code === "invalid_input")
            ? messageOf(reason)
            : "Can't reach the server.",
        );
      }
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  }
  return { pending, error, save, revoked, detail };
}
