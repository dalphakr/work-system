import { useQuery } from "@tanstack/react-query";
import { pullCommands } from "@work-system/protocol/projects";
import { DataChanges } from "@work-system/ui/patterns/pr/data-changes";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { LoadErrorLine } from "../../load-error";
import { hasProjectRuntime, localCommand } from "../local/client";
import { DefinitionYamlDiff } from "../structured-data/definition-diff";
import { projectKey } from "./data";
import { dataPullDiffs } from "./data-pull-diff";
import { useDevicePullTargets } from "./device-pull";
import { useProjectEvents } from "./live";

export function usePrivatePullData(
  p: ScreenProps,
  threadId: string,
  issueId: string,
  ids: readonly string[],
) {
  useProjectEvents(p.session);
  const origin = useQuery({
    queryKey: [...projectKey(p), "private-pull-device", threadId, issueId],
    enabled: !!issueId && ids.length > 0 && hasProjectRuntime(),
    gcTime: 0,
    retry: false,
    queryFn: async () =>
      z.object({ local: z.boolean() }).parse(
        await localCommand("local.data.privatePullOrigin", {
          threadId,
          issueId,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
        }),
      ).local,
  });
  const query = useDevicePullTargets(p, issueId, origin.data === true);

  const sources =
    origin.data === true &&
    !origin.isFetching &&
    query.isSuccess &&
    !query.isFetching
      ? query.data
      : [];
  const selected = sources
    .map((source) => ({
      source,
      targets: source.targets.filter((t) => ids.includes(t.id)),
    }))
    .filter(({ targets }) => targets.length);
  const targets = selected.flatMap((s) => s.targets);
  return {
    query,
    origin,
    selected,
    targets,
    complete:
      targets.length === ids.length &&
      ids.every((id) => targets.some((t) => t.id === id)),
    selections: selected.map(({ source, targets }) => ({
      rdb: source.scope.rdb,
      baseHash: source.hash,
      targetIds: targets.map((t) => t.id),
    })),
  };
}

export function PrivatePullData({
  p,
  threadId,
}: {
  p: ScreenProps;
  threadId: string;
}) {
  const draft = useQuery({
    queryKey: [...projectKey(p), "private-pull-selection", threadId],
    queryFn: ({ signal }) =>
      p.command(pullCommands.privateDraft, { threadId }, signal),
    retry: false,
    gcTime: 0,
  });
  const ids = draft.data?.data_targets ?? [];
  const { query, origin, selected, complete } = usePrivatePullData(
    p,
    threadId,
    draft.data?.issueId ?? "",
    ids,
  );
  if (draft.isError)
    return (
      <LoadErrorLine
        message="Couldn't load data changes."
        error={draft.error}
        onRetry={() => void draft.refetch()}
      />
    );
  if (!ids.length || draft.isFetching) return null;
  if (origin.isError)
    return (
      <LoadErrorLine
        message="Couldn't check this device."
        error={origin.error}
        onRetry={() => void origin.refetch()}
      />
    );
  if (origin.isFetching) return <p role="status">Checking this device…</p>;
  if (!origin.data) return <DataChanges targets={[]} elsewhere />;
  if (query.isError)
    return (
      <LoadErrorLine
        message="Couldn't load data changes."
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  if (query.isFetching) return <p role="status">Loading data changes…</p>;
  return (
    <section aria-label="Diff">
      {!complete && <p>Some selected changes are no longer on this device.</p>}
      {selected.flatMap(({ source, targets }) =>
        dataPullDiffs(source.changes, targets[0]?.databaseName ?? "")
          .filter((group) => ids.includes(group.target.id))
          .map((group) => (
            <DataDiff
              filterLoaded={isIPad()}
              key={group.target.id}
              {...group}
              defaultOpen
              definition={group.yamlDefinitions?.map(({ id, ...entry }) => (
                <DefinitionYamlDiff key={id} {...entry} />
              ))}
            />
          )),
      )}
    </section>
  );
}
