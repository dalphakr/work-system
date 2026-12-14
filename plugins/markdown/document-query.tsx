import {
  buildDocumentQueryChart,
  DocumentQueryInlineResult,
} from "@work-system/markdown";
import type {
  DocumentDropdown,
  DocumentDropdownOption,
  DocumentMetricBigValue,
  DocumentQueryBigValue,
  DocumentQueryBlock,
  DocumentQueryChart,
  DocumentQueryVariables,
} from "@work-system/markdown/document-queries";
import {
  listDropdownOptions,
  runDocMetric,
  runDocQuery,
} from "@work-system/protocol/doc-query";
import { toast } from "@work-system/ui/components/ui/toast";
import { relativeTime } from "@work-system/ui/lib/date-time";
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
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { type connectHost, HostError } from "./bridge";
import type { MarkdownFileSync } from "./file-sync";

type Source = NonNullable<ReturnType<MarkdownFileSync["queryInput"]>>;
type Host = Pick<ReturnType<typeof connectHost>, "request">;

const fileQueryResult = runDocQuery.output.extend({
  editorToken: z.uuid().optional(),
});

type MetricResult = { label: string; value: string | null } | { error: string };

export function FileDocumentMetric({
  display,
  host,
  source,
  sync,
  accessEpoch,
}: {
  display: DocumentMetricBigValue;
  host: Host;
  source: Source;
  sync: MarkdownFileSync;
  accessEpoch: number;
}) {
  const { metric, title } = display;
  const { etag, revision } = source.revision;
  const { documentText } = source;
  const scope = useMemo(
    () => ({ host, sync, metric, etag, revision, documentText, accessEpoch }),
    [host, sync, metric, etag, revision, documentText, accessEpoch],
  );
  const [loaded, setLoaded] = useState<{
    scope: typeof scope;
    result: MetricResult;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function current() {
      const now = scope.sync.queryInput();
      return (
        !signal.aborted &&
        now?.revision.etag === scope.etag &&
        now.revision.revision === scope.revision &&
        now.documentText === scope.documentText
      );
    }
    async function read() {
      await scope.sync.waitForQueryEdit();
      if (!current()) return;
      const value = await scope.host.request(
        "work-system/command",
        {
          name: runDocMetric.name,
          input: {
            metric: scope.metric,
            revision: { etag: scope.etag, revision: scope.revision },
            ...(scope.documentText === undefined
              ? {}
              : { documentText: scope.documentText }),
          },
        },
        signal,
      );
      if (!current()) return;
      const { label, value: metricValue } = runDocMetric.output.parse(value);
      setLoaded({ scope, result: { label, value: metricValue } });
    }
    void read().catch((error: unknown) => {
      if (!current()) return;
      const message =
        error instanceof HostError &&
        ["forbidden", "not_found", "unauthorized"].includes(error.code)
          ? "Database not found or you don't have access."
          : error instanceof HostError
            ? error.message
            : "Couldn't load the metric.";
      setLoaded({ scope, result: { error: message } });
    });
    return () => controller.abort();
  }, [scope]);

  const result = loaded?.scope === scope ? loaded.result : undefined;
  if (!result || "error" in result) {
    return (
      <EvidenceBigValue
        title={title ?? metric}
        value=""
        status={
          result
            ? { state: "error", title: result.error }
            : { state: "loading" }
        }
      />
    );
  }
  return (
    <EvidenceBigValue
      title={title ?? result.label}
      value={valueText(result.value)}
      status={{ state: "ready" }}
    />
  );
}

type PublishedResult = {
  result: QueryBlockResult;
  onAction: (action: EvidenceComponentAction) => void;
};

// One store is scoped to the open File, revision and access epoch.
export class FileQueryResults {
  private results = new Map<string, PublishedResult>();
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  read(key: string) {
    return this.results.get(key);
  }

  publish(key: string, result: PublishedResult) {
    this.results.set(key, result);
    for (const listener of this.listeners) listener();
    return () => {
      if (this.results.get(key) !== result) return;
      this.results.delete(key);
      for (const listener of this.listeners) listener();
    };
  }
}

