import { HistoryIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Channel, Thread } from "./api";
import {
  earlierSource,
  emptyEarlier,
  type SummaryPart,
  type ThreadSummary,
} from "./context-summary";
import { EmptyList } from "./foundation-list";

const sourceTime = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});
const fullTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function ContextByline({
  post,
  people,
}: {
  post: Pick<
    Thread,
    | "authorId"
    | "authorAgent"
    | "authorCloudAgent"
    | "githubAuthor"
    | "createdAt"
  >;
  people: ReadonlyMap<string, { name: string }>;
}) {
  const author =
    post.authorAgent ||
    post.githubAuthor?.login ||
    (!post.authorCloudAgent &&
      post.authorId &&
      people.get(post.authorId)?.name);
  const created = Date.parse(post.createdAt);
  const timed = Number.isFinite(created);
  if (!author && !timed) return null;
  return (
    <header className="ctx-written-meta">
      {author && <b>{author}</b>}
      {timed && (
        <time dateTime={post.createdAt}>
          <span aria-hidden>{sourceTime.format(created)}</span>
          <span className="f-sr">{fullTime.format(created)}</span>
        </time>
      )}
    </header>
  );
}

export function ContextReadout({
  thread,
  channel,
  part,
  data,
  asWritten,
  openChannel,
  status,
  children,
}: {
  thread: Pick<Thread, "channelId" | "parentThreadId">;
  channel: Pick<Channel, "id" | "type" | "name">;
  part: SummaryPart;
  data: ThreadSummary | undefined;
  asWritten: boolean;
  openChannel: (id: string) => void;
  status: ReactNode;
  children: ReactNode;
}) {
  const source = part === "preceding" && earlierSource(thread, channel);
  return (
    <>
      <div className="ctx-status">
        {source && (
          <p className="ctx-line">
            Built from{" "}
            <button
              type="button"
              className="ctx-src"
              onClick={() => openChannel(source.id)}
            >
              {source.label}
            </button>
          </p>
        )}
        {asWritten && (
          <p className="ctx-line">Sent as written. No summary yet.</p>
        )}
        {status}
      </div>
      {part === "preceding" && emptyEarlier(data) ? (
        <div className="ctx-zero">
          <EmptyList icon={HistoryIcon} title="No earlier messages" />
        </div>
      ) : (
        children
      )}
    </>
  );
}
