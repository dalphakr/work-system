import { useQuery } from "@tanstack/react-query";
import type {
  DocumentQueryBlock,
  DocumentQueryVariables,
} from "@work-system/markdown";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  documentQueryVariables,
  runDocQuery,
} from "@work-system/protocol/doc-query";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { relativeTime } from "@work-system/ui/lib/date-time";
import {
  QueryBlock,
  type QueryBlockResult,
} from "@work-system/ui/patterns/structured-data/query-block";
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { historyAccessChanged } from "../../history-access";
import {
  postedDatabaseChange,
  postedDatabaseChanged,
  postedThreadUpdate,
  postedThreadUpdated,
} from "../../workspace-events";
import { dataRequestId } from "../projects/data-apply";
import { openSqlEditor } from "../structured-data/sql-editor-location";
import { readPostedQuery, readUpdatedPostedQuery } from "./posted-query-queue";
import type { PostedQueryResults } from "./posted-query-table";

type QueryAccess = Pick<ScreenProps, "session" | "command" | "navigate">;
type Block = Pick<
  DocumentQueryBlock,
  "name" | "sql" | "dependencies" | "connection"
>;

export const postedQueryInputs = (variables: DocumentQueryVariables) =>
  Object.keys(variables).length ? JSON.stringify(variables) : undefined;

export function postedDocumentQueries(
  access: QueryAccess,
  body: string,
  threadId: string | undefined,
  results: PostedQueryResults,
) {
  if (!threadId) return undefined;
  return (block: Block, variables: DocumentQueryVariables) => {
    const inputs = postedQueryInputs(variables);
    return (
      <PostedDocumentQuery
        access={access}
        threadId={threadId}
        body={body}
        block={block}
        results={results}
        inputs={inputs}
      />
    );
  };
}

export function queryBlockFailure(error: unknown): QueryBlockResult {
  if (!(error instanceof CommandError))
    return { state: "error", message: "Couldn't run the document query." };
  if (error.code === "rdb_disconnected") return { state: "disconnected" };
  if ([401, 403, 404].includes(error.status)) return { state: "no-access" };
  if (error.code === "read_only") return { state: "read-only" };
  return { state: "error", message: error.message };
}

/** Shows a docQuery.run result in the query block's table. */
export function queryBlockResult(
  result: z.infer<typeof runDocQuery.output>,
): QueryBlockResult {
  const names = new Set(result.columns.map(({ name }) => name));
  const seen = new Set<string>();
  const columns = result.columns.map(({ name, type, displayType }) => {
    if (seen.has(name)) {
      let suffix = 2;
      while (names.has(`${name} (${suffix})`)) suffix++;
      name = `${name} (${suffix})`;
      names.add(name);
    }
    seen.add(name);
    return { name, type, kind: displayType };
  });
  const rows = result.rows.map((cells, index) => ({
    key: String(index),
    threadCount: 0,
    values: Object.fromEntries(
      columns.map(({ name }, column) => [name, cells[column] ?? null]),
    ),
  }));
  return {
    state: "ready",
    columns,
    rows,
    rowCount: rows.length,
    truncated: result.truncated,
  };
}

