import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import {
  WorkLogContextEntry,
  type WorkLogContextSent,
} from "@work-system/ui/patterns/agent/work-log-context";
import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ScreenProps } from "../../feature";
import { workspaceOrigin } from "../../registered-workspaces";
import { LocalCommandError, localCommand } from "../local/client";
import {
  assembledContext,
  checkedContext,
  denied,
  type RunRecord,
  type RunSnapshot,
  sourceCount,
} from "./agent-run-context";
import { subscribeConversationInvalidation } from "./data";

export type ContextReader = RefObject<AbortController | null>;

type Props = {
  p: Pick<ScreenProps, "navigate" | "session" | "focused">;
  run: RunSnapshot;
  row: RunRecord;
  reader: ContextReader;
  visible: boolean;
  owner?: { memberId: string; connectionId: string; channelId: string };
  elsewhere?: string;
};

function canReadNow() {
  return (
    !!window.workSystemLocal &&
    document.visibilityState === "visible" &&
    document.hasFocus() &&
    navigator.onLine !== false
  );
}

/** Keep private results inside the mounted entry, outside both journal queries. */
export function AgentRunContext({
  p,
  run,
  row,
  reader,
  visible,
  owner,
  elsewhere,
}: Props) {
  const { session } = p;
  const { entry, contextReceipt: receipt } = row;
  const completed = run.state === "completed";
  const assembled =
    entry.kind === "context" && entry.method === assembledContext;
  const offline = entry.kind === "context" && entry.detail.offline;
  const available =
    assembled &&
    !offline &&
    completed &&
    run.logsVisible &&
    session.member.active &&
    owner?.memberId === session.member.id &&
    !!owner.connectionId &&
    !!owner.channelId &&
    receipt?.state === "available";
  const enabled = available && visible && p.focused !== false;
  const bridge =
    typeof window === "undefined" ? undefined : window.workSystemLocal;
  const origin = typeof window === "undefined" ? undefined : workspaceOrigin();
  const [sent, setSent] = useState<WorkLogContextSent>();
  const active = useRef<AbortController | null>(null);
  const hide = useCallback(() => {
    if (active.current) active.current.abort();
    else setSent(undefined);
  }, []);
  // AgentReply keeps the work log mounted while closed. A late response
  // must not survive even a close/reopen of the same run and frame.
  useLayoutEffect(
    () => hide,
    [
      hide,
      enabled,
      session,
      bridge,
      origin,
      reader,
      owner?.connectionId,
      owner?.channelId,
      run.threadId,
      run.answerId,
      run.runId,
      row.cursor,
      entry.seq,
      entry.revision,
      entry.itemId,
      entry.at,
    ],
  );

  async function show() {
    if (!enabled || !owner || (active.current && sent?.state === "checking"))
      return;
    reader.current?.abort();
    const request = new AbortController();
    const { signal } = request;
    active.current = reader.current = request;
    const cancel = () => request.abort();
    signal.addEventListener(
      "abort",
      () => {
        if (reader.current === request) reader.current = null;
        if (active.current === request) {
          active.current = null;
          setSent(undefined);
        }
      },
      { once: true },
    );
    const current = () =>
      !signal.aborted &&
      canReadNow() &&
      bridge === window.workSystemLocal &&
      origin === workspaceOrigin();
    if (!current()) return cancel();
    for (const name of [
      "blur",
      "offline",
      "pagehide",
      "work-system:reconnected",
      "work-system:unauthenticated",
    ])
      window.addEventListener(name, cancel, { signal });
    document.addEventListener("visibilitychange", cancel, { signal });

    // Source IDs are not available before the proof. Hold only changed IDs
    // until that proof arrives, then keep the delivered set for this view.
    let sources: Set<string> | undefined;
    const changes = new Set<string>();
    const unsubscribe = subscribeConversationInvalidation(
      session,
      ({ type, threadId, memberId, channelId }) => {
        if (
          memberId &&
          memberId !== session.member.id &&
          (type === "rdb.memberChanged" || type === "member.updated")
        )
          return;
        if (
          threadId &&
          threadId !== run.threadId &&
          threadId !== run.answerId
        ) {
          if (!sources) changes.add(threadId);
          if (!sources?.has(threadId)) return;
        }
        if (
          (type === "context.channelUpdated" || type === "channel.updated") &&
          channelId &&
          channelId !== owner.channelId
        )
          return;
        cancel();
      },
    );
    if (signal.aborted) {
      unsubscribe();
      setSent({ state: "error" });
      return;
    }
    signal.addEventListener("abort", unsubscribe, { once: true });

    setSent({ state: "checking" });
    const { threadId, answerId } = run;
    try {
      const result = await localCommand(
        "local.agent.getRun",
        {
          threadId,
          answerId,
          after: 0,
          limit: 1,
          includeContext: true,
          expectedMemberId: session.member.id,
          expectedWorkspaceId: session.workspace.id,
        },
        signal,
      );
      if (!current()) return cancel();
      const checked = checkedContext(result, run, row, (id) => {
        if (!current() || !sources?.has(id)) return cancel();
        cancel();
        p.navigate({ kind: "thread", id });
      });
      sources = checked.ids ?? new Set();
      for (const id of changes) if (sources?.has(id)) return cancel();
      changes.clear();
      setSent(checked.sent);
    } catch (error) {
      if (!current()) return cancel();
      changes.clear();
      sources = new Set();
      setSent(
        error instanceof LocalCommandError &&
          [
            "wrong_account",
            "not_found",
            "forbidden",
            "unauthenticated",
            "invalid_input",
          ].includes(error.code)
          ? denied
          : { state: "error" },
      );
    }
  }

  if (entry.kind !== "context") return null;
  const { characters, eventCount, coveredAt } = entry.detail;
  let status: WorkLogContextSent | undefined;
  if (offline) status = { state: "unavailable" };
  else if (assembled && completed && elsewhere)
    status = { state: "elsewhere", device: elsewhere };
  else if (available) status = enabled && sent ? sent : { state: "available" };
  else if (receipt && receipt.state !== "pending")
    status = { state: "unavailable" };
  return (
    <WorkLogContextEntry
      characters={characters}
      offline={offline}
      eventCount={eventCount}
      channelContextUpdatedAt={
        coveredAt ? formatExactDateTime(coveredAt) : undefined
      }
      delivery={receipt?.mode}
      parts={receipt?.parts}
      sharedOriginals={receipt?.sharedOriginals?.included}
      leftOut={receipt?.leftOutCount}
      sourceCount={sourceCount(row)}
      sent={status}
      textMissing={assembled && completed && !receipt && !!owner}
      onShowSent={show}
      onExpand={() => reader.current?.abort()}
      onHideSent={hide}
    />
  );
}
