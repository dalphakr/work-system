import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { CommandInput, CommandOutput, Workspace } from "./api";

type Page = CommandOutput<typeof c.listReplies>;
type Position = Pick<
  CommandInput<typeof c.listReplies>,
  "before" | "after" | "around"
>;

/**
 * Keep the route's parent as the read and write destination. Only the
 * first page is anchored to the child. Older servers ignore around and
 * return the latest page without nextAfter; those need a backward seek.
 * TanStack stores the newest page first, as it does for channel posts.
 */
export function replyPages(
  api: Pick<Workspace, "call">,
  threadId: string,
  target?: string | null,
  limit = 40,
) {
  const start: Position =
    target && target !== threadId ? { around: { threadId: target } } : {};
  return {
    queryKey: ["chat", c.listReplies.name, threadId, start, limit] as const,
    initialPageParam: start,
    queryFn: async ({
      pageParam,
      signal,
    }: {
      pageParam: Position;
      signal: AbortSignal;
    }) => {
      const read = (position: Position) =>
        api.call(c.listReplies, { threadId, limit, ...position }, signal);
      try {
        return await read(pageParam);
      } catch (error) {
        // A link may outlive the reply. Ask for the ordinary page under
        // the same access checks. Never retry an authorization failure.
        if (
          pageParam.around &&
          !signal.aborted &&
          error &&
          typeof error === "object" &&
          "status" in error &&
          error.status === 404
        ) {
          return read({});
        }
        throw error;
      }
    },
    getNextPageParam(
      page: Page,
      _pages: Page[],
      position: Position,
    ): Position | undefined {
      // When the last replies disappear during a refresh, preserve the
      // boundary item. An exclusive before cursor would otherwise skip it.
      if (position.after && !page.threads.length)
        return { around: { threadId: position.after } };
      return page.nextBefore ? { before: page.nextBefore } : undefined;
    },
    getPreviousPageParam(page: Page): Position | undefined {
      return page.nextAfter ? { after: page.nextAfter } : undefined;
    },
  };
}

export function visibleReplies(pages: readonly Page[] | undefined) {
  const unique = new Map<string, Page["threads"][number]>();
  for (const page of pages?.slice().reverse() ?? []) {
    for (const row of page.threads) {
      if (!row.isPrivate) unique.set(row.id, row);
    }
  }
  return [...unique.values()];
}
