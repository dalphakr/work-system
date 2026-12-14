import { useMutation, useQueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  dataChannelAddress,
  type RowAnchor,
  tableChannelAddress,
} from "@work-system/protocol/data-channels";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  DataChannelBody,
  DataChannelHeader,
  DataChannelJoinBar,
  type DataChannelTarget,
  RowThreadLabel,
} from "@work-system/ui/patterns/structured-data/data-channel";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  FrameFooter,
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { historyAccessChanged } from "../../history-access";
import { locationUrl } from "../../location-url";
import { createUuid } from "../../uuid";
import { key as conversationsKey } from "../conversations/data";
import { useFileMentionSelection } from "../conversations/file-mention-selection";
import { Timeline } from "../conversations/timeline";
import { useUploads } from "../conversations/upload-queue";
import { ReplyEditor } from "../local/reply-editor";
import {
  databaseCommentsLocation,
  metricViewCommentsLocation,
  metricViewLocation,
  readMetricViewCommentsAddress,
  readSchemaCommentsAddress,
  readTableCommentsAddress,
  schemaCommentsLocation,
  schemaLocation,
  tableCommentsLocation,
  tableLocation,
} from "./location";
import {
  dataChannelKey,
  useDatabases,
  useDataChannel,
  useSchemas,
} from "./queries";
import {
  formatComposerRowAnchor,
  formatRowAnchorKey,
  sameRowAnchor,
} from "./row-anchor";
import {
  clearTableChannelStoredDraft,
  nextTableSubmissionId,
  shouldClearTableDraft,
  shouldKeepTableDraftComposer,
  type TableDraftSubmission,
} from "./table-comments-draft";
import {
  consumeTableRowComment,
  jumpToTableRow,
  peekTableRowComment,
  rememberTableRowHighlight,
  subscribeTableRowComment,
  type TableRowCommentRequest,
  tableRowCommentScope,
} from "./table-row-comments-state";

