import {
  type DocumentDropdownOption,
  type DocumentQueryBigValue,
  type DocumentQueryBlock,
  type DocumentQueryChart,
  type DocumentQueryVariables,
  MarkdownView,
  parseDocumentQueries,
} from "@work-system/markdown";
import { conversationCommands } from "@work-system/protocol/conversations";
import { listDropdownOptions } from "@work-system/protocol/doc-query";
import {
  type ComponentProps,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { historyAccessChanged } from "../../history-access";
import {
  postedThreadUpdate,
  postedThreadUpdated,
} from "../../workspace-events";
import { dataRequestId } from "../projects/data-apply";
import {
  postedDocumentQueries,
  postedQueryInputs,
} from "./posted-document-query";
import {
  PostedMetricBigValue,
  usePostedMetricValues,
} from "./posted-metric-value";
import { readPostedQuery, readUpdatedPostedQuery } from "./posted-query-queue";
import {
  PostedQueryDisplay,
  PostedQueryInlineValue,
  PostedQueryResults,
} from "./posted-query-table";
import "./posted-query-markdown.css";

// Owned by the open review frame. No labels, rows or authorization are retained.
export type PostedDropdownSelection = {
  source?: string;
  values: Map<string, DocumentDropdownOption["value"]>;
};

type Props = ComponentProps<typeof MarkdownView> & {
  access: Pick<ScreenProps, "session" | "command" | "navigate">;
  threadId?: string;
  retainedSelection?: PostedDropdownSelection;
};

export function PostedQueryMarkdown({
  access,
  threadId,
  retainedSelection,
  source,
  ...props
}: Props) {
  const workspaceId = access.session.workspace.id;
  const memberId = access.session.member.id;
  const scope = useMemo(
    () => ({
      workspaceId,
      memberId,
      threadId,
      source,
      results: new PostedQueryResults(),
    }),
    [workspaceId, memberId, threadId, source],
  );
  const metricValues = usePostedMetricValues(scope, access.command);
  const dropdowns = useMemo(
    () =>
      threadId && source.includes("dropdown")
        ? parseDocumentQueries(source).dropdowns
        : [],
    [threadId, source],
  );
  type Options = Map<string, readonly DocumentDropdownOption[]>;
  const [loaded, setLoaded] = useState<{
    scope: typeof scope;
    options: Options;
  }>();
  const [failed, setFailed] = useState<{
    scope: typeof scope;
    errors: Map<string, string>;
  }>();
  const recordFailure = useEffectEvent(
    (signal: AbortSignal, ids: string[], error: unknown) => {
      if (signal.aborted) return;
      if (retainedSelection?.source === source)
        for (const id of ids) retainedSelection.values.delete(id);
      if (
        error instanceof CommandError &&
        [401, 403, 404].includes(error.status)
      )
        return;
      const message =
        error instanceof CommandError
          ? error.message
          : "Couldn't load dropdown options.";
      setFailed((previous) => {
        const errors = new Map(
          previous?.scope === scope ? previous.errors : undefined,
        );
        for (const id of ids) errors.set(id, message);
        return { scope, errors };
      });
    },
  );
  useLayoutEffect(() => {
    if (retainedSelection && retainedSelection.source !== source) {
      retainedSelection.source = source;
      retainedSelection.values.clear();
    }
  }, [retainedSelection, source]);
  const read = useEffectEvent(async (signal: AbortSignal, retry = false) => {
    if (!threadId) return;
    const { thread } = await access.command(
      conversationCommands.getThread,
      { threadId },
      signal,
    );
    if (signal.aborted) return;
    if (thread.id !== threadId || thread.deletedAt || thread.body !== source) {
      if (retainedSelection?.source === source)
        retainedSelection.values.clear();
      return;
    }
    const readOptions = retry ? readUpdatedPostedQuery : readPostedQuery;
    await Promise.all(
      dropdowns.map(async ({ id }) => {
        try {
          const { options } = await readOptions(signal, () =>
            access.command(
              listDropdownOptions,
              {
                source: { kind: "thread", threadId },
                inputId: id,
                query_id: dataRequestId(),
              },
              signal,
            ),
          );
          if (signal.aborted) return;
          if (
            retainedSelection?.source === source &&
            !options.some(
              (option) => option.value === retainedSelection.values.get(id),
            )
          )
            retainedSelection.values.delete(id);
          setLoaded((previous) => ({
            scope,
            options: new Map(
              previous?.scope === scope ? previous.options : undefined,
            ).set(id, options),
          }));
        } catch (error) {
          recordFailure(signal, [id], error);
        }
      }),
    );
  });
  useLayoutEffect(() => {
    if (!dropdowns.length) return;
    const listeners = new AbortController();
    let active: AbortController;
    function reload(retry = false) {
      active?.abort();
      active = new AbortController();
      setLoaded(undefined);
      setFailed(undefined);
      const { signal } = active;
      void read(signal, retry).catch((error) =>
        recordFailure(
          signal,
          dropdowns.map((item) => item.id),
          error,
        ),
      );
    }
    reload();
    window.addEventListener(historyAccessChanged, () => reload(), {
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
          update.data.threadId === scope.threadId
        )
          reload(true);
      },
      { signal: listeners.signal },
    );
    return () => {
      listeners.abort();
      active.abort();
    };
  }, [scope, dropdowns]);
  const options = loaded?.scope === scope ? loaded.options : undefined;
  const confirmed =
    retainedSelection?.source === source
      ? Object.fromEntries(
          [...retainedSelection.values].filter(([id, value]) =>
            options?.get(id)?.some((option) => option.value === value),
          ),
        )
      : undefined;
  const renderDisplay = (
    block: DocumentQueryBlock,
    variables: DocumentQueryVariables,
    display?:
      | { bigValue: DocumentQueryBigValue }
      | { chart: DocumentQueryChart },
  ) => (
    <PostedQueryDisplay
      results={scope.results}
      name={block.name}
      sql={block.sql}
      inputs={postedQueryInputs(variables)}
      {...display}
    />
  );
  return (
    <MarkdownView
      {...props}
      source={source}
      documentQueryScopeKey={
        threadId ? JSON.stringify([workspaceId, memberId, threadId]) : undefined
      }
      documentDropdownOptions={options}
      documentQueryVariables={
        confirmed
          ? { ...props.documentQueryVariables, ...confirmed }
          : props.documentQueryVariables
      }
      onDocumentDropdownSelect={(id, value) => {
        if (retainedSelection?.source === source)
          retainedSelection.values.set(id, value);
      }}
      documentDropdownErrors={
        failed?.scope === scope ? failed.errors : undefined
      }
      renderDocumentQuery={postedDocumentQueries(
        access,
        source,
        threadId,
        scope.results,
      )}
      renderDocumentQueryValue={
        threadId
          ? (block, variables, display) => (
              <PostedQueryInlineValue
                results={scope.results}
                name={block.name}
                sql={block.sql}
                inputs={postedQueryInputs(variables)}
                column={display.value}
              />
            )
          : undefined
      }
      renderDocumentQueryTable={threadId ? renderDisplay : undefined}
      renderDocumentQueryBigValue={
        threadId
          ? (block, variables, bigValue) =>
              renderDisplay(block, variables, { bigValue })
          : undefined
      }
      renderDocumentMetricBigValue={
        threadId
          ? (display) => (
              <PostedMetricBigValue
                display={display}
                result={metricValues?.get(display.metric)}
              />
            )
          : undefined
      }
      renderDocumentQueryChart={
        threadId
          ? (block, variables, chart) =>
              renderDisplay(block, variables, { chart })
          : undefined
      }
    />
  );
}