function usePublishedResult(results: FileQueryResults, resultKey: string) {
  const read = () => results.read(resultKey);
  return useSyncExternalStore(results.subscribe, read, read);
}

export function FileDocumentQueryValue({
  column,
  results,
  resultKey,
}: {
  column: string;
  results: FileQueryResults;
  resultKey: string;
}) {
  const published = usePublishedResult(results, resultKey);
  const result = published?.result;
  return (
    <span
      className={
        result?.state === "ready" && result.rerunning ? "opacity-50" : undefined
      }
    >
      <DocumentQueryInlineResult column={column} result={result} />
    </span>
  );
}

export function FileDocumentQueryDisplay({
  block,
  bigValue,
  results,
  resultKey,
}: {
  block: DocumentQueryBlock;
  bigValue?: DocumentQueryBigValue;
  results: FileQueryResults;
  resultKey: string;
}) {
  const published = usePublishedResult(results, resultKey);
  const result = published?.result;
  if (result && result.state !== "loading" && result.state !== "ready") {
    return (
      <QueryBlock
        name={block.name}
        sql={block.sourceSql}
        result={result}
        expanded={false}
      />
    );
  }

  const ready = result?.state === "ready" ? result : undefined;
  const status: EvidenceComponentState = !ready
    ? { state: "loading" }
    : ready.rowCount === 0
      ? { state: "empty" }
      : { state: "ready", rerunning: ready.rerunning };
  if (bigValue) {
    const column = bigValue.value;
    let displayStatus: EvidenceComponentState = status;
    let value = "";
    if (ready && !ready.columns.some(({ name }) => name === column)) {
      displayStatus = { state: "error", title: `Column not found: ${column}` };
    } else if (ready && ready.rowCount > 1) {
      displayStatus = {
        state: "error",
        title: "Big value requires a single result row.",
      };
    } else if (ready?.rowCount === 1) {
      value = valueText(ready.rows[0]?.values[column] ?? null);
    }
    return (
      <EvidenceBigValue
        title={bigValue.title ?? column}
        status={displayStatus}
        value={value}
        onMenuAction={published?.onAction}
      />
    );
  }
  return (
    <EvidenceDataTable
      status={status}
      columns={ready?.columns ?? []}
      rows={ready?.rows ?? []}
      onMenuAction={published?.onAction}
    />
  );
}

export function FileDocumentQueryChart({
  block,
  display,
  results,
  resultKey,
}: {
  block: DocumentQueryBlock;
  display: DocumentQueryChart;
  results: FileQueryResults;
  resultKey: string;
}) {
  const published = usePublishedResult(results, resultKey);
  const result = published?.result;
  if (result && result.state !== "loading" && result.state !== "ready") {
    return (
      <QueryBlock
        name={block.name}
        sql={block.sourceSql}
        result={result}
        expanded={false}
      />
    );
  }
  return (
    <EvidenceChart
      {...buildDocumentQueryChart(
        result?.state === "ready" ? result : undefined,
        display,
      )}
      type={display.type}
      title={display.title}
      onMenuAction={published?.onAction}
    />
  );
}

