import {
  MarkdownFileProvider,
  parseDocumentQueries,
  useMarkdownFiles,
} from "@work-system/markdown";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { issueCommands } from "@work-system/protocol/projects";
import { relativeTime } from "@work-system/ui/lib/date-time";
import {
  QueryBlock,
  type QueryBlockResult,
} from "@work-system/ui/patterns/structured-data/query-block";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { historyAccessChanged } from "../../history-access";
import { dataRequestId } from "../projects/data-apply";
import { openSqlEditor } from "../structured-data/sql-editor-location";
import { queryBlockFailure, queryBlockResult } from "./posted-document-query";

type Access = Pick<ScreenProps, "session" | "command" | "navigate">;
/** Where the post will be written. The row being edited also names its thread. */
type Place = { channelId: string; threadId?: string };

// Typing pauses this long before the preview runs again.
const settleDelay = 500;

/**
 * 01 I-19, 08 EV-09: named SQL blocks in the composer and in the row being
 * edited show their result under the code, as they do in a Markdown document.
 */
export function DraftQueryResults({
  access,
  place,
  body,
  children,
}: {
  access: Access;
  place: Place;
  body: string;
  children: ReactNode;
}) {
  const files = useMarkdownFiles();
  const [settled, setSettled] = useState(body);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(body), settleDelay);
    return () => window.clearTimeout(timer);
  }, [body]);
  return (
    <MarkdownFileProvider
      value={{
        ...files,
        renderQueryResult: (name, sql) => (
          <DraftDocumentQuery
            access={access}
            place={place}
            body={settled}
            name={name}
            sql={sql}
          />
        ),
      }}
    >
      {children}
    </MarkdownFileProvider>
  );
}

function DraftDocumentQuery({
  access: { command, session, navigate },
  place: { channelId, threadId },
  body,
  name,
  sql,
}: {
  access: Access;
  place: Place;
  body: string;
  name: string;
  sql: string;
}) {
  const [expanded, setExpanded] = useState(true);
  // A new access epoch hides the last result until the new one arrives (08 EV-07).
  const [run, setRun] = useState({ accessEpoch: 0, fresh: false });
  useEffect(() => {
    const hide = () =>
      setRun(({ accessEpoch }) => ({
        accessEpoch: accessEpoch + 1,
        fresh: false,
      }));
    window.addEventListener(historyAccessChanged, hide);
    return () => window.removeEventListener(historyAccessChanged, hide);
  }, []);
  const workspaceId = session.workspace.id;
  const memberId = session.member.id;
  const declaration = useMemo(
    () => parseDocumentQueries(body).byName.get(name),
    [body, name],
  );
  const connection = declaration?.connection;
  const request = useMemo(
    () => ({
      workspaceId,
      memberId,
      channelId,
      threadId,
      body,
      name,
      connection,
      run,
    }),
    [workspaceId, memberId, channelId, threadId, body, name, connection, run],
  );
  type Request = typeof request;
  const [completion, complete] = useState<{
    request: Request;
    result: QueryBlockResult;
    branch?: { id: string; label?: string };
    sql?: string;
    resultAt?: string;
    databaseName?: string;
  }>();
  const execute = useEffectEvent(
    async (request: Request, signal: AbortSignal) => {
      const result = await command(
        runDocQuery,
        {
          query_id: dataRequestId(),
          block: request.name,
          source: {
            kind: "draft",
            channelId: request.channelId,
            threadId: request.threadId,
            body: request.body,
          },
          fresh: request.run.fresh || undefined,
        },
        signal,
      );
      if (signal.aborted) return;
      const label =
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
        branch: { id: result.branch, label },
        sql: result.sql,
        resultAt: result.resultAt,
        databaseName: result.databaseName,
        result: queryBlockResult(result),
      });
    },
  );
  useLayoutEffect(() => {
    // A block typed during the last pause is not in the settled body yet.
    if (!declaration) return;
    const controller = new AbortController();
    const { signal } = controller;
    void execute(request, signal).catch((error: unknown) => {
      if (!signal.aborted)
        complete({ request, result: queryBlockFailure(error) });
    });
    return () => controller.abort();
  }, [request, declaration]);
  const current = completion?.request === request ? completion : undefined;
  // Edits to the draft dim the last result while it runs again (08 EV-13).
  const editing =
    completion &&
    completion.request.run.accessEpoch === run.accessEpoch &&
    completion.request.workspaceId === workspaceId &&
    completion.request.memberId === memberId &&
    completion.result.state === "ready";
  const result: QueryBlockResult =
    current?.result ??
    (editing && completion.result.state === "ready"
      ? { ...completion.result, rerunning: true }
      : { state: "loading" });
  const shown = current ?? (editing ? completion : undefined);
  const branch = shown?.branch;
  const toast = useFrameToastManager();
  return (
    <QueryBlock
      name={name}
      databaseName={
        shown?.request.connection === connection
          ? shown?.databaseName
          : undefined
      }
      rdb={connection}
      branch={branch?.label}
      sql={shown?.sql ?? sql}
      result={result}
      updatedAt={
        current?.resultAt
          ? `Updated ${relativeTime(current.resultAt).toLowerCase()}`
          : undefined
      }
      showSql={false}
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
          void copyText(shown?.sql ?? sql).catch(() =>
            toast?.add({ type: "error", title: "Couldn't copy SQL." }),
          );
        if (action === "refresh")
          setRun(({ accessEpoch }) => ({ accessEpoch, fresh: true }));
      }}
    />
  );
}
