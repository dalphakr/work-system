import { useInfiniteQuery } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { useEffect, useRef } from "react";
import { z } from "zod";
import type { ScreenLocation, ScreenProps } from "../../feature";
import { locationUrl } from "../../location-link";
import { key as conversationKey } from "../conversations/data";
import { Timeline } from "../conversations/timeline";

const destination = z.object({
  parentId: z.string().min(1).max(200),
  replyId: z.string().min(1).max(200),
});

export function searchReplyLocation(
  parentId: string,
  replyId: string,
): ScreenLocation {
  return {
    kind: "search-reply",
    id: JSON.stringify({ parentId, replyId }),
    title: "Thread",
  };
}

export function SearchReplyScreen(access: ScreenProps) {
  try {
    const result = destination.safeParse(
      JSON.parse(access.location.id ?? "null"),
    );
    if (result.success) return <RevealReply access={access} {...result.data} />;
  } catch {
    // A bad deep link is not a thread destination.
  }
  return (
    <p className="p-4 text-sm text-muted-foreground">
      This page doesn't exist or you don't have access.
    </p>
  );
}

function RevealReply({
  access,
  parentId,
  replyId,
}: {
  access: ScreenProps;
  parentId: string;
  replyId: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const replies = useInfiniteQuery({
    queryKey: [...conversationKey(access), "list", true, parentId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      access.command(
        conversationCommands.listReplies,
        { threadId: parentId, before: pageParam },
        signal,
      ),
    getNextPageParam: (page) => page.nextBefore ?? undefined,
  });
  const found = Boolean(
    replies.data?.pages.some((page) =>
      page.threads.some((reply) => reply.id === replyId),
    ),
  );
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } =
    replies;
  useEffect(() => {
    if (!found && hasNextPage && !isFetching && !isFetchNextPageError)
      void fetchNextPage();
  }, [fetchNextPage, found, hasNextPage, isFetchNextPageError, isFetching]);

  useEffect(() => {
    const view = container.current;
    if (!found || !view || done.current) return;
    const href = locationUrl({ kind: "thread", id: replyId }).href;
    const reveal = () => {
      const link = Array.from(
        view.querySelectorAll<HTMLAnchorElement>("a[href]"),
      ).find((a) => a.href === href);
      const row = link?.closest<HTMLElement>("[data-slot=thread-row]");
      if (!row || done.current) return false;
      done.current = true;
      row.scrollIntoView({ block: "center" });
      link?.focus({ preventScroll: true });
      row.animate?.(
        [
          { backgroundColor: "var(--muted)" },
          { backgroundColor: "transparent" },
        ],
        { duration: 1_800 },
      );
      return true;
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (reveal()) observer.disconnect();
      });
    };
    const observer = new MutationObserver(schedule);
    observer.observe(view, { subtree: true, childList: true });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [found, replyId]);

  return (
    <div className="contents" ref={container}>
      <Timeline {...access} location={{ kind: "thread", id: parentId }} />
    </div>
  );
}
