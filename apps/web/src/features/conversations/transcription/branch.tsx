import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { postCount } from "@work-system/ui/patterns/transcription/format";
import { ChevronDown, ChevronRight, LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ScreenProps } from "../../../feature";
import { key } from "../data";
import { useMeetingReader } from "./reader";

export type BranchPart = {
  continued?: boolean;
  nested?: boolean;
  last?: boolean;
  gapMinutes?: number;
};
export function meetingOrder(rows: ConversationThread[]) {
  return rows
    .slice()
    .sort(
      (a, b) =>
        (a.transcription?.turn?.startMs ?? Infinity) -
        (b.transcription?.turn?.startMs ?? Infinity),
    );
}

export function topicCount(rows: ConversationThread[]) {
  return rows.reduce(
    (count, row) => count + (row.transcription?.turn ? row.replyCount : 0),
    0,
  );
}

export function TopicLabel({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex h-11 items-center justify-center">
      <span aria-hidden className="absolute inset-x-0 top-1/2 h-px bg-border" />
      {children}
    </div>
  );
}
export function LaterReplies() {
  return (
    <TopicLabel>
      <span className="relative rounded-lg border border-input bg-background px-2.5 py-1 text-xs font-medium">
        Later replies
      </span>
    </TopicLabel>
  );
}

export function TopicBranch({
  p,
  head,
  number,
  render,
}: {
  p: ScreenProps;
  head: ConversationThread;
  number: number;
  render: (row: ConversationThread, part: BranchPart) => ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [privateOpen, setPrivateOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const reader = useMeetingReader();
  const target = reader?.jump;
  const targetId = target?.threadId ?? p.location.replyId;
  const opening = head.transcription?.turn;
  const query = useInfiniteQuery({
    queryKey: [...key(p), "transcript-branch", head.id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      p.command(
        conversationCommands.listReplies,
        { threadId: head.id, before: pageParam, limit: 100 },
        signal,
      ),
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    enabled: !!opening && head.replyCount > 0 && !collapsed,
    retry: false,
    gcTime: 0,
  });
  const publicRows = meetingOrder(
    query.data?.pages
      .slice()
      .reverse()
      .flatMap((page) => page.threads) ?? [],
  );
  const direct = publicRows.filter(
    (row) => head.isPrivate || privateOpen || !row.isPrivate,
  );
  const privateCount = publicRows.filter(
    (row) => !head.isPrivate && row.isPrivate,
  ).length;
  const ownsTarget =
    target?.topic === opening?.topic ||
    targetId === head.id ||
    publicRows.some((row) => row.id === targetId);
  const shown =
    ownsTarget &&
    !!targetId &&
    (targetId === head.id || direct.some((row) => row.id === targetId));
  const { isFetching, hasNextPage, fetchNextPage, isError } = query;
  useEffect(() => {
    if (!targetId || !ownsTarget || (target && target.topic !== opening?.topic))
      return;
    setCollapsed(false);
    if (!shown && hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [
    targetId,
    target,
    opening?.topic,
    ownsTarget,
    shown,
    hasNextPage,
    isFetching,
    isError,
    fetchNextPage,
  ]);
  useEffect(() => {
    if (
      collapsed ||
      !shown ||
      !targetId ||
      (target && target.topic !== opening?.topic)
    )
      return;
    let entry: HTMLElement | null = null;
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => {
      const row = container.current?.querySelector<HTMLElement>(
        `[data-thread-row-focus="${CSS.escape(targetId)}"]`,
      );
      if (!row) return;
      entry = row.closest<HTMLElement>("[data-transcript-entry]") ?? row;
      entry.scrollIntoView({
        block: "center",
        behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
          .matches
          ? "instant"
          : "smooth",
      });
      row.focus({ preventScroll: true });
      entry.setAttribute("data-transcript-highlight", "");
      timer = window.setTimeout(
        () => entry?.removeAttribute("data-transcript-highlight"),
        1400,
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      entry?.removeAttribute("data-transcript-highlight");
    };
  }, [targetId, shown, target, opening?.topic, collapsed]);
  function renderEntry(row: ConversationThread, part: BranchPart) {
    return (
      <div
        key={row.id}
        data-transcript-entry={row.id}
        className="transition-colors duration-600 motion-reduce:transition-none data-[transcript-highlight]:bg-foreground/5 data-[transcript-highlight]:transition-none dark:data-[transcript-highlight]:bg-foreground/9"
      >
        {render(row, part)}
      </div>
    );
  }
  const count = 1 + head.replyCount;
  let previous = opening?.startMs ?? 0;
  return (
    <div ref={container} data-transcript-topic={opening?.topic}>
      <TopicLabel>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={`${opening?.topicTitle ?? `Topic ${number}`}, ${postCount(count)}`}
          onClick={() => setCollapsed(!collapsed)}
          className="relative inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-input bg-background pr-2 pl-2.5 text-xs font-medium hover:bg-muted"
        >
          <span className="truncate">
            {opening?.topicTitle ?? `Topic ${number}`}
          </span>{" "}
          <span className="shrink-0 text-muted-foreground">{count}</span>
          {collapsed ? (
            <ChevronRight className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronDown className="size-3.5 text-muted-foreground" />
          )}
        </button>
      </TopicLabel>
      {!collapsed && (
        <>
          {renderEntry(head, { continued: !query.error && direct.length > 0 })}
          {query.isPending && head.replyCount > 0 && (
            <LoaderCircle
              className="mx-auto size-4 animate-spin"
              aria-label="Loading replies"
            />
          )}
          {query.error ? (
            <div role="alert" className="px-6 text-sm text-destructive">
              Couldn't load replies.{" "}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void query.refetch()}
              >
                Try again
              </Button>
            </div>
          ) : (
            <>
              {query.hasNextPage && (
                <Button
                  className="ml-12"
                  variant="ghost"
                  size="sm"
                  disabled={query.isFetching}
                  onClick={() => void query.fetchNextPage()}
                >
                  Load earlier replies
                </Button>
              )}
              {privateCount > 0 && (
                <Button
                  className="ml-12"
                  variant="ghost"
                  size="sm"
                  aria-expanded={privateOpen}
                  onClick={() => setPrivateOpen(!privateOpen)}
                >
                  {privateCount} private{" "}
                  {privateCount === 1 ? "thread" : "threads"}
                </Button>
              )}
              {direct.map((row, i) => {
                const at = row.transcription?.turn?.startMs;
                const gap = at === undefined ? 0 : at - previous;
                if (at !== undefined) previous = at;
                return renderEntry(row, {
                  nested: true,
                  last: i === direct.length - 1,
                  gapMinutes:
                    gap > 300000 ? Math.floor(gap / 60000) : undefined,
                });
              })}
            </>
          )}
        </>
      )}
    </div>
  );
}

export function TurnGap({
  minutes,
  size,
}: {
  minutes: number;
  size: ThreadSize;
}) {
  return (
    <div
      data-slot="transcript-turn-gap"
      className={cn(
        "flex h-7 items-center gap-1 text-xs text-muted-foreground",
        threadPaddingX[size],
      )}
    >
      <span
        aria-hidden
        className={cn(
          "relative shrink-0 self-stretch",
          size === "floating" ? "w-6" : "w-8",
        )}
      >
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border" />
      </span>
      {minutes} min later
    </div>
  );
}
