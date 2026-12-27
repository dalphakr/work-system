import { useQueries, useQuery } from "@tanstack/react-query";
import {
  buildDocumentQueryChart,
  type DocumentDropdownOption,
  type DocumentMetricBigValue,
  type DocumentQueryBigValue,
  type DocumentQueryBlock,
  type DocumentQueryChart,
  DocumentQueryInlineResult,
  type DocumentQueryVariables,
  MarkdownView,
  parseDocumentQueries,
} from "@work-system/markdown";
import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import {
  EvidenceBigValue,
  EvidenceChart,
  type EvidenceComponentAction,
  type EvidenceComponentState,
  EvidenceDataTable,
} from "@work-system/ui/patterns/structured-data/evidence-components";
import {
  QueryBlock,
  type QueryBlockResult,
} from "@work-system/ui/patterns/structured-data/query-block";
import { type ComponentProps, useMemo, useState } from "react";
import { RequestError } from "../api";
import { useApp, useCopy } from "../workspace";
import { type ReaderSource, readDocument } from "./document-data";

type DocumentProps = ComponentProps<typeof MarkdownView>;
type Context = { source: ReaderSource; scope: string };
type Display =
  | { kind: "query" | "table" }
  | { kind: "inline"; column: string }
  | { kind: "big"; value: DocumentQueryBigValue }
  | { kind: "chart"; chart: DocumentQueryChart };

function errorResult(error: unknown): QueryBlockResult {
  if (error instanceof RequestError) {
    if (error.status === 403 || error.status === 404)
      return { state: "no-access" };
    if (error.code === "read_only") return { state: "read-only" };
    if (error.code === "disconnected") return { state: "disconnected" };
  }
  return {
    state: "error",
    message: "Couldn't load the result. Refresh the document and try again.",
  };
}

