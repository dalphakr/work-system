import {
  issueCommands as c,
  type IssueStatus,
} from "@work-system/protocol/projects";
import type { CommandInput, CommandOutput } from "./api";

export type ReadIssues = (
  input: CommandInput<typeof c.list>,
  signal?: AbortSignal,
) => Promise<CommandOutput<typeof c.list>>;
type Page = CommandOutput<typeof c.list>;
type Issue = Page["issues"][number];
type Boundary = {
  status?: IssueStatus;
  cursor?: Page["nextCursor"];
  offset?: number;
};
type Scope = { projectId: string } | { mine: true } | { ancestorId: string };
type Result = { issues: Issue[]; next: Boundary[] };

/** Retain the server's exact date, priority and time boundary even if the
 * issue that supplied it has since moved to another group or disappeared. */
export function issuePages(
  read: ReadIssues,
  scope: Scope,
  statuses: readonly IssueStatus[],
  limit = 32,
) {
  const initialPageParam: Boundary[] =
    "ancestorId" in scope
      ? [{}]
      : [...new Set(statuses)].map((status) => ({ status }));
  return {
    queryKey: ["chat", c.list.name, scope, initialPageParam, limit] as const,
    initialPageParam,
    async queryFn({
      pageParam,
      signal,
    }: {
      pageParam: Boundary[];
      signal: AbortSignal;
    }): Promise<Result> {
      const results = await Promise.all(
        pageParam.map(async (boundary) => {
          const page = await read(
            { ...scope, ...boundary, limit, excludePrivateThreads: true },
            signal,
          );
          const next: Boundary[] = [];
          if (page.hasMore && page.issues.length) {
            const { status, offset = 0 } = boundary;
            // Nested issue lists and older servers use offsets. Hidden rows
            // count toward the server's page size but not the visible list.
            next.push(
              page.nextCursor
                ? { status, cursor: page.nextCursor }
                : { status, offset: offset + page.issues.length },
            );
          }
          return {
            issues: page.issues.filter((issue) => !issue.isPrivate),
            next,
          };
        }),
      );
      return {
        issues: results.flatMap((group) => group.issues),
        next: results.flatMap((group) => group.next),
      };
    },
    getNextPageParam({ next }: Result) {
      return next.length ? next : undefined;
    },
  };
}

/** An edit can move the same issue across the boundary between reads. */
export function distinctIssues(pages: readonly Result[] | undefined) {
  const byId = new Map<string, Issue>();
  for (const page of pages ?? [])
    for (const issue of page.issues) byId.set(issue.threadId, issue);
  return [...byId.values()];
}
