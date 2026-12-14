import {
  type DocumentMetricBigValue,
  parseDocumentMetricBigValues,
} from "@work-system/markdown";
import { conversationCommands } from "@work-system/protocol/conversations";
import { runDocMetric } from "@work-system/protocol/doc-query";
import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import { EvidenceBigValue } from "@work-system/ui/patterns/structured-data/evidence-components";
import { useEffectEvent, useLayoutEffect, useMemo, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { historyAccessChanged } from "../../history-access";
import {
  postedThreadUpdate,
  postedThreadUpdated,
} from "../../workspace-events";
import { dataRequestId } from "../projects/data-apply";
import { readPostedQuery, readUpdatedPostedQuery } from "./posted-query-queue";

type MetricScope = {
  workspaceId: string;
  memberId: string;
  threadId?: string;
  source: string;
};
type MetricValue = { label: string; value: string | null } | { error: string };

const accessError = "Database not found or you don't have access.";

function metricError(error: unknown) {
  if (!(error instanceof CommandError)) return "Couldn't load the metric.";
  if ([401, 403, 404].includes(error.status)) return accessError;
  return error.message;
}

export function usePostedMetricValues(
  scope: MetricScope,
  command: ScreenProps["command"],
) {
  const { source, threadId } = scope;
  const names = useMemo(
    () =>
      threadId && source.includes("metric")
        ? [
            ...new Set(
              parseDocumentMetricBigValues(source).map(({ metric }) => metric),
            ),
          ]
        : [],
    [source, threadId],
  );
  const [loaded, setLoaded] = useState<{
    scope: MetricScope;
    values: Map<string, MetricValue>;
  }>();
  const remember = useEffectEvent(
    (signal: AbortSignal, metric: string, result: MetricValue) => {
      if (signal.aborted) return;
      setLoaded((previous) => ({
        scope,
        values: new Map(
          previous?.scope === scope ? previous.values : undefined,
        ).set(metric, result),
      }));
    },
  );
  const read = useEffectEvent(
    async (id: string, signal: AbortSignal, verifySource: boolean) => {
      if (verifySource) {
        const { thread } = await command(
          conversationCommands.getThread,
          { threadId: id },
          signal,
        );
        if (thread.id !== id || thread.deletedAt || thread.body !== source)
          return;
      }
      const enqueue = verifySource ? readUpdatedPostedQuery : readPostedQuery;
      await Promise.all(
        names.map(async (metric) => {
          try {
            const { label, value } = await enqueue(signal, () =>
              command(
                runDocMetric,
                {
                  source: { kind: "thread", threadId: id },
                  metric,
                  query_id: dataRequestId(),
                },
                signal,
              ),
            );
            remember(signal, metric, { label, value });
          } catch (error) {
            remember(signal, metric, { error: metricError(error) });
          }
        }),
      );
    },
  );
  useLayoutEffect(() => {
    if (!threadId || !names.length) return;
    const id = threadId;
    const listeners = new AbortController();
    let active: AbortController;
    function reload(verifySource = false) {
      active?.abort();
      active = new AbortController();
      setLoaded(undefined);
      const { signal } = active;
      void read(id, signal, verifySource).catch((error: unknown) => {
        for (const metric of names)
          remember(signal, metric, { error: metricError(error) });
      });
    }
    reload();
    window.addEventListener(historyAccessChanged, () => reload(true), {
      signal: listeners.signal,
    });
    window.addEventListener(
      postedThreadUpdated,
      (event) => {
        if (!(event instanceof CustomEvent)) return;
        const update = postedThreadUpdate.safeParse(event.detail);
        if (
          update.success &&
          update.data.workspaceId === scope.workspaceId &&
          update.data.memberId === scope.memberId &&
          update.data.threadId === id
        )
          reload(true);
      },
      { signal: listeners.signal },
    );
    return () => {
      listeners.abort();
      active.abort();
    };
  }, [names, scope, threadId]);
  return loaded?.scope === scope ? loaded.values : undefined;
}

export function PostedMetricBigValue({
  display,
  result,
}: {
  display: DocumentMetricBigValue;
  result?: MetricValue;
}) {
  if (!result) {
    return (
      <EvidenceBigValue
        title={display.title ?? display.metric}
        value=""
        status={{ state: "loading" }}
      />
    );
  }
  if ("error" in result) {
    return (
      <EvidenceBigValue
        title={display.title ?? display.metric}
        value=""
        status={{ state: "error", title: result.error }}
      />
    );
  }
  return (
    <EvidenceBigValue
      title={display.title ?? result.label}
      value={valueText(result.value)}
      status={{ state: "ready" }}
    />
  );
}
