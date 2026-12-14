import { useInfiniteQuery } from "@tanstack/react-query";
import { type Issue, issueCommands } from "@work-system/protocol/projects";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { key } from "./data";

export function useThreadIssuePages(
  p: Pick<ScreenProps, "session" | "command">,
  ancestorId: string,
  enabled: boolean,
) {
  const page = useInfiniteQuery({
    queryKey: [...key(p), "issue-pages", ancestorId],
    enabled,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      p.command(
        issueCommands.list,
        { ancestorId, offset: pageParam, limit: 50 },
        signal,
      ),
    getNextPageParam: (last, _pages, offset) =>
      last.hasMore && last.issues.length
        ? offset + last.issues.length
        : undefined,
    select: ({ pages }) => {
      const rows = new Map<string, Issue>();
      for (const { issues } of pages)
        for (const issue of issues) rows.set(issue.threadId, issue);
      return { issues: Array.from(rows.values()) };
    },
    retry: false,
  });
  const denied =
    page.error instanceof CommandError &&
    [401, 403, 404].includes(page.error.status);
  // On a refused page, earlier pages no longer establish access to this ancestor.
  const data = enabled && !denied ? page.data : undefined;
  return {
    data,
    denied,
    error: page.error,
    nextPageError: !!data && page.isFetchNextPageError,
    hasMore: !!data && page.hasNextPage,
    isLoadingMore: page.isFetching,
    // The observer keeps this function stable across renders.
    refresh: page.refetch,
    loadMore: () => {
      if (data && page.hasNextPage && !page.isFetching)
        void page.fetchNextPage({ cancelRefetch: false });
    },
  };
}
