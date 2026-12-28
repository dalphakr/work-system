import { channelFeedItems } from "@work-system/protocol/channel-feed";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { listFileActivity } from "@work-system/protocol/file-activity";
import type { Channel, CommandInput, CommandOutput, Workspace } from "./api";

type Parent = Pick<Channel, "id" | "type" | "projectId" | "subChannelDisplay">;
type Threads = CommandOutput<typeof c.listThreads>;
type Notices = CommandOutput<typeof listFileActivity>;
type Position = Pick<
  CommandInput<typeof c.listThreads>,
  "before" | "after" | "around"
> & {
  eventCursor?: boolean;
};
type FilePosition = Pick<
  CommandInput<typeof listFileActivity>,
  "before" | "after" | "around"
>;
type Read<T> = { pageParam: T; signal: AbortSignal };

/** C-24. The file activity endpoint is a separate, independently paged stream
 * for project events only. Show threads already includes the file posts. */
export function channelPages(
  api: Pick<Workspace, "call">,
  channel: Parent,
  start?: string | null,
  limit = 36,
) {
  const channelId = channel.id;
  const mode =
    channel.type === "project"
      ? (channel.subChannelDisplay ?? "events")
      : undefined;
  return {
    posts: {
      queryKey: [
        "chat",
        c.listThreads.name,
        channelId,
        mode,
        start,
        limit,
      ] as const,
      initialPageParam: (start ? { around: { at: start } } : {}) as Position,
      queryFn: ({ pageParam, signal }: Read<Position>) => {
        const input = pageParam.after ? { after: pageParam.after } : pageParam;
        return api.call(
          c.listThreads,
          { channelId, limit, subChannels: mode, ...input },
          signal,
        );
      },
      getNextPageParam(
        page: Threads,
        _pages: Threads[],
        param: Position,
      ): Position | undefined {
        // Refreshing after the newest items were deleted must start at the
        // original cursor. Event IDs and thread IDs are not interchangeable.
        if (param.after && !page.threads.length && !page.events?.length) {
          return {
            around: param.eventCursor
              ? { eventId: param.after }
              : { threadId: param.after },
          };
        }
        return page.nextBefore ? { before: page.nextBefore } : undefined;
      },
      getPreviousPageParam(page: Threads): Position | undefined {
        return page.nextAfter
          ? {
              after: page.nextAfter,
              eventCursor:
                page.events?.some((event) => event.id === page.nextAfter) ??
                false,
            }
          : undefined;
      },
    },
    files: {
      enabled: mode === "events" && !!channel.projectId,
      queryKey: [
        "chat",
        listFileActivity.name,
        channelId,
        start,
        limit,
      ] as const,
      initialPageParam: (start ? { around: start } : {}) as FilePosition,
      queryFn: ({ pageParam, signal }: Read<FilePosition>) =>
        api.call(listFileActivity, { channelId, limit, ...pageParam }, signal),
      getNextPageParam(
        page: Notices,
        _pages: Notices[],
        param: FilePosition,
      ): FilePosition | undefined {
        if (param.after && !page.items.length)
          return { around: param.after.postedAt };
        return page.nextBefore ? { before: page.nextBefore } : undefined;
      },
      getPreviousPageParam(page: Notices): FilePosition | undefined {
        return page.nextAfter ? { after: page.nextAfter } : undefined;
      },
    },
  };
}

type ChannelWindow<T> = {
  data?: { pages: readonly T[] };
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  isEnabled?: boolean;
  isError?: boolean;
};

/** Omit disabled or inaccessible file queries even when they have cached rows. */
export function channelItems(
  posts: ChannelWindow<Threads>,
  activity?: ChannelWindow<Notices>,
) {
  const files =
    activity?.isEnabled === false || activity?.isError ? undefined : activity;
  const pages = posts.data?.pages.slice().reverse() ?? [];
  return channelFeedItems(
    pages.flatMap((page) => page.threads.filter((post) => !post.isPrivate)),
    files?.data?.pages.flatMap((page) => page.items) ?? [],
    posts.hasNextPage,
    files?.hasNextPage ?? false,
    posts.hasPreviousPage,
    files?.hasPreviousPage ?? false,
    pages.flatMap((page) => page.events ?? []),
  );
}
