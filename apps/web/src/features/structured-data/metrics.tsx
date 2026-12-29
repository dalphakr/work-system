import { useQuery } from "@tanstack/react-query";
import { getMetricView, listMetrics } from "@work-system/protocol/metrics";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { resolveEditBlock } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import {
  MetricsScreen,
  type MetricViewSummary,
} from "@work-system/ui/screens/structured-data/metric-screens";
import {
  ItemListSkeleton,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import {
  TabHeader,
  type TabHeaderProps,
} from "@work-system/ui/shell/tab-header";
import { ChartLineIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { LoadErrorEmpty } from "../../load-error";
import { locationUrl } from "../../location-url";
import { hasProjectRuntime } from "../local/client";
import { LoadErrorTab } from "./load-error-tab";
import {
  changesLocation,
  metricViewCommentsLocation,
  metricViewLocation,
  readMetricViewAddress,
} from "./location";
import { MetricEditor, metricViewKey } from "./metric-view-editor";
import { newMetricViewYaml, readMetricViewYaml } from "./metric-view-yaml";
import { useDatabases, useDataChannel } from "./queries";
import { useSchemaBranch } from "./schema-branch";

function MetricHeader(props: TabHeaderProps) {
  return (
    <>
      <FrameHeader>
        <TabHeader {...props} />
      </FrameHeader>
      {props.layout !== "wide" && props.actions && (
        <FrameHeaderAction>
          <div className="flex items-center gap-1">{props.actions}</div>
        </FrameHeaderAction>
      )}
    </>
  );
}
function forbidden(error: unknown) {
  return error instanceof CommandError && [403, 404].includes(error.status);
}

function metricEditBlock(
  database: RdbSummary | undefined,
  context: ReturnType<typeof useSchemaBranch>,
) {
  return resolveEditBlock({
    client:
      context.device.isSuccess && context.snapshot.isSuccess
        ? "desktop"
        : "runtime-disconnected",
    database: {
      joined: !!database?.my_role,
      readOnly: !database?.can_write,
      reviewRequired: database?.require_review ?? true,
    },
    branch: context.branch ?? { kind: "original" },
  });
}

export function MetricsList(p: ScreenProps) {
  const list = useDatabases(p);
  const db = list.data?.rdbs.find((r) => r.name === p.location.id);
  const layout = frameLayouts(useFramePlacement());
  const context = useSchemaBranch(p, db);
  const editBlock = metricEditBlock(db, context);
  const issueKey =
    context.branch?.kind === "issue" ? context.branch.issueKey : undefined;
  const scope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    db?.id,
    context.id,
  ]);
  const [creation, setCreation] = useState<string>();
  const metrics = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "metrics",
      db?.id,
    ],
    enabled: !!db,
    retry: false,
    queryFn: ({ signal }) => {
      if (!db) throw new Error("Missing database");
      return p.command(listMetrics, { rdb: db.id }, signal);
    },
  });
  const denied =
    (list.isSuccess && !db) ||
    forbidden(metrics.error) ||
    forbidden(list.error);
  const { reportNotFound, setTitle } = p;
  useEffect(() => {
    if (denied) reportNotFound?.();
    else if (metrics.isSuccess) setTitle("Metrics");
  }, [denied, metrics.isSuccess, reportNotFound, setTitle]);
  if (denied) return <NoAccessState />;
  if (list.isError)
    return (
      <LoadErrorEmpty
        message="Couldn't load databases."
        error={list.error}
        onRetry={() => void list.refetch()}
      />
    );
  if (!db) return <ItemListSkeleton />;
  // DE-13 decides where creation may start; Original is open only when review is off.
  if (creation === scope && context.id && editBlock === undefined) {
    return (
      <MetricEditor
        key={scope}
        p={p}
        db={db}
        branch={context.id}
        snapshotHash={context.snapshot.data?.hash}
        changes={context.changes}
        editBlock={editBlock}
        initialYaml={newMetricViewYaml}
        headerComponent={MetricHeader}
        layout={layout.header}
        onCancelCreate={() => setCreation(undefined)}
        onCreated={() => {
          setCreation(undefined);
          p.navigate(changesLocation(db.name, issueKey ?? "original"), {
            target: "current",
          });
        }}
      />
    );
  }
  const views = new Map<string, MetricViewSummary>();
  for (const metric of metrics.data?.metrics ?? []) {
    const group: MetricViewSummary = views.get(metric.viewName) ?? {
      name: metric.viewName,
      metrics: [],
    };
    group.metrics.push(metric);
    views.set(metric.viewName, group);
  }
  for (const change of context.changes) {
    if (change.op !== "metric_view" || change.rdbId !== db.id) continue;
    if (!change.after) views.delete(change.name);
    else {
      const draft =
        typeof change.after.yaml === "string"
          ? readMetricViewYaml(change.after.yaml).draft
          : undefined;
      views.set(change.name, {
        name: change.name,
        metrics: draft?.metrics ?? [],
        broken: !draft,
      });
    }
  }
  return (
    <MetricsScreen
      headerComponent={MetricHeader}
      editBlock={editBlock}
      onNewMetricView={() => setCreation(scope)}
      layout={layout.header}
      databaseName={db.display_name}
      content={
        metrics.isError
          ? { state: "error", onRetry: () => void metrics.refetch() }
          : metrics.isSuccess
            ? { state: "ready", views: [...views.values()] }
            : { state: "loading" }
      }
      onOpenMetricView={(name) => {
        if (context.id !== "original" && !issueKey) return;
        p.navigate(metricViewLocation(db.name, name, issueKey), {
          target: "current",
        });
      }}
    />
  );
}