function PostedDocumentQuery({
  access: { command, session, navigate },
  threadId,
  body,
  block: { name, sql, connection },
  results,
  inputs,
}: {
  access: QueryAccess;
  threadId: string;
  body: string;
  block: Block;
  results: PostedQueryResults;
  inputs?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const refreshTarget = useMemo(
    () => ({ results, name, sql, inputs, connection }),
    [results, name, sql, inputs, connection],
  );
  const [run, setRun] = useState<{
    freshFor?: typeof refreshTarget;
    invalidatedBody?: string;
  }>({});
  const workspaceId = session.workspace.id;
  const memberId = session.member.id;
  const external = !!connection && connection !== "workspace";
  const database = useQuery({
    queryKey: ["rdb", workspaceId, memberId, "posted-query-databases"],
    queryFn: ({ signal }) =>
      command(rdbCommands.list, { includeExternal: true }, signal),
    select: ({ rdbs }) =>
      rdbs.find(({ name, id }) => name === connection || id === connection)
        ?.id ?? null,
    enabled: external,
    staleTime: Infinity,
    retry: false,
  });
  const waitingForDatabase = external && database.isPending;
  const active = useRef<AbortController>(undefined);
  const request = useMemo(
    () => ({
      workspaceId,
      memberId,
      threadId,
      body,
      name,
      sql,
      inputs,
      connection,
      fresh: run.freshFor === refreshTarget,
      verifyBody: body === run.invalidatedBody,
      run,
    }),
    [
      workspaceId,
      memberId,
      threadId,
      body,
      name,
      sql,
      inputs,
      connection,
      run,
      refreshTarget,
    ],
  );
  type Request = typeof request;
  const [completion, complete] = useState<{
    request: Request;
    result: QueryBlockResult;
    branch?: { id: string; label?: string };
    resultAt?: string;
    databaseName?: string;
  }>();
  const databaseRefreshPending = useRef(false);
  const refreshAfterDatabaseChange = useEffectEvent(() => {
    active.current?.abort();
    complete(undefined);
    databaseRefreshPending.current = true;
    setRun((previous) => ({ ...previous, freshFor: refreshTarget }));
  });
  const databaseChanged = useEffectEvent(
    async (event: Event, signal: AbortSignal) => {
      if (!external || !(event instanceof CustomEvent)) return;
      const update = postedDatabaseChange.safeParse(event.detail);
      if (
        !update.success ||
        update.data.workspaceId !== workspaceId ||
        update.data.memberId !== memberId
      )
        return;
      const { rdbId, status } = update.data;
      if (database.data === rdbId) return refreshAfterDatabaseChange();
      // A post first opened while the RDB was archived has no active mapping.
      if (database.data || status !== "available") return;
      const latest = await database.refetch({ cancelRefetch: false });
      if (!signal.aborted && !latest.isError && latest.data === rdbId)
        refreshAfterDatabaseChange();
    },
  );
  useLayoutEffect(() => {
    const listen = new AbortController();
    window.addEventListener(
      historyAccessChanged,
      () => {
        active.current?.abort();
        complete(undefined);
        setRun((previous) => ({
          ...previous,
          freshFor: databaseRefreshPending.current
            ? previous.freshFor
            : undefined,
        }));
      },
      { signal: listen.signal },
    );
    window.addEventListener(
      postedDatabaseChanged,
      (event) => void databaseChanged(event, listen.signal),
      { signal: listen.signal },
    );
    window.addEventListener(
      postedThreadUpdated,
      (event) => {
        if (!(event instanceof CustomEvent)) return;
        const update = postedThreadUpdate.safeParse(event.detail);
        if (
          !update.success ||
          update.data.threadId !== threadId ||
          update.data.workspaceId !== workspaceId ||
          update.data.memberId !== memberId
        )
          return;
        active.current?.abort();
        complete(undefined);
        setRun({ invalidatedBody: body });
      },
      { signal: listen.signal },
    );
    return () => listen.abort();
  }, [body, connection, memberId, threadId, workspaceId]);
  const execute = useEffectEvent(
    async (request: Request, signal: AbortSignal) => {
      if (request.verifyBody) {
        const { thread } = await command(
          conversationCommands.getThread,
          { threadId: request.threadId },
          signal,
        );
        if (
          signal.aborted ||
          thread.id !== request.threadId ||
          thread.deletedAt ||
          thread.body !== request.body
        )
          return;
      }
      const read = request.verifyBody
        ? readUpdatedPostedQuery
        : readPostedQuery;
      const result = await read(signal, () =>
        command(
          runDocQuery,
          {
            query_id: dataRequestId(),
            source: { kind: "thread", threadId: request.threadId },
            block: request.name,
            sql: request.sql,
            variables: request.inputs
              ? documentQueryVariables.parse(JSON.parse(request.inputs))
              : undefined,
            rdb: request.connection,
            fresh: request.fresh || undefined,
          },
          signal,
        ),
      );
      if (signal.aborted) return;
      const branch =
        result.branch === "original"
          ? undefined
          : (
              await command(
                issueCommands.get,
                { threadId: result.branch },
                signal,
              )
            ).identifier;
      if (signal.aborted) return;
      complete({
        request,
        branch: { id: result.branch, label: branch },
        resultAt: result.resultAt,
        databaseName: result.databaseName,
        result: queryBlockResult(result),
      });
    },
  );
  useLayoutEffect(() => {
    if (waitingForDatabase) return;
    databaseRefreshPending.current = false;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    void execute(request, signal).catch((error: unknown) => {
      if (!signal.aborted)
        complete({ request, result: queryBlockFailure(error) });
    });
    return () => controller.abort();
  }, [request, waitingForDatabase]);
  const current = completion?.request === request ? completion : undefined;
  const previous = completion?.request;
  const changingInput =
    previous &&
    previous.run === run &&
    previous.workspaceId === workspaceId &&
    previous.memberId === memberId &&
    previous.body === body &&
    previous.threadId === threadId &&
    previous.name === name &&
    previous.connection === connection &&
    previous.inputs !== inputs;
  const result: QueryBlockResult =
    current?.result ??
    (changingInput && completion.result.state === "ready"
      ? { ...completion.result, rerunning: true }
      : { state: "loading" });
  const branch = current?.branch;
  const toast = useFrameToastManager();
  const container = useRef<HTMLDivElement>(null);
  const refresh = useCallback(() => {
    active.current?.abort();
    setRun({ freshFor: refreshTarget });
  }, [refreshTarget]);
  const onAction = useCallback(
    (action: "refresh" | "view-query") => {
      if (action === "refresh") return refresh();
      setExpanded(true);
      // Move focus after the component menu restores focus to its trigger.
      requestAnimationFrame(() => {
        const header = container.current?.querySelector<HTMLButtonElement>(
          "button[aria-expanded]",
        );
        header?.scrollIntoView({ block: "nearest" });
        header?.focus({ preventScroll: true });
      });
    },
    [refresh],
  );
  useLayoutEffect(
    () => results.publish(name, { sql, inputs, result, onAction }),
    [results, name, sql, inputs, result, onAction],
  );
  return (
    <div className="contents" ref={container}>
      <QueryBlock
        name={name}
        databaseName={
          (current ?? (changingInput ? completion : undefined))?.databaseName
        }
        rdb={connection}
        branch={branch?.label}
        sql={sql}
        result={result}
        updatedAt={
          current?.resultAt
            ? `Updated ${relativeTime(current.resultAt).toLowerCase()}`
            : undefined
        }
        expanded={expanded}
        onExpandedChange={setExpanded}
        onOpenInSqlEditor={
          branch
            ? (target) => {
                try {
                  if (
                    openSqlEditor(navigate, session, {
                      ...target,
                      branch: branch.id,
                    })
                  )
                    return;
                } catch {
                  // The frame can close between reading the result and opening the editor.
                }
                toast?.add({
                  type: "error",
                  title: "Couldn't open the SQL editor.",
                });
              }
            : undefined
        }
        onMenuAction={(action) => {
          if (action === "copy-sql")
            void copyText(sql).catch(() =>
              toast?.add({ type: "error", title: "Couldn't copy SQL." }),
            );
          if (action === "refresh") refresh();
        }}
      />
    </div>
  );
}