export function useFileDropdowns(
  host: Host | undefined,
  sync: MarkdownFileSync | undefined,
  source: Source | undefined,
  dropdowns: readonly DocumentDropdown[] | undefined,
  text: string,
  accessEpoch: number,
) {
  const etag = source?.revision.etag;
  const revision = source?.revision.revision;
  const draft = source?.documentText;
  const document = useMemo(
    () => ({ sync, text, accessEpoch }),
    [sync, text, accessEpoch],
  );
  const scope = useMemo(
    () => ({ document, etag, revision }),
    [document, etag, revision],
  );
  const [loaded, setLoaded] = useState<{
    scope: typeof scope;
    options: Map<string, readonly DocumentDropdownOption[]>;
    errors: Map<string, string>;
  }>();
  const [selected, setSelected] = useState<{
    document: typeof document;
    values: DocumentQueryVariables;
  }>();
  useEffect(() => {
    if (!host || !sync || !etag || revision === undefined || !dropdowns?.length)
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => {
      const now = sync.queryInput();
      return (
        !signal.aborted &&
        now?.revision.etag === etag &&
        now.revision.revision === revision &&
        now.documentText === draft
      );
    };
    function deliver(
      id: string,
      options?: DocumentDropdownOption[],
      error?: string,
    ) {
      if (!current()) return;
      setLoaded((previous) => {
        const next = previous?.scope === scope ? previous : undefined;
        const choices = new Map(next?.options);
        const errors = new Map(next?.errors);
        if (options) choices.set(id, options);
        if (error) errors.set(id, error);
        return { scope, options: choices, errors };
      });
    }
    async function read(id: string) {
      try {
        await sync?.waitForQueryEdit();
        if (!current()) return;
        const response = await host?.request(
          "work-system/command",
          {
            name: listDropdownOptions.name,
            input: {
              inputId: id,
              revision: { etag, revision },
              ...(draft !== undefined && { documentText: draft }),
            },
          },
          signal,
        );
        deliver(id, listDropdownOptions.output.parse(response).options);
      } catch (error) {
        if (
          error instanceof HostError &&
          ["forbidden", "not_found", "unauthorized", "conflict"].includes(
            error.code,
          )
        )
          return;
        deliver(
          id,
          undefined,
          error instanceof Error
            ? error.message
            : "Couldn't load dropdown options.",
        );
      }
    }
    for (const { id } of dropdowns) void read(id);
    return () => controller.abort();
  }, [host, sync, etag, revision, draft, dropdowns, scope]);
  const active = loaded?.scope === scope ? loaded : undefined;
  const variables: DocumentQueryVariables = Object.fromEntries(
    Object.entries(
      selected?.document === document ? selected.values : {},
    ).filter(([id, value]) =>
      active?.options.get(id)?.some((option) => option.value === value),
    ),
  );
  return {
    options: active?.options,
    errors: active?.errors,
    variables,
    select(id: string, value: DocumentDropdownOption["value"]) {
      if (active?.options.get(id)?.some((option) => option.value === value))
        setSelected((previous) => ({
          document,
          values: {
            ...(previous?.document === document && previous.values),
            [id]: value,
          },
        }));
    },
  };
}