function accessDenied(error: unknown) {
  return error instanceof CommandError && [403, 404].includes(error.status);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function TableCommentsContent({
  p,
  databaseSlug,
  schema,
  table,
  metricView,
}: {
  p: ScreenProps;
  databaseSlug: string;
} & (
  | { schema?: string; table?: undefined; metricView?: undefined }
  | { schema: string; table: string; metricView?: undefined }
  | { schema?: undefined; table?: undefined; metricView: string }
)) {
  const client = useQueryClient();
  const placement = useFramePlacement();
  const layout = frameLayouts(placement);
  const size: ThreadSize =
    placement === "split"
      ? "compact"
      : placement === "floating" || placement === "drawer"
        ? "floating"
        : "standard";
  const list = useDatabases(p);
  const database = list.data?.rdbs.find((row) => row.name === databaseSlug);
  const targetName =
    metricView ?? table ?? schema ?? database?.display_name ?? "";
  const validTarget = database
    ? table !== undefined
      ? tableChannelAddress.safeParse({ rdb: database.id, schema, table })
      : dataChannelAddress.safeParse(
          metricView !== undefined
            ? { rdb: database.id, metric_view: metricView }
            : schema === undefined
              ? { rdb: database.id }
              : { rdb: database.id, schema },
        )
    : undefined;
  const channel = useDataChannel(
    p,
    database?.id,
    schema,
    table,
    true,
    metricView,
  );
  const schemas = useSchemas(
    p,
    schema !== undefined &&
      table === undefined &&
      database?.status !== "unavailable"
      ? database?.id
      : undefined,
  );
  const rowCommentScope =
    table !== undefined
      ? tableRowCommentScope(p.session, databaseSlug, schema, table)
      : null;
  const initialRequest = useRef<TableRowCommentRequest | null | undefined>(
    undefined,
  );
  if (initialRequest.current === undefined)
    initialRequest.current = rowCommentScope
      ? peekTableRowComment(rowCommentScope)
      : null;
  const [rowFilter, setRowFilter] = useState<{
    anchor: RowAnchor;
    summary?: string;
  } | null>(() =>
    initialRequest.current?.mode === "filter"
      ? {
          anchor: initialRequest.current.anchor,
          summary: initialRequest.current.summary,
        }
      : null,
  );
  const [composerAnchor, setComposerAnchor] = useState<{
    anchor: RowAnchor;
    summary?: string;
  } | null>(() =>
    initialRequest.current
      ? {
          anchor: initialRequest.current.anchor,
          summary: initialRequest.current.summary,
        }
      : null,
  );
  const [focusComposeNonce, setFocusComposeNonce] = useState(() =>
    initialRequest.current?.mode === "compose" ? 1 : 0,
  );
  const sectionRef = useRef<HTMLElement>(null);
  const [body, setBody] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [composerError, setComposerError] = useState("");
  const [createdChannelId, setCreatedChannelId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const sending = useRef(false);
  const submission = useRef<TableDraftSubmission | null>(null);
  const postRequest = useRef<AbortController | null>(null);
  const knownRdbId = useRef<string | null>(null);
  const lastChannelId = useRef<string | null>(null);
  const wasWritable = useRef(false);
  const mentions = useFileMentionSelection(body);
  const uploads = useUploads(p, body);
  const denied =
    (list.isSuccess && !database) ||
    (!!database && !validTarget?.success) ||
    accessDenied(list.error) ||
    accessDenied(channel.error) ||
    (table === undefined && accessDenied(schemas.error));
  const readable = !denied && !!database && channel.isSuccess;
  const channelId = channel.data?.channelId ?? createdChannelId;
  const schemaDeleted =
    schema !== undefined &&
    table === undefined &&
    !!channelId &&
    schemas.isSuccess &&
    !schemas.data.schemas.some((row) => row.name === schema);
  const { reportNotFound, setTitle } = p;
  useLayoutEffect(
    () => () => {
      postRequest.current?.abort();
    },
    [],
  );
  useLayoutEffect(() => {
    if (denied) reportNotFound?.();
    else if (readable) setTitle(`${targetName} | Comments`, "message-circle");
  }, [denied, readable, reportNotFound, setTitle, targetName]);

  useEffect(() => {
    if (!rowCommentScope) return;
    if (initialRequest.current) {
      consumeTableRowComment(rowCommentScope, initialRequest.current.id);
    }
    return subscribeTableRowComment(rowCommentScope, (request) => {
      setComposerError("");
      setComposerAnchor({ anchor: request.anchor, summary: request.summary });
      if (request.mode === "filter") {
        setRowFilter({ anchor: request.anchor, summary: request.summary });
      } else {
        setRowFilter(null);
        setFocusComposeNonce((n) => n + 1);
      }
    });
  }, [rowCommentScope]);
  useEffect(() => {
    if (!focusComposeNonce || !channel.data?.canPost) return;
    const frame = requestAnimationFrame(() =>
      sectionRef.current
        ?.querySelector<HTMLElement>(
          '[data-slot="composer"] [contenteditable="true"]',
        )
        ?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [focusComposeNonce, channel.data?.canPost, channelId]);

  const clearDraft = shouldClearTableDraft({
    denied,
    canPost: channel.isSuccess ? channel.data.canPost : undefined,
    knownRdbId: knownRdbId.current,
    currentRdbId: database?.id,
  });
  useLayoutEffect(() => {
    const scopeChanged =
      !!knownRdbId.current &&
      !!database?.id &&
      knownRdbId.current !== database.id;
    const lostWrite =
      wasWritable.current && channel.isSuccess && !channel.data.canPost;
    if (clearDraft) {
      postRequest.current?.abort();
      postRequest.current = null;
      submission.current = null;
      setBody("");
      setIsPrivate(false);
      setComposerError("");
      setCreatedChannelId(null);
      mentions.change("", []);
      if (denied || scopeChanged || lostWrite) {
        setRowFilter(null);
        setComposerAnchor(null);
        wasWritable.current = false;
      }
      if (lastChannelId.current) {
        clearTableChannelStoredDraft(p.session, lastChannelId.current);
        lastChannelId.current = null;
      }
      knownRdbId.current = database?.id ?? null;
      return;
    }
    if (channel.isSuccess && channel.data.canPost) wasWritable.current = true;
    if (database?.id) knownRdbId.current = database.id;
    if (channelId) lastChannelId.current = channelId;
  }, [
    clearDraft,
    channelId,
    channel.isSuccess,
    channel.data?.canPost,
    database?.id,
    denied,
    mentions.change,
    p.session,
  ]);

  const join = useMutation({
    mutationFn: (rdbId: string) => p.command(rdbCommands.join, { rdbId }),
    onMutate: () => setActionError(""),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({
          queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
        }),
        client.invalidateQueries({ queryKey: conversationsKey(p) }),
      ]),
    onError: async (error) => {
      if (accessDenied(error)) {
        window.dispatchEvent(new Event(historyAccessChanged));
        await Promise.all([
          client.resetQueries({
            queryKey: dataChannelKey(
              p,
              database?.id,
              schema,
              table,
              metricView,
            ),
          }),
          client.invalidateQueries({
            queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
          }),
        ]);
        return;
      }
      setActionError(errorMessage(error, "Couldn't join this database."));
    },
  });

  if (denied)
    return (
      <DataChannelBody
        size={size}
        targetName=""
        content={{ state: "no-access" }}
      />
    );
  if ((!database && list.isError) || (!channel.data && channel.isError))
    return (
      <DataChannelBody
        size={size}
        targetName={targetName}
        content={{ state: "error" }}
        onRetry={() => {
          void list.refetch();
          void channel.refetch();
        }}
      />
    );
  if (!database || !channel.data)
    return (
      <DataChannelBody
        size={size}
        targetName={targetName}
        content={{ state: "loading" }}
      />
    );

  const openPath = (level: DataChannelTarget["kind"]) => {
    if (level === "rdb")
      p.navigate({
        kind: "database",
        id: database.name,
        title: database.display_name,
      });
    else if (level === "schema" && schema !== undefined)
      p.navigate(schemaLocation(database.name, schema));
    else if (level === "table" && table !== undefined)
      p.navigate(tableLocation(database.name, schema, table));
    else if (level === "metric_view" && metricView !== undefined)
      p.navigate(metricViewLocation(database.name, metricView));
  };
  const copyLink = () => {
    void copyText(
      locationUrl(
        table !== undefined
          ? tableCommentsLocation(database.name, schema, table)
          : schema !== undefined
            ? schemaCommentsLocation(database.name, schema)
            : metricView !== undefined
              ? metricViewCommentsLocation(database.name, metricView)
              : databaseCommentsLocation(database.name),
      ).href,
    ).catch((err) => setActionError(errorMessage(err, "Couldn't copy link.")));
  };

  async function send() {
    if (
      sending.current ||
      busy ||
      uploads.busy ||
      !body.trim() ||
      !database ||
      !validTarget?.success ||
      !channel.data?.canPost
    )
      return;
    sending.current = true;
    setBusy(true);
    setComposerError("");
    const controller = new AbortController();
    postRequest.current = controller;
    try {
      const input = {
        data_channel: validTarget.data,
        ...(table !== undefined &&
          composerAnchor && { row_anchor: composerAnchor.anchor }),
        body,
        visibility: isPrivate ? ("private" as const) : ("public" as const),
        ...(mentions.files?.length && { file_mentions: mentions.files }),
        expectedWorkspaceId: p.session.workspace.id,
        expectedMemberId: p.session.member.id,
      };
      submission.current = nextTableSubmissionId(
        submission.current,
        input,
        createUuid,
      );
      const created = await p.command(
        conversationCommands.createThread,
        { ...input, id: submission.current.id },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      submission.current = null;
      mentions.change("", []);
      setBody("");
      setIsPrivate(false);
      if (!rowFilter) setComposerAnchor(null);
      setCreatedChannelId(created.channelId);
      await Promise.all([
        client.invalidateQueries({
          queryKey: dataChannelKey(p, database.id, schema, table, metricView),
        }),
        ...(table !== undefined
          ? [
              client.invalidateQueries({
                queryKey: [
                  "rdb",
                  p.session.workspace.id,
                  p.session.member.id,
                  "tables",
                  database.id,
                  schema,
                ],
              }),
              client.invalidateQueries({
                queryKey: [
                  "table-rows",
                  p.session.workspace.id,
                  p.session.member.id,
                ],
              }),
            ]
          : []),
        client.invalidateQueries({
          queryKey: conversationsKey(p),
        }),
      ]);
    } catch (err) {
      if (!controller.signal.aborted) {
        if (accessDenied(err)) {
          window.dispatchEvent(new Event(historyAccessChanged));
          await Promise.all([
            client.resetQueries({
              queryKey: dataChannelKey(
                p,
                database.id,
                schema,
                table,
                metricView,
              ),
            }),
            client.invalidateQueries({
              queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
            }),
          ]);
        }
        setComposerError(errorMessage(err, "Couldn't post comment."));
      }
    } finally {
      postRequest.current = null;
      sending.current = false;
      setBusy(false);
    }
  }

  const composerAnchorDisplay =
    table !== undefined && composerAnchor
      ? {
          table,
          primaryKey: formatComposerRowAnchor(
            composerAnchor.anchor,
            composerAnchor.summary,
          ),
          onRemove: () => setComposerAnchor(null),
        }
      : undefined;
  const rowFilterView =
    table !== undefined && rowFilter
      ? {
          primaryKey: formatRowAnchorKey(rowFilter.anchor),
          onClear: () => {
            const cleared = rowFilter.anchor;
            setRowFilter(null);
            setComposerAnchor((current) =>
              !body.trim() && current && sameRowAnchor(current.anchor, cleared)
                ? null
                : current,
            );
          },
        }
      : undefined;
  const openAnchoredRow = (anchor: RowAnchor) => {
    if (table === undefined || !rowCommentScope) return;
    if (!jumpToTableRow(rowCommentScope, anchor)) {
      rememberTableRowHighlight(rowCommentScope, anchor);
      p.navigate(tableLocation(database.name, schema, table));
    }
  };
  const useDraftComposer = shouldKeepTableDraftComposer({
    channelId,
    body,
    isPrivate,
    uploadsBusy: uploads.busy,
    sending: busy,
  });
  const footer = (content: ReactNode) => (
    <FrameFooter>
      {actionError && (
        <p role="alert" className="px-4 pt-2 text-xs text-destructive">
          {actionError}
        </p>
      )}
      {content}
    </FrameFooter>
  );
  const draftFooter = channel.data.canPost ? (
    <div inert={busy}>
      {composerError && (
        <p role="alert" className="px-4 text-sm text-destructive">
          {composerError}
        </p>
      )}
      <ReplyEditor
        session={p.session}
        command={p.command}
        navigate={p.navigate}
        size={size}
        contextBarContext="data-channel"
        rowAnchor={composerAnchorDisplay}
        channelId={channelId}
        value={body}
        onChange={setBody}
        mentions={mentions}
        uploads={uploads}
        label={`Comment on ${targetName}`}
        disabled={busy}
        isPrivate={isPrivate}
        onPrivateChange={setIsPrivate}
        onSend={() => void send()}
      />
    </div>
  ) : database.visibility === "public" ? (
    <DataChannelJoinBar
      databaseName={database.display_name}
      onJoin={() => {
        if (!join.isPending) join.mutate(database.id);
      }}
    />
  ) : null;

  return (
    <section ref={sectionRef} className="flex h-full min-h-0 flex-col">
      <FrameHeader>
        <div className="min-w-0 overflow-hidden">
          <DataChannelHeader
            layout={layout.header}
            target={
              table !== undefined
                ? {
                    kind: "table",
                    database: database.display_name,
                    schema,
                    table,
                  }
                : schema !== undefined
                  ? { kind: "schema", database: database.display_name, schema }
                  : metricView !== undefined
                    ? {
                        kind: "metric_view",
                        database: database.display_name,
                        metricView,
                      }
                    : { kind: "rdb", database: database.display_name }
            }
            onOpenPath={openPath}
            onCopyLink={copyLink}
          />
        </div>
      </FrameHeader>
      {channelId ? (
        <div className="min-h-0 flex-1">
          <Timeline
            {...p}
            location={{ kind: "channel", id: channelId, title: targetName }}
            dataDatabase={{
              id: database.id,
              displayName: database.display_name,
            }}
            dataTargetName={targetName}
            rowAnchorFilter={
              table !== undefined ? rowFilter?.anchor : undefined
            }
            composerRowAnchor={
              table !== undefined && composerAnchor && composerAnchorDisplay
                ? {
                    anchor: composerAnchor.anchor,
                    display: composerAnchorDisplay,
                  }
                : undefined
            }
            onRowAnchorPosted={() => {
              if (!rowFilter) setComposerAnchor(null);
            }}
            renderRowAnchor={
              table !== undefined
                ? (row) => {
                    const anchor = row.row_anchor;
                    if (!anchor) return null;
                    const rowDeleted = row.row_deleted === true;
                    return (
                      <RowThreadLabel
                        table={table}
                        primaryKey={formatRowAnchorKey(anchor)}
                        rowDeleted={rowDeleted}
                        onOpenRow={
                          rowDeleted ? undefined : () => openAnchoredRow(anchor)
                        }
                      />
                    );
                  }
                : undefined
            }
            renderDataChannel={({
              listing,
              composer,
              onShowNewThreads,
              state,
              tableTarget,
            }) => (
              <div className="flex h-full min-h-0 flex-col">
                <DataChannelBody
                  size={size}
                  targetName={targetName}
                  rowFilter={rowFilterView}
                  deletedMessage={
                    table !== undefined
                      ? tableTarget?.exists === false
                        ? `This table no longer exists in ${tableTarget.rdbDisplayName}.`
                        : undefined
                      : schemaDeleted
                        ? `This schema no longer exists in ${database.display_name}.`
                        : undefined
                  }
                  content={
                    state === "ready"
                      ? { state: "ready", threads: listing, onShowNewThreads }
                      : { state }
                  }
                />
                {!useDraftComposer && footer(composer)}
              </div>
            )}
          />
        </div>
      ) : (
        <DataChannelBody
          size={size}
          targetName={targetName}
          rowFilter={rowFilterView}
          content={{ state: "empty" }}
        />
      )}
      {useDraftComposer && footer(draftFooter)}
    </section>
  );
}

export function DataComments(p: ScreenProps) {
  const placement = useFramePlacement();
  const size: ThreadSize =
    placement === "split"
      ? "compact"
      : placement === "floating" || placement === "drawer"
        ? "floating"
        : "standard";
  const address =
    p.location.kind === "database-comments"
      ? p.location.id
        ? ([p.location.id] as const)
        : undefined
      : p.location.kind === "database-metric-view-comments"
        ? readMetricViewCommentsAddress(p.location.id)
        : readSchemaCommentsAddress(p.location.id);
  const { reportNotFound } = p;
  useLayoutEffect(() => {
    if (!address) reportNotFound?.();
  }, [address, reportNotFound]);
  if (!address)
    return (
      <DataChannelBody
        size={size}
        targetName=""
        content={{ state: "no-access" }}
      />
    );
  return (
    <TableCommentsContent
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        p.location.id,
      ])}
      p={p}
      databaseSlug={address[0]}
      {...(p.location.kind === "database-metric-view-comments" &&
      address[1] !== undefined
        ? { metricView: address[1] }
        : { schema: address[1] })}
    />
  );
}

export function TableComments(p: ScreenProps) {
  const placement = useFramePlacement();
  const size: ThreadSize =
    placement === "split"
      ? "compact"
      : placement === "floating" || placement === "drawer"
        ? "floating"
        : "standard";
  const address = readTableCommentsAddress(p.location.id);
  const { reportNotFound } = p;
  useLayoutEffect(() => {
    if (!address) reportNotFound?.();
  }, [address, reportNotFound]);
  if (!address)
    return (
      <DataChannelBody
        size={size}
        targetName=""
        content={{ state: "no-access" }}
      />
    );
  return (
    <TableCommentsContent
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        p.location.id,
      ])}
      p={p}
      databaseSlug={address[0]}
      schema={address[1]}
      table={address[2]}
    />
  );
}