export function MetricDetails(p: ScreenProps) {
  const address = readMetricViewAddress(p.location.id);
  const list = useDatabases(p);
  const db = list.data?.rdbs.find((r) => r.name === address?.[0]);
  const name = address?.[1];
  const issueKey = address?.[2];
  const layout = frameLayouts(useFramePlacement());
  const context = useSchemaBranch(p, db, issueKey ?? null);
  const editBlock = metricEditBlock(db, context);
  const branch = issueKey
    ? context.branch?.kind === "issue"
      ? (context.id ?? undefined)
      : undefined
    : "original";
  const awaitingLocal = !!(
    db?.my_role &&
    hasProjectRuntime() &&
    (context.device.isPending ||
      (context.device.isSuccess && context.snapshot.isPending))
  );
  const snapshot =
    db?.my_role && context.device.isSuccess && context.snapshot.isSuccess
      ? context.snapshot.data
      : undefined;
  const ready = !!db && !!name && !!branch && !awaitingLocal;
  const toast = useFrameToastManager();
  const result = useQuery({
    queryKey: [...metricViewKey(p, db?.id), name, branch, snapshot?.hash],
    enabled: ready,
    retry: false,
    queryFn: ({ signal }) => {
      if (!db || !name || !branch) throw new Error("Missing Metric View");
      return p.command(
        getMetricView,
        { rdb: db.id, name, branch, local_changes: snapshot?.changes ?? [] },
        signal,
      );
    },
  });
  const comments = useDataChannel(
    p,
    db?.id,
    undefined,
    undefined,
    ready && result.isSuccess,
    name,
  );
  const denied =
    !address ||
    (list.isSuccess && !db) ||
    (!!issueKey &&
      context.address.isSuccess &&
      !context.address.isFetching &&
      !context.address.data) ||
    forbidden(context.address.error) ||
    forbidden(context.issue.error) ||
    forbidden(result.error) ||
    forbidden(list.error);
  const { reportNotFound, setTitle } = p;
  useEffect(() => {
    if (denied) reportNotFound?.();
    else if (ready && result.isSuccess && name) setTitle(name);
  }, [denied, ready, result.isSuccess, name, reportNotFound, setTitle]);
  if (denied) return <NoAccessState />;
  const failure = [list, context.address, context.issue, result].find(
    (query) => query.isError,
  );
  if (failure)
    return db && name ? (
      <LoadErrorTab
        layout={layout.header}
        path={[db.display_name, "Metrics"]}
        current={{ label: name, icon: <ChartLineIcon /> }}
        link={p.location}
        message="Couldn't load metric view."
        error={failure.error}
        onRetry={() => void failure.refetch()}
      />
    ) : (
      <LoadErrorEmpty
        message="Couldn't load metric view."
        error={failure.error}
        onRetry={() => void failure.refetch()}
      />
    );
  if (!ready || !db || !name || !branch || !result.data)
    return <ItemListSkeleton />;
  const { yaml, validation, errors } = result.data;
  return (
    <MetricEditor
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        db.id,
        name,
        branch,
      ])}
      p={p}
      db={db}
      branch={branch}
      changes={snapshot?.changes ?? []}
      snapshotHash={snapshot?.hash}
      initialYaml={yaml}
      initialErrors={errors}
      editBlock={editBlock}
      headerComponent={MetricHeader}
      layout={layout.header}
      name={name}
      commentCount={comments.isSuccess ? comments.data.threadCount : undefined}
      broken={validation === "invalid"}
      onOpenComments={() =>
        p.navigate(metricViewCommentsLocation(db.name, name), {
          target: "drawer",
        })
      }
      onCopyLink={() =>
        void copyText(locationUrl(p.location).href).catch(() =>
          toast?.add({ title: "Couldn't copy the link.", type: "error" }),
        )
      }
    />
  );
}
