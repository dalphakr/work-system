import { useQuery } from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import type { ReactNode } from "react";
import type { ScreenProps } from "../../feature";
import { LocationLink } from "../../location-link";
import type { FileActivity } from "./channel-feed";
import { key } from "./data";

export function FileActivityThread({
  p,
  activity,
  render,
}: {
  p: ScreenProps;
  activity: FileActivity;
  render: (post: ConversationThread, writable: boolean) => ReactNode;
}) {
  const { threadId, fileChannelId } = activity;
  const post = useQuery({
    queryKey: [...key(p), "thread", threadId],
    queryFn: ({ signal }) => p.command(c.getThread, { threadId }, signal),
  });
  const channel = useQuery({
    queryKey: [...key(p), "channel", fileChannelId],
    queryFn: ({ signal }) =>
      p.command(c.getChannel, { channelId: fileChannelId }, signal),
  });
  const row = post.data?.thread;
  if (
    !row ||
    post.error ||
    channel.error ||
    row.channelId !== fileChannelId ||
    row.deletedAt ||
    row.isPrivate
  )
    return null;
  return render(
    row,
    !!channel.data?.joined && !!channel.data.canPost && !channel.data.archived,
  );
}
export function FileActivityLink({ activity }: { activity: FileActivity }) {
  return (
    <LocationLink
      element="thread"
      location={{
        kind: "thread",
        id: activity.threadId,
        title: activity.firstLine,
      }}
      className="block truncate px-4 py-1 text-sm text-muted-foreground hover:underline focus-visible:outline"
    >
      {activity.authorName} posted a thread in {activity.path}:{" "}
      {activity.firstLine}
    </LocationLink>
  );
}
