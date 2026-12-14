import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  dataPullCommands,
  type dataPullSummary,
} from "@work-system/protocol/data-pulls";
import { Button } from "@work-system/ui/components/ui/button";
import { ActivityRow } from "@work-system/ui/patterns/pr/activity-row";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { RotateCwIcon } from "lucide-react";
import { z } from "zod";
import { CommandError, refusedInput } from "../../api";
import { activityTimestamp } from "../timestamps";
import { type Connection, projectKey } from "./data";

type Summary = z.output<typeof dataPullSummary>;
type ActivityPage = NonNullable<Summary["updateActivity"]>;
type PageCursor = {
  update: ActivityPage["nextCursor"];
  resolution: number | null;
};

function visibleTargets(summary: Summary) {
  return summary.databases
    .flatMap((db) =>
      db.access === "visible"
        ? [[db.rdbId, ...db.targets.map((t) => t.targetId).sort()]]
        : [],
    )
    .sort();
}

export function DataUpdateActivity({
  p,
  pullId,
  summary,
  person,
  activityId,
}: {
  p: Connection;
  pullId: string;
  summary: Summary;
  person: (id: string) => ThreadPerson;
  activityId?: string;
}) {
  const client = useQueryClient();
  const focus = z.uuid().safeParse(activityId).data;
  const readableTargets = visibleTargets(summary);
  const query = useInfiniteQuery({
    queryKey: [
      ...projectKey(p),
      "data-update-activity",
      pullId,
      summary.dataVersion,
      readableTargets,
      focus,
    ],
    initialPageParam: null as PageCursor | null,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    queryFn: async ({ pageParam, signal }) => {
      const read = (focus?: string) =>
        p.command(
          dataPullCommands.get,
          {
            pullRequestId: pullId,
            ...(!pageParam || pageParam.update
              ? {
                  updateActivity: {
                    ...(pageParam?.update && { cursor: pageParam.update }),
                    ...(focus && { focus }),
                  },
                }
              : {}),
            ...(!pageParam || pageParam.resolution
              ? {
                  resolutionActivity: pageParam?.resolution
                    ? { beforeVersion: pageParam.resolution }
                    : {},
                }
              : {}),
          },
          signal,
        );
      const result = await read(pageParam ? undefined : focus).catch(
        (error) => {
          if (
            !pageParam &&
            focus &&
            error instanceof CommandError &&
            error.status === 400 &&
            error.code === "invalid_input" &&
            /Unrecognized keys?:.*"focus"/.test(refusedInput(error))
          )
            return read();
          throw error;
        },
      );
      if (
        result.dataVersion !== summary.dataVersion ||
        JSON.stringify(visibleTargets(result)) !==
          JSON.stringify(readableTargets)
      ) {
        // The activity page and the displayed Diff must describe the same access and version.
        void client.invalidateQueries({
          queryKey: [...projectKey(p), dataPullCommands.get.name],
        });
        throw new Error(
          "Refresh the pull request to see its current activity.",
        );
      }
      return {
        entries: [
          ...(result.updateActivity?.entries ?? []),
          ...(result.resolutionActivity?.entries ?? []),
        ],
        focusedEntry: result.updateActivity?.focusedEntry,
        update: result.updateActivity?.nextCursor ?? null,
        resolution: result.resolutionActivity?.nextBeforeVersion ?? null,
      };
    },
    getNextPageParam: (page) =>
      page.update || page.resolution
        ? { update: page.update, resolution: page.resolution }
        : undefined,
  });
  if (query.isError) {
    const error = query.error;
    if (
      error instanceof CommandError &&
      error.status === 400 &&
      error.code === "invalid_input" &&
      /Unrecognized keys?:.*"(updateActivity|resolutionActivity)"/.test(
        refusedInput(error),
      )
    )
      return null;
    return (
      <div role="alert">
        Couldn't load data activity.{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </div>
    );
  }
  if (query.fetchStatus !== "idle" || !query.data)
    return <p role="status">Loading data activity…</p>;
  const focused = query.data.pages[0]?.focusedEntry;
  const entries = query.data.pages.flatMap((page) => page.entries);
  function isFocused(entry: (typeof entries)[number]) {
    return (
      focused &&
      entry.dataVersion === focused.dataVersion &&
      "targetIndex" in entry &&
      entry.targetIndex === focused.targetIndex
    );
  }
  if (focused && !entries.some(isFocused)) entries.push(focused);
  entries.sort((a, b) => b.dataVersion - a.dataVersion);
  if (!entries.length) return null;
  return (
    <section aria-label="Data update activity">
      {entries.map((entry) => (
        <article
          key={`${entry.dataVersion}-${"targetIndex" in entry ? entry.targetIndex : "resolution"}`}
          data-activity-id={isFocused(entry) ? focus : undefined}
        >
          <ActivityRow
            kind="data"
            actor={person(entry.actorId)}
            {...activityTimestamp(entry.createdAt)}
          >
            {entry.message}
          </ActivityRow>
        </article>
      ))}
      {query.hasNextPage && (
        <Button variant="ghost" onClick={() => void query.fetchNextPage()}>
          Show older activity
        </Button>
      )}
    </section>
  );
}