export function FileDocumentQuery({
  block,
  host,
  source,
  sync,
  variables,
  results,
  resultKey,
  runs = 0,
  expansion,
}: {
  block: DocumentQueryBlock;
  host: Host;
  source: Source;
  sync: MarkdownFileSync;
  variables: DocumentQueryVariables;
  results: FileQueryResults;
  resultKey: string;
  /** ⌘Enter presses in the editable block. A new press runs it again (08 EV-09). */
  runs?: number;
  expansion?: { choices: Map<string, boolean>; key: string };
}) {
  const card = useRef<HTMLDivElement>(null);
  const choices = expansion?.choices;
  const expansionKey = expansion?.key;
  const [expanded, setExpanded] = useState(() =>
    choices && expansionKey !== undefined
      ? (choices.get(expansionKey) ?? true)
      : false,
  );
  const changeExpansion = useCallback(
    (open: boolean) => {
      setExpanded(open);
      if (choices && expansionKey !== undefined)
        choices.set(expansionKey, open);
    },
    [choices, expansionKey],
  );
  const [refresh, setRefresh] = useState(0);
  const [completion, complete] = useState<{
    inputs: string;
    results: FileQueryResults;
    result: QueryBlockResult;
    updated?: string;
    branch?: string;
    databaseName?: string;
    editorToken?: string;
  }>();
  const { name } = block;
  const {
    revision: { etag, revision },
    documentText,
  } = source;
  const inputs = JSON.stringify(variables);
  const previous = completion?.results === results ? completion : undefined;
  const shown = previous?.inputs === inputs ? previous : undefined;
  const editorToken = shown?.editorToken;
  const result = useMemo<QueryBlockResult>(
    () =>
      shown?.result ??
      (previous?.result.state === "ready"
        ? { ...previous.result, rerunning: true }
        : { state: "loading" }),
    [shown, previous],
  );
  const rerun = useCallback(() => {
    complete(undefined);
    setRefresh((n) => n + 1);
  }, []);
  const handledRuns = useRef(runs);
  useEffect(() => {
    if (runs === handledRuns.current) return;
    handledRuns.current = runs;
    rerun();
  }, [runs, rerun]);
  useLayoutEffect(
    () =>
      results.publish(resultKey, {
        result,
        onAction: (action) => {
          if (action === "refresh") rerun();
          else {
            changeExpansion(true);
            card.current?.scrollIntoView({ block: "nearest" });
          }
        },
      }),
    [results, resultKey, result, rerun, changeExpansion],
  );
  useEffect(() => {
    const controller = new AbortController();
    function current() {
      const now = sync.queryInput();
      return (
        !controller.signal.aborted &&
        now?.revision.etag === etag &&
        now.revision.revision === revision &&
        now.documentText === documentText
      );
    }
    async function read() {
      await sync.waitForQueryEdit();
      if (!current()) return;
      const value = await host.request(
        "work-system/command",
        {
          name: "docQuery.run",
          input: {
            query_id: name,
            revision: { etag, revision },
            variables: JSON.parse(inputs),
            ...(documentText === undefined ? {} : { documentText }),
            ...(refresh ? { fresh: true } : {}),
          },
        },
        controller.signal,
      );
      if (!current()) return;
      const data = fileQueryResult.parse(value);
      const names = new Set(data.columns.map((column) => column.name));
      const used = new Set<string>();
      const columns = data.columns.map((column) => {
        let name = column.name;
        if (used.has(name)) {
          let i = 2;
          while (names.has(`${name} (${i})`)) i++;
          name = `${name} (${i})`;
          names.add(name);
        }
        used.add(name);
        return { name, type: column.type, kind: column.displayType };
      });
      const rows = data.rows.map((cells, index) => ({
        key: String(index),
        threadCount: 0,
        values: Object.fromEntries(
          columns.map((column, i) => [column.name, cells[i] ?? null]),
        ),
      }));
      complete({
        inputs,
        results,
        result: {
          state: "ready",
          columns,
          rows,
          rowCount: rows.length,
          truncated: data.truncated,
        },
        updated: data.resultAt,
        branch: data.issueIdentifier,
        databaseName: data.databaseName,
        editorToken: data.editorToken,
      });
    }
    void read().catch((error: unknown) => {
      if (!current()) return;
      complete({
        inputs,
        results,
        result:
          error instanceof HostError &&
          ["forbidden", "not_found", "unauthorized"].includes(error.code)
            ? { state: "no-access" }
            : {
                state: "error",
                message:
                  error instanceof Error
                    ? error.message
                    : "Couldn't run the document query.",
              },
      });
    });
    return () => controller.abort();
  }, [
    host,
    sync,
    name,
    etag,
    revision,
    documentText,
    refresh,
    inputs,
    results,
  ]);
  return (
    <div ref={card}>
      <QueryBlock
        name={name}
        databaseName={previous?.databaseName}
        branch={shown?.branch}
        sql={block.sourceSql}
        result={result}
        updatedAt={
          shown?.updated
            ? `Updated ${relativeTime(shown.updated).toLowerCase()}`
            : undefined
        }
        expanded={expanded}
        showSql={!expansion}
        onExpandedChange={changeExpansion}
        onOpenInSqlEditor={
          editorToken
            ? () => {
                void host
                  .request("work-system/openQueryInSqlEditor", {
                    name,
                    token: editorToken,
                  })
                  .catch(() =>
                    toast.add({
                      type: "error",
                      title: "Couldn't open the SQL editor.",
                    }),
                  );
              }
            : undefined
        }
        onMenuAction={(action) => {
          if (action === "refresh") rerun();
          if (action === "copy-sql")
            void host
              .request("work-system/clipboard.write", { text: block.sourceSql })
              .catch(() =>
                toast.add({
                  type: "error",
                  title: "Couldn't copy SQL.",
                }),
              );
        }}
      />
    </div>
  );
}
