import {
  hashKey,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type DocumentDropdownOption,
  type DocumentMetricBigValue,
  type DocumentQueryBlock,
  type DocumentQueryVariables,
  MarkdownView,
  parseDocumentQueries,
} from "@work-system/markdown";
import { documentDropdownDefaults } from "@work-system/markdown/document-queries";
import { rdbCommands } from "@work-system/protocol/rdb";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import { CodeXmlIcon, RefreshCwIcon } from "lucide-react";
import {
  type ComponentProps,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RequestError } from "../api";
import { groupDigits } from "../data/values";
import { useApp, useRead } from "../workspace";
import {
  documentScope,
  type ReaderSource,
  readDocument,
} from "./document-data";
import { PostedSheet } from "./posted-result";
import { type Display, ReportDisplay, ValueCard } from "./report-display";
import { ReportAccess, ReportInputs } from "./report-inputs";
import {
  PostedOrigin,
  QueryPage,
  ResultBody,
  useResultPage,
} from "./report-screen";
import { Placeholder } from "./report-table";
import "./report.css";

type DocumentProps = ComponentProps<typeof MarkdownView>;
type Context = { source: ReaderSource; scope: string };

function errorResult(error: unknown): QueryBlockResult {
  if (error instanceof RequestError) {
    if (error.status === 403 || error.status === 404 || error.status === 401)
      return { state: "no-access" };
    if (error.code === "read_only") return { state: "read-only" };
    if (error.code === "disconnected") return { state: "disconnected" };
    if (error.status === 400 && error.message)
      return { state: "error", message: error.message };
  }
  return {
    state: "error",
    message: "Couldn't load the result. Refresh the document and try again.",
  };
}

type QueryProps = {
  context: Context;
  block: DocumentQueryBlock;
  variables: DocumentQueryVariables;
};

function useResult(
  { context: { scope, source }, block, variables }: QueryProps,
  observeOnly = false,
) {
  const ui = useApp();
  const online = ui.connection === "online";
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
    enabled: online && !observeOnly,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const ready =
    online && result.isSuccess && !result.isFetching ? result.data : undefined;
  const state: QueryBlockResult =
    ready?.data ??
    (result.isError ? errorResult(result.error) : { state: "loading" });
  return {
    block,
    result: state,
    time: ready?.resultAt,
    branch: ready?.branch === "original" ? undefined : ready?.branch,
    file: source.kind === "file" ? source.path.split("/").at(-1) : undefined,
    refresh: () => void result.refetch({ cancelRefetch: false }),
  };
}

// A second, passive observer also preserves an existing failure on open.
// Only the post can start or refresh the authorized read.
function PostedResult(props: QueryProps) {
  return <ResultBody info={useResult(props, true)} posted />;
}

