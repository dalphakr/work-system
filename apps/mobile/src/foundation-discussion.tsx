import { useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { useEffect, useRef } from "react";
import { messageOf } from "./api";
import { Composer } from "./composer";
import { readDiscussion } from "./discussion";
import { isDirect, type Route } from "./navigation";
import { ChannelScreen } from "./timeline";
import { Header, Page, State } from "./ui";
import { useApp, useRead } from "./workspace";

export function DiscussionScreen({
  route,
}: {
  route: Extract<Route, { kind: "discussion" }>;
}) {
  const ui = useApp();
  const result = useQuery({
    queryKey: ["chat", "discussion", route.discussion],
    queryFn: async ({ signal }) =>
      readDiscussion(ui.api, route.discussion, signal),
    staleTime: 0,
  });
  const channelId = result.data?.channelId;
  if (result.isSuccess && channelId)
    return (
      <ChannelScreen
        route={{ kind: "channel", id: channelId, subtitle: route.title }}
      />
    );
  return (
    <Page
      header={<Header title={route.title} />}
      footer={
        result.isSuccess && result.data.canPost ? (
          <Composer
            discussion={route.discussion}
            canPost
            onSent={() => void result.refetch()}
          />
        ) : null
      }
    >
      <State query={result} />
    </Page>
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
