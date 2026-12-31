import { Item, ItemMedia } from "@work-system/ui/components/ui/item";
import { cn } from "@work-system/ui/lib/utils";
import { LockIcon, Trash2Icon } from "lucide-react";
import type * as React from "react";

import { ThreadBody } from "./thread-body";
import {
  ThreadAuthorName,
  ThreadAvatar,
  type ThreadPerson,
} from "./thread-parts";
import { ThreadTimestamp } from "./thread-timestamp";

export type SharedThreadCardProps =
  | {
      status: "available";
      author: ThreadPerson;
      /** True, or the local Agent's name for the avatar Tooltip (04 3-1). */
      withAgent?: boolean | string;
      /** Location of the original, such as `Project A > # 논의` or `Anna`. */
      location: string;
      timestamp: string;
      timestampTitle?: string;
      /** Rendered Markdown body of the original. The card shows its first three lines. */
      children: React.ReactNode;
      /** Opens the original thread. */
      onOpen?: () => void;
      className?: string;
    }
  | {
      /**
       * deleted: the original was deleted (01 T-44).
       * no-access: the viewer can't see the original (P-056). The card hides
       * its place, author, time, and body, and doesn't tell whether it was
       * deleted (01 D-36). The shared post and its replies stay.
       */
      status: "deleted" | "no-access";
      className?: string;
    };

const unavailableMessages = {
  deleted: "This thread was deleted.",
  "no-access": "You don't have access to the original thread.",
};

/**
 * The original of a shared thread, attached under the body of the shared
 * thread and in the composer of the share Dialog.
 */
export function SharedThreadCard(props: SharedThreadCardProps) {
  if (props.status !== "available") {
    return (
      <Item
        data-slot="shared-thread-card"
        data-status={props.status}
        variant="outline"
        className={cn("flex-nowrap gap-2", props.className)}
      >
        <ItemMedia>
          {props.status === "no-access" ? (
            <LockIcon aria-hidden className="size-4 text-muted-foreground" />
          ) : (
            <Trash2Icon aria-hidden className="size-4 text-muted-foreground" />
          )}
        </ItemMedia>
        <p className="text-paragraph-small text-muted-foreground">
          {unavailableMessages[props.status]}
        </p>
      </Item>
    );
  }

  const {
    author,
    withAgent,
    location,
    timestamp,
    timestampTitle,
    children,
    onOpen,
  } = props;

  return (
    <Item
      data-slot="shared-thread-card"
      data-status="available"
      variant="outline"
      className={cn(
        "flex-col flex-nowrap items-stretch gap-2 text-left",
        onOpen && "relative cursor-pointer hover:border-ring",
        props.className,
      )}
    >
      {onOpen && (
        <button
          type="button"
          aria-label={`Open original thread in ${location} by ${author.name}${author.isGitHub ? " (GitHub)" : ""}`}
          onClick={onOpen}
          className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      )}
      <div
        data-slot="shared-thread-card-header"
        className="flex min-w-0 items-center gap-2"
      >
        {/* The card uses the 24px avatar, the size of the floating layout. */}
        <ThreadAvatar person={author} size="floating" withAgent={withAgent} />
        <ThreadAuthorName
          person={author}
          className="text-paragraph-small font-semibold text-foreground"
        />
        <span className="truncate text-paragraph-small text-muted-foreground">
          {location}
        </span>
        {author.transcribed && (
          <span className="text-xs text-muted-foreground">Transcribed</span>
        )}
        <ThreadTimestamp
          label={timestamp}
          exact={timestampTitle}
          onOpen={onOpen}
          className={cn(
            "shrink-0 text-paragraph-small text-muted-foreground",
            onOpen && timestampTitle && "relative",
          )}
        />
      </div>
      <ThreadBody className="line-clamp-3">{children}</ThreadBody>
    </Item>
  );
}
