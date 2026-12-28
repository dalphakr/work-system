import { useQuery } from "@tanstack/react-query";
import { type Discussion, readDiscussion } from "./discussion";
import { firstSourceName } from "./reader-text";
import { useApp } from "./workspace";

export function useReaderDiscussion(target: Discussion | undefined) {
  const ui = useApp();
  const state = useQuery({
    queryKey: ["chat", "discussion", target],
    enabled: !!target,
    queryFn: async ({ signal }) =>
      target ? readDiscussion(ui.api, target, signal) : null,
    gcTime: 0,
  });
  const data = target && state.isSuccess ? state.data : undefined;
  if (!target || !data || (!data.channelId && !data.canPost)) return;
  const count = ui.api.scopedDiscussions ? data.threadCount : undefined;
  const detail = count
    ? String(count) + (count === 1 ? " thread" : " threads")
    : undefined;
  const label = detail
    ? `Comments, ${detail}`
    : count === 0 && !data.channelId
      ? "Comments, no threads yet"
      : "Comments";
  return {
    count,
    detail,
    label,
    open() {
      ui.go({
        kind: "discussion",
        discussion: target,
        title: "Comments",
        firstSource:
          data.canPost && data.channelId === null
            ? firstSourceName(ui.route, target)
            : undefined,
      });
    },
  };
}
