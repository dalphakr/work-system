import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import type { z } from "zod";
import type { ScreenProps } from "../../feature";
import { projectKey } from "../projects/data";
import { key } from "./data";

export function patchThreadReads(
  client: QueryClient,
  p: Pick<ScreenProps, "session">,
  update: <T extends ConversationThread>(post: T) => T,
) {
  const scope = key(p);
  const project = projectKey(p);
  for (const queryKey of [
    [...scope, "thread"],
    [...project, c.getThread.name],
  ]) {
    client.setQueriesData<z.output<typeof c.getThread.output>>(
      { queryKey },
      (current) =>
        current && {
          ...current,
          thread: update(current.thread),
          ancestors: current.ancestors.map(update),
        },
    );
  }
  client.setQueriesData<z.output<typeof c.listReplies.output>>(
    { queryKey: [...project, c.listReplies.name] },
    (current) =>
      current && { ...current, threads: current.threads.map(update) },
  );
  client.setQueriesData<InfiniteData<z.output<typeof c.listThreads.output>>>(
    { queryKey: [...scope, "list"] },
    (current) =>
      current && {
        ...current,
        pages: current.pages.map((page) => ({
          ...page,
          threads: page.threads.map(update),
        })),
      },
  );
  client.setQueriesData<InfiniteData<ConversationThread[]>>(
    { queryKey: [...scope, "home-feed"] },
    (current) =>
      current && {
        ...current,
        pages: current.pages.map((page) => page.map(update)),
      },
  );
  client.setQueriesData<ConversationThread[]>(
    { queryKey: [...scope, "shares"] },
    (current) => current?.map(update),
  );
}
