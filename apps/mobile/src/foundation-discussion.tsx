import { useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { useEffect, useRef, useState } from "react";
import { messageOf, type Thread, unavailable } from "./api";
import { Composer } from "./composer";
import { readDiscussion } from "./discussion";
import { isDirect, type Route } from "./navigation";
import { ChannelScreen, Conversation } from "./timeline";
import { Header, Loading, Page, Problem, State } from "./ui";
import { useApp, useRead, useScreenState } from "./workspace";

type ReaderRoute = Extract<Route, { kind: "discussion" }>;
type Lookup = Awaited<ReturnType<typeof readDiscussion>>;

export function DiscussionScreen({ route }: { route: ReaderRoute }) {
  const ui = useApp();
  const result = useQuery<Lookup>({
    queryKey: ["chat", "discussion", route.discussion],
    queryFn: async ({ signal }) =>
      readDiscussion(ui.api, route.discussion, signal),
    staleTime: 0,
    gcTime: 0,
  });
  // The reader's lookup can already be cached. Recheck the grant on entry
  // before exposing a source name, saved draft or pending delivery.
  if (!result.isFetchedAfterMount || !result.isSuccess)
    return (
      <Page header={<Header title={route.title} />}>
        {result.isError ? <State fill query={result} /> : <Loading />}
      </Page>
    );
  return (
    <AuthorizedDiscussion
      route={route}
      lookup={result.data}
      checkedAt={result.dataUpdatedAt}
      refresh={() => void result.refetch()}
    />
  );
}

function AuthorizedDiscussion({
  route,
  lookup,
  checkedAt,
  refresh,
}: {
  route: ReaderRoute;
  lookup: Lookup;
  checkedAt: number;
  refresh: () => void;
}) {
  // Remember how this entry opened, never its permission. A zero count
  // with a real channel may be a deleted root with surviving replies.
  const [startedHere] = useScreenState(
    "first-discussion",
    !!route.firstSource && lookup.canPost && lookup.channelId === null,
  );
  if (startedHere && route.firstSource && lookup.canPost)
    return (
      <FirstDiscussion
        title={route.firstSource}
        lookup={lookup}
        checkedAt={checkedAt}
      />
    );
  if (lookup.channelId)
    return (
      <ChannelScreen
        route={{ kind: "channel", id: lookup.channelId, subtitle: route.title }}
        postingAllowed={lookup.canPost}
      />
    );
  return (
    <Page
      header={<Header title={route.title} />}
      footer={
        lookup.canPost ? (
          <Composer discussion={route.discussion} canPost onSent={refresh} />
        ) : null
      }
    >
      {null}
    </Page>
  );
}

function FirstDiscussion({
  title,
  lookup,
  checkedAt,
}: {
  title: string;
  lookup: Lookup;
  checkedAt: number;
}) {
  // A receipt can beat the reader refresh. Use the actual public post to
  // bridge the first page read, never a copy of the submitted draft.
  const [receipt, setReceipt] = useState<{ post: Thread; at: number }>();
  const id =
    lookup.channelId ??
    (receipt?.at === checkedAt ? receipt.post.channelId : undefined);
  const channel = useRead(c.getChannel, { channelId: id ?? "" }, !!id);
  if (id && (unavailable(channel.error) || (channel.isError && !channel.data)))
    return (
      <Page header={<Header title="Comments" />}>
        <Problem
          fill
          error={channel.error}
          retry={() => void channel.refetch()}
        />
      </Page>
    );
  const parents = lookup.parents;
  const database = parents.find((p) => "kind" in p && p.kind === "rdb");
  const schema = parents.find((p) => "kind" in p && p.kind === "schema");
  const parent = parents.find((p) => "id" in p || p.channelId);
  return (
    <Conversation
      channel={id ? channel.data : undefined}
      first={{
        id,
        title,
        database: database?.name,
        schema: schema?.name,
        mentionSource:
          parent && ("id" in parent ? parent.id : parent.channelId),
        receipt: receipt?.post.channelId === id ? receipt?.post : undefined,
        sent(post) {
          if (!post.parentThreadId && !channel.data)
            setReceipt({ post, at: checkedAt });
        },
      }}
    />
  );
}

/** Visiting a hidden DM restores its directory entry. Passive reader previews never mount this hook. */
export function DirectVisit({
  route,
}: {
  route: Extract<Route, { kind: "channel" | "thread" }>;
}) {
  const ui = useApp(),
    cache = useQueryClient();
  const opened = useRef(false);
  const detail = useRead(
    c.getThread,
    { threadId: route.id },
    route.kind === "thread",
  );
  const id =
    route.kind === "channel"
      ? route.id
      : detail.isSuccess &&
          !detail.data.thread.isPrivate &&
          !detail.data.ancestors.some((row) => row.isPrivate)
        ? detail.data.thread.channelId
        : undefined;
  const info = useRead(c.getChannel, { channelId: id ?? "" }, !!id);
  const direct = info.isSuccess && isDirect(info.data) && info.data.joined;
  const list = useRead(c.listDirect, {}, direct);
  const { api, toast } = ui;
  useEffect(() => {
    if (!id || !direct || opened.current || list.isFetching || !list.isSuccess)
      return;
    opened.current = true;
    if (list.data.some((row) => row.id === id)) return;
    void api
      .call(c.openDirect, { channelId: id })
      .then(() =>
        cache.invalidateQueries({ queryKey: ["chat", c.listDirect.name] }),
      )
      .catch((error) => toast(messageOf(error)));
  }, [
    id,
    direct,
    api,
    cache,
    list.isFetching,
    list.isSuccess,
    list.data,
    toast,
  ]);
  return null;
}