function NamedResult({
  context,
  block,
  variables,
  display,
}: {
  context: Context;
  block: DocumentQueryBlock;
  variables: DocumentQueryVariables;
  display: Display;
}) {
  const ui = useApp(),
    copy = useCopy();
  const [expanded, show] = useState(false);
  const { source, scope } = context;
  const result = useQuery({
    queryKey: ["data", "document", scope, "query", block.name, variables],
    queryFn: async ({ signal, client, queryKey }) => {
      const value = await readDocument(
        ui.api,
        source,
        {
          kind: "query",
          block: block.name,
          variables,
          fresh: client.getQueryState(queryKey)?.dataUpdatedAt !== 0,
        },
        signal,
      );
      if (value.kind !== "query") throw Error("Unexpected query response.");
      return value;
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const ready =
    result.isSuccess && !result.isFetching ? result.data.data : undefined;
  const state: QueryBlockResult =
    ready ??
    (result.isError ? errorResult(result.error) : { state: "loading" });
  if (display.kind === "inline")
    return <DocumentQueryInlineResult result={state} column={display.column} />;
  if (display.kind === "query" || result.isError)
    return (
      <QueryBlock
        name={block.name}
        sql={block.sourceSql}
        result={state}
        expanded={expanded}
        onExpandedChange={show}
        branch={
          ready && result.data?.branch !== "original"
            ? result.data?.branch
            : undefined
        }
        onMenuAction={(action) =>
          action === "refresh" ? void result.refetch() : copy(block.sourceSql)
        }
      />
    );
  const action = (choice: EvidenceComponentAction) => {
    if (choice === "refresh") void result.refetch();
    else ui.show(block.name, <pre className="m-plain">{block.sourceSql}</pre>);
  };
  if (display.kind === "chart") {
    return (
      <EvidenceChart
        {...buildDocumentQueryChart(ready, display.chart)}
        type={display.chart.type}
        title={display.chart.title}
        onMenuAction={action}
      />
    );
  }
  let status: EvidenceComponentState = !ready
    ? { state: "loading" }
    : ready.rowCount === 0
      ? { state: "empty" }
      : { state: "ready" };
  if (display.kind === "big") {
    const { value, title } = display.value;
    if (ready && !ready.columns.some((c) => c.name === value))
      status = { state: "error", title: `Column not found: ${value}` };
    else if (ready && ready.rowCount > 1)
      status = {
        state: "error",
        title: "Big value requires a single result row.",
      };
    return (
      <EvidenceBigValue
        title={title ?? value}
        value={valueText(ready?.rows[0]?.values[value] ?? null)}
        status={status}
        onMenuAction={action}
      />
    );
  }
  return (
    <EvidenceDataTable
      columns={ready?.columns ?? []}
      rows={ready?.rows ?? []}
      status={status}
      onMenuAction={action}
    />
  );
}

function Metric({
  context,
  display,
}: {
  context: Context;
  display: DocumentMetricBigValue;
}) {
  const ui = useApp();
  const result = useQuery({
    queryKey: ["data", "document", context.scope, "metric", display.metric],
    queryFn: async ({ signal, client, queryKey }) => {
      const response = await readDocument(
        ui.api,
        context.source,
        {
          kind: "metric",
          metric: display.metric,
          fresh: client.getQueryState(queryKey)?.dataUpdatedAt !== 0,
        },
        signal,
      );
      if (response.kind !== "metric")
        throw Error("Unexpected metric response.");
      return response.data;
    },
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const data = result.isSuccess && !result.isFetching ? result.data : undefined;
  const status: EvidenceComponentState = result.isError
    ? { state: "error", title: "Metric unavailable" }
    : data
      ? { state: "ready" }
      : { state: "loading" };
  return (
    <EvidenceBigValue
      title={display.title ?? data?.label ?? display.metric}
      status={status}
      value={valueText(data?.value ?? null)}
      onMenuAction={(action) => {
        if (action === "refresh") void result.refetch();
        else
          ui.show("Metric", <p className="m-description">{display.metric}</p>);
      }}
    />
  );
}

export function ReaderMarkdown({
  binding,
  ...props
}: DocumentProps & { binding?: ReaderSource }) {
  const ui = useApp();
  if (!binding || !/(?:```|~~~|\{%)/.test(props.source))
    return <MarkdownView {...props} />;
  const scope = JSON.stringify([
    ui.me.workspace.id,
    ui.me.member.id,
    binding,
    ui.connection,
  ]);
  return (
    <BoundMarkdown
      key={scope}
      context={{ scope, source: binding }}
      view={props}
    />
  );
}

function BoundMarkdown({
  context,
  view,
}: {
  context: Context;
  view: DocumentProps;
}) {
  const ui = useApp();
  const active = ui.connection === "online";
  const ids = useMemo(
    () => parseDocumentQueries(view.source).dropdowns.map((d) => d.id),
    [view.source],
  );
  const dropdowns = useQueries({
    queries: ids.map((inputId) => ({
      queryKey: ["data", "document", context.scope, "dropdown", inputId],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const result = await readDocument(
          ui.api,
          context.source,
          { kind: "dropdown", inputId },
          signal,
        );
        if (result.kind !== "dropdown")
          throw Error("Unexpected dropdown response.");
        return result.data;
      },
      enabled: active,
      gcTime: 0,
      retry: false,
      staleTime: Infinity,
    })),
  });
  const options = new Map<string, readonly DocumentDropdownOption[]>();
  const errors = new Map<string, string>();
  ids.forEach((id, index) => {
    const query = dropdowns[index];
    if (query?.isSuccess && !query.isFetching)
      options.set(id, query.data.options);
    if (query?.isError) errors.set(id, "Couldn't load options.");
  });
  const scope = errors.size ? `${context.scope}-denied` : context.scope;
  const render = (
    block: DocumentQueryBlock,
    variables: DocumentQueryVariables,
    display: Display,
  ) =>
    active ? (
      <NamedResult
        context={context}
        block={block}
        variables={variables}
        display={display}
      />
    ) : (
      <span className="dim">Unavailable</span>
    );
  return (
    <MarkdownView
      {...view}
      documentQueryScopeKey={scope}
      documentDropdownOptions={options}
      documentDropdownErrors={errors}
      renderDocumentQuery={(block, variables) =>
        render(block, variables, { kind: "query" })
      }
      renderDocumentQueryTable={(block, variables) =>
        render(block, variables, { kind: "table" })
      }
      renderDocumentQueryValue={(block, variables, display) =>
        render(block, variables, { kind: "inline", column: display.value })
      }
      renderDocumentQueryBigValue={(block, variables, value) =>
        render(block, variables, { kind: "big", value })
      }
      renderDocumentQueryChart={(block, variables, chart) =>
        render(block, variables, { kind: "chart", chart })
      }
      renderDocumentQueryBarChart={(block, variables, chart) =>
        render(block, variables, {
          kind: "chart",
          chart: { ...chart, type: "bar" },
        })
      }
      renderDocumentMetricBigValue={(display) =>
        active ? (
          <Metric context={context} display={display} />
        ) : (
          <span className="dim">Unavailable</span>
        )
      }
    />
  );
}
