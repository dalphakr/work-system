import type { ConversationThread } from "@work-system/protocol/conversations";
import { projectCommands } from "@work-system/protocol/projects";
import { ReplyListEmpty } from "@work-system/ui/patterns/thread/reply-list";
import {
  postSeparators,
  type ThreadSize,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { type ReactNode, useState } from "react";
import type { ScreenProps } from "../../feature";
import { LocationLink } from "../../location-link";
import { createUuid } from "../../uuid";
import { useData } from "../projects/data";
import { threadTimestamp } from "../timestamps";
import { requestReplyFocus } from "./composer-focus";
import { threadLocation, useChannels, usePeople } from "./data";
import { postAuthor } from "./post-author";
import { PostedConversationBody } from "./posted-conversation-body";
import { PostedThreadActions } from "./posted-thread-actions";
import { type Selected, ThreadMenu } from "./thread-menu";
import { threadRowGutter, useThreadRowOpen } from "./thread-row-open";
import { TranscriptAction } from "./transcription/reader";

function ShareRowTarget({
  thread,
  children,
}: {
  thread: ConversationThread;
  children: ReactNode;
}) {
  const open = useThreadRowOpen(threadLocation(thread), true);
  return (
    <div className="relative" {...open}>
      {children}
    </div>
  );
}

export function ShareRows({
  p,
  post,
  rows,
  size,
}: {
  p: ScreenProps;
  post: ConversationThread;
  rows: ConversationThread[];
  size: ThreadSize;
}) {
  const channels = useChannels(p);
  const people = usePeople(p);
  const members = people.isSuccess ? people.data.members : undefined;
  const rooms = channels.isSuccess ? channels.data : [];
  const projects = useData(
    p,
    projectCommands.list,
    {},
    rooms.some(
      (room) => room.projectId && rows.some((row) => row.channelId === room.id),
    ),
  );
  const [selection, select] = useState<{
    id: string;
    operation: Selected["operation"];
  }>();
  const selected = rows.find((row) => row.id === selection?.id);
  const target = rooms.find((room) => room.id === selected?.channelId);
  if (!rows.length)
    return (
      <ReplyListEmpty>
        {post.shareCount
          ? "Shared in channels you can't view."
          : "Not shared yet"}
      </ReplyListEmpty>
    );
  return (
    <div className={postSeparators}>
      {rows.map((row) => {
        const channel = rooms.find((room) => room.id === row.channelId);
        const project = projects.isSuccess
          ? projects.data.projects.find(
              (item) => item.id === channel?.projectId,
            )
          : undefined;
        const location = !channel
          ? "Conversation"
          : channel.type === "project" || channel.type === "workspace"
            ? [project?.name, channel.folderPath, `# ${channel.name}`]
                .filter(Boolean)
                .join(" > ")
            : channel.name;
        const author = postAuthor(row, members, p.session.member);
        const destination = threadLocation(row);
        return (
          <ShareRowTarget key={row.id} thread={row}>
            <ThreadRow
              size={size}
              author={author}
              location={location}
              {...threadTimestamp(row, size)}
              afterTimestamp={
                row.transcription && <TranscriptAction row={row} />
              }
              openLink={
                <LocationLink
                  element="thread"
                  location={destination}
                  className={threadRowGutter}
                >
                  <span className="sr-only">
                    Open shared thread in {location} by {author.name}
                  </span>
                </LocationLink>
              }
              actions={
                <PostedThreadActions
                  thread={row}
                  members={members}
                  viewer={p.session.member}
                  reactions={row.reactions}
                  showLinks={!!channel?.projectId}
                  onAction={(operation) => {
                    if (operation === "reply") requestReplyFocus(row.id);
                    else if (operation === "react" || operation === "share") {
                      if (
                        channel &&
                        (operation === "share" || channel.canPost)
                      ) {
                        select({ id: row.id, operation });
                        return;
                      }
                    } else {
                      p.navigate(
                        {
                          ...destination,
                          kind: "thread",
                          issuesRequestId: createUuid(),
                        },
                        { element: "thread" },
                      );
                      return;
                    }
                    p.navigate(destination, { element: "thread" });
                  }}
                />
              }
            >
              <PostedConversationBody
                {...p}
                thread={row}
                stored={row}
                projectId={channel?.projectId}
                members={members}
                shareSourceKind={post.type === "pr" ? "pull-request" : "thread"}
              />
            </ThreadRow>
          </ShareRowTarget>
        );
      })}
      {selection && selected && target && (
        <ThreadMenu
          {...p}
          key={selected.id + selection.operation}
          channel={target}
          parentPrivate={false}
          selected={{ thread: selected, operation: selection.operation }}
          onClose={() => select(undefined)}
        />
      )}
    </div>
  );
}