function NamedResult(
  props: QueryProps & {
    display: Display;
    database?: string;
    filters: string[];
    refreshReport?: () => void;
  },
) {
  const ui = useApp();
  const page = useResultPage();
  const info = { ...useResult(props), database: props.database };
  const { source } = props.context;
  const origin = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLElement>(null);
  // A revision, lost post or changed authorized inputs retire this observer.
  // Never leave a detached result open after its source has gone away.
  const binding =
    source.kind === "thread"
      ? hashKey([props.context.scope, props.block.name, props.variables])
      : null;
  const live = useRef(binding);
  const close = useRef(ui.close);
  close.current = ui.close;
  useLayoutEffect(() => {
    if (!binding) return;
    live.current = binding;
    return () => {
      live.current = null;
      if (sheet.current?.isConnected) close.current();
    };
  }, [binding]);
  const view =
    page.view ??
    (() => {
      if (source.kind !== "thread" || live.current !== binding) return;
      ui.show(
        props.block.name,
        <PostedSheet
          ref={sheet}
          threadId={source.threadId}
          name={props.block.name}
          opener={origin.current}
        >
          <PostedResult {...props} />
        </PostedSheet>,
      );
    });
  return (
    <>
      {props.refreshReport && info.result.state === "no-access" && (
        <ReportAccess database={info.database} refresh={props.refreshReport} />
      )}
      <PostedOrigin.Provider value={source.kind === "thread" ? origin : null}>
        <ReportDisplay
          report={source.kind === "file"}
          info={info}
          display={props.display}
          view={view}
          filters={props.filters}
        />
      </PostedOrigin.Provider>
      {page.render(<QueryPage info={info} back={page.close} />)}
    </>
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
  if (result.isError && errorResult(result.error).state === "no-access")
    return <Placeholder kind="values" denied />;
  return (
    <ValueCard
      label={display.title ?? data?.label ?? display.metric}
      name={display.metric}
      value={
        result.isError
          ? "Metric unavailable"
          : data
            ? groupDigits(data.value ?? "NULL")
            : undefined
      }
      actions={[
        {
          title: "Refresh",
          icon: RefreshCwIcon,
          image: "arrow.clockwise",
          run: () => void result.refetch({ cancelRefetch: false }),
        },
        {
          title: "View query",
          icon: CodeXmlIcon,
          image: "chevron.left.forwardslash.chevron.right",
          run: () =>
            ui.show(
              "Metric",
              <p className="m-description">{display.metric}</p>,
            ),
        },
      ]}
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
  const scope = documentScope(
    ui.me.workspace.id,
    ui.me.member.id,
    binding,
    ui.connection,
  );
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
  const cache = useQueryClient();
  const doc = useMemo(() => parseDocumentQueries(view.source), [view.source]);
  // A multi-database report can lose access to a single block without
  // losing the rest. Reserve the report-wide notice for a single source.
  const first = doc.blocks[0];
  const defaults = useMemo(() => documentDropdownDefaults(doc), [doc]);
  const reportBlock =
    context.source.kind === "file" &&
    first &&
    doc.blocks.every((item) => item.connection === first.connection)
      ? first.name
      : undefined;
  const dbs = useRead(
    rdbCommands.list,
    { includeExternal: true },
    active && doc.blocks.length > 0,
    "data",
  );
  const [picks, setPicks] = useState<DocumentQueryVariables>({});
  const dropdowns = useQueries({
    queries: doc.dropdowns.map(({ id: inputId }) => ({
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
  const slots = new Map<string, readonly DocumentDropdownOption[]>();
  const variables: Record<string, DocumentDropdownOption["value"]> = {};
  const labels = new Map<string, string>();
  const displayed = new Map<string, DocumentDropdownOption["value"]>();
  doc.dropdowns.forEach(({ id, title }, i) => {
    const response = dropdowns[i];
    const choices =
      response?.isSuccess && !response.isFetching
        ? response.data.options
        : undefined;
    slots.set(id, []);
    if (response?.isError || !active) options.set(id, []);
    else if (choices) options.set(id, choices);
    // Keep the request keyed to the selected value during revalidation. Never
    // substitute a default query or expose old option labels while it is pending.
    if (response?.isFetching && Object.hasOwn(picks, id)) {
      const value = picks[id];
      if (value != null) variables[id] = value;
    }
    const selected = choices?.find((option) => option.value === picks[id]);
    if (selected) variables[id] = selected.value;
    // Respect the current permission-scoped option list, even for a default.
    const visible =
      selected ?? choices?.find((option) => option.value === defaults.get(id));
    if (visible && active) {
      displayed.set(id, visible.value);
      labels.set(id, `${title ?? id}: ${visible.label}`);
    }
  });
  const choose = (id: string, option: DocumentDropdownOption) =>
    setPicks((old) => ({ ...old, [id]: option.value }));
  const failed = dropdowns.some((q) => q.isError);
  useLayoutEffect(() => {
    if (failed) setPicks({});
  }, [failed]);
  const render = (
    block: DocumentQueryBlock,
    values: DocumentQueryVariables,
    display: Display,
  ) => {
    if (!active) return <span className="dim">Unavailable</span>;
    const database = dbs.isSuccess
      ? dbs.data.rdbs.find((db) =>
          block.connection
            ? db.name === block.connection
            : db.kind === "builtin",
        )?.display_name
      : undefined;
    return (
      <NamedResult
        context={context}
        block={block}
        variables={values}
        display={display}
        database={database ?? block.connection}
        refreshReport={
          display.kind === "query" && block.name === reportBlock
            ? () =>
                void cache.invalidateQueries({
                  queryKey: ["data", "document", context.scope],
                })
            : undefined
        }
        filters={block.dependencies.flatMap((id) => labels.get(id) ?? [])}
      />
    );
  };
  return (
    <ReportInputs
      inputs={doc.dropdowns}
      options={options}
      displayed={displayed}
      choose={choose}
    >
      <MarkdownView
        {...view}
        documentQueryScopeKey={context.scope}
        documentDropdownOptions={slots}
        documentQueryVariables={variables}
        renderDocumentQuery={(block, v) => render(block, v, { kind: "query" })}
        renderDocumentQueryTable={(block, v) =>
          render(block, v, { kind: "table" })
        }
        renderDocumentQueryValue={(block, v, d) =>
          render(block, v, { kind: "inline", column: d.value })
        }
        renderDocumentQueryBigValue={(block, v, value) =>
          render(block, v, { kind: "big", value })
        }
        renderDocumentQueryChart={(block, v, chart) =>
          render(block, v, { kind: "chart", chart })
        }
        renderDocumentQueryBarChart={(block, v, chart) =>
          render(block, v, { kind: "chart", chart: { ...chart, type: "bar" } })
        }
        renderDocumentMetricBigValue={(display) =>
          active ? (
            <Metric context={context} display={display} />
          ) : (
            <span className="dim">Unavailable</span>
          )
        }
      />
    </ReportInputs>
  );
}
