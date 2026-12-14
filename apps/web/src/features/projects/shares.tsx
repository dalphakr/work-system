import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { ThreadRowSkeletons } from "@work-system/ui/patterns/feed/thread-row-skeletons";
import { PullShareVisibility } from "@work-system/ui/patterns/pr/share-visibility";
import { useState } from "react";
import type { ScreenProps } from "../../feature";
import { LoadErrorLine } from "../../load-error";
import { useChannels } from "../conversations/data";
import { ShareThread } from "../conversations/share";
import { ShareRows } from "../conversations/share-rows";
import { useData } from "./data";

export function PullShares({
  p,
  post,
}: {
  p: ScreenProps;
  post: ConversationThread;
  name: (id: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const shares = useData(p, c.listShares, { threadId: post.id });
  const channels = useChannels(p);
  const channel = channels.isSuccess
    ? channels.data.find((room) => room.id === post.channelId)
    : undefined;
  const size =
    p.placement === "split"
      ? "compact"
      : p.placement === "floating" || p.placement === "drawer"
        ? "floating"
        : "standard";
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      <Button className="mx-6" variant="outline" onClick={() => setOpen(true)}>
        Share pull request
      </Button>
      {shares.error ? (
        <LoadErrorLine
          className="px-4 text-destructive"
          message="Couldn't load shares."
          error={shares.error}
          onRetry={() => void shares.refetch()}
        />
      ) : shares.data ? (
        <>
          {shares.data.length > 0 && (
            <ShareRows p={p} size={size} post={post} rows={shares.data} />
          )}
          <PullShareVisibility
            total={post.shareCount}
            visible={shares.data.length}
          />
        </>
      ) : (
        <ThreadRowSkeletons size={size} count={3} />
      )}
      {open && (
        <ShareThread
          {...p}
          thread={post}
          variant="share"
          channel={channel ?? { name: "Conversation" }}
          close={() => setOpen(false)}
        />
      )}
    </section>
  );
}
