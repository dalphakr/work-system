import { useQuery } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import type { getEntity } from "@work-system/protocol/entities";
import { BotIcon, ChevronRightIcon, Table2Icon } from "lucide-react";
import { type CommandOutput, unavailable } from "../api";
import { visibleText } from "../composer-text";
import { readDiscussion } from "../discussion";
import type { Route } from "../navigation";
import { firstLine, postDate } from "../navigation";
import { PrivateBadge } from "../private-badge";
import { visibleTo } from "../private-threads";
import { useLargeReaderText } from "../reader-text";
import { Avatar } from "../ui";
import { useApp, usePeople, useRead } from "../workspace";
import { describeCount, linkedPreview, rowAddress } from "./read";
import { Properties, type useOpenRecord } from "./table";
import "./linked.css";

type Detail = CommandOutput<typeof getEntity>;
type EntityRoute = Extract<Route, { kind: "entity" }>;

function Discussions({ detail }: { detail: Detail }) {
  const ui = useApp();
  const { entity, threads } = detail;
  const data = {
    rdb: entity.rdb_id,
    schema: entity.key_schema,
    table: entity.key_table,
  };
  const target = { kind: "data" as const, data };
  const anchor = detail.row?.row_anchor;
  const channel = useQuery({
    queryKey: ["chat", "discussion", target],
    queryFn: async ({ signal }) => readDiscussion(ui.api, target, signal),
    enabled: !!anchor,
    gcTime: 0,
  });
  const channelId = channel.isSuccess ? channel.data.channelId : null;
  // Fetch bylines in one anchored page. The entity response alone decides
  // which threads belong here, including any outside that page.
  const posts = useRead(
    conversationCommands.listThreads,
    {
      channelId: channelId ?? "",
      row_anchor: anchor,
      limit: Math.min(100, threads.length),
    },
    !!channelId && !!anchor,
  );
  const directory = usePeople();
  if (
    unavailable(channel.error) ||
    unavailable(posts.error) ||
    (channel.isSuccess && !channelId)
  )
    return null;
  const byId = new Map(
    channelId && posts.isSuccess
      ? posts.data.threads.map((post) => [post.id, post])
      : [],
  );
  const visible = threads.filter(({ id }) => {
    const post = byId.get(id);
    if (post) return visibleTo(post, ui.me.member.id) && !post.deletedAt;
    return !posts.isSuccess || !!posts.data.nextBefore;
  });
  if (!visible.length) return null;
  return (
    <section className="dr-linked dr-discussions" aria-label="Discussions">
      <h2 className="dr-section">
        Discussions
        <small>{visible.length}</small>
      </h2>
      {visible.map(({ id, firstLine: excerpt }) => {
        const post = byId.get(id);
        const member =
          post?.authorId && directory.isSuccess
            ? directory.people.get(post.authorId)
            : undefined;
        const author =
          post?.authorAgent || post?.githubAuthor?.login || member?.name;
        return (
          <button
            className="dr-discussion"
            type="button"
            key={id}
            onClick={() => ui.go({ kind: "thread", id })}
          >
            <span className="dr-origin">
              # {data.schema}.{data.table} {post?.isPrivate && <PrivateBadge />}
            </span>
            {post && author && (
              <>
                {post.authorAgent ? (
                  <span className="f-avatar" aria-hidden>
                    <BotIcon size={20} strokeWidth={1.75} />
                  </span>
                ) : (
                  <Avatar
                    name={author}
                    size={40}
                    url={post.githubAuthor ? null : member?.avatar}
                  />
                )}
                <b>{author}</b>
                <time dateTime={post.createdAt}>
                  {postDate(post.createdAt)}
                </time>
              </>
            )}
            <span className="dr-excerpt">
              {firstLine(visibleText(excerpt, ui.api.origin))}
            </span>
          </button>
        );
      })}
    </section>
  );
}

export function LinkedRecords({
  detail,
  route,
  record,
}: {
  detail: Detail;
  route: EntityRoute;
  record: ReturnType<typeof useOpenRecord>;
}) {
  const ui = useApp();
  const large = useLargeReaderText();
  return (
    <>
      {ui.api.scopedDiscussions && !!detail.threads.length && (
        <Discussions detail={detail} />
      )}
      {detail.linked.map((link) => {
        const {
          table_name: table,
          schema_name: schema,
          row_count: count,
        } = link;
        const address = {
          kind: "table" as const,
          rdbId: route.rdbId,
          branch: route.branch,
          entityLink: {
            entity: detail.entity.name,
            entityId: detail.entity.id,
            key: route.key,
          },
          schema,
          table,
        };
        return (
          <section className="dr-linked" key={JSON.stringify([schema, table])}>
            <h2 className="dr-section">
              {table}
              <small>{describeCount(count, link.count_kind)}</small>
            </h2>
            {link.rows.map((item, i) => {
              const { title, summary, date } = linkedPreview(
                item,
                link.column_groups,
                large,
              );
              return (
                <button
                  className="dr-related"
                  data-dated={date ? "" : undefined}
                  aria-label={[title, summary, date]
                    .filter(Boolean)
                    .join(" · ")}
                  type="button"
                  key={i}
                  onClick={() => {
                    const key = rowAddress(item);
                    if (key) ui.go({ ...address, row: key });
                    else
                      ui.show(table, <Properties row={item} record={record} />);
                  }}
                >
                  <span>{title}</span>
                  {summary && (
                    <small>
                      {summary}
                      {date && <time dateTime={date}>{date}</time>}
                    </small>
                  )}
                  {date && (
                    <ChevronRightIcon
                      size={32}
                      strokeWidth={1.75}
                      aria-hidden
                    />
                  )}
                </button>
              );
            })}
            <button
              type="button"
              className="dr-show-all"
              onClick={() => ui.go(address)}
            >
              <Table2Icon size={20} strokeWidth={1.75} aria-hidden />
              <span>
                Show all{" "}
                {link.count_kind === "exact"
                  ? `${count.toLocaleString("en-US")} `
                  : ""}
                in {schema}.{table}
              </span>
              <ChevronRightIcon size={16} aria-hidden />
            </button>
          </section>
        );
      })}
    </>
  );
}
