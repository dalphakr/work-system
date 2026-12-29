import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownView } from "@work-system/markdown";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  type FileAddress,
  fileAddress,
  fileCommentCommands,
} from "@work-system/protocol/file-comments";
import { Button } from "@work-system/ui/components/ui/button";
import {
  FileCommentQuote,
  type FileCommentsAction,
  FileCommentsBody,
  FileCommentsHeader,
  FileCommentsJoinBar,
  fileCommentsWindowHeader,
  fileNameOf,
} from "@work-system/ui/patterns/files/index";
import type { ReactNode } from "react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { CommandError, requestCommand, requestCommandOutput } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  FrameFooter,
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { isIPad } from "../../ipad/platform";
import { locationUrl } from "../../location-url";
import { createUuid } from "../../uuid";
import { conversationDraftStorage } from "../account/shell-storage";
import { key as conversationsKey } from "../conversations/data";
import type {
  PluginDraft,
  PluginDraftAuthor,
  PluginDraftReceiver,
} from "../conversations/plugin-composer";
import { Timeline } from "../conversations/timeline";
import { useUploads, withoutAttachment } from "../conversations/upload-queue";
import {
  commitPluginQuote,
  openPluginCommentQuote,
  type PluginCommentOrigin,
  pluginCommentOrigin,
} from "../plugins/comment-origin";
import {
  canWriteProjectFiles,
  file as documentFile,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  msg,
} from "./client";
import {
  type FileCommentDraft,
  fileCommentDraftKey,
  readFileCommentDraft,
  saveFileCommentDraft,
} from "./file-comment-draft";
import { useFileCommentPresence } from "./file-comment-presence";
import {
  addressKey,
  commentKey,
  draftQuote,
  forgetQuote,
  jumpToQuote,
  subscribeSurfaces,
  surface,
  useFileComments,
} from "./file-comment-state";
import { fileProjectQuery } from "./file-data";
import { eventPayload, fileEvent } from "./file-events";
import { usePluginCommentStatus } from "./plugin-comment-status";
import { documentText, type QuoteIndex } from "./quote-index";
import { ReplyEditor } from "./reply-editor";

const movedChannel = z.object({
  projectId: z.string(),
  channelId: z.string(),
  oldPath: z.string(),
  newPath: z.string(),
});
function accessDenied(error: unknown) {
  return error instanceof CommandError && [403, 404].includes(error.status);
}
const address = fileAddress.extend({
  workingCopy: z.boolean().optional(),
  ref: z.string().optional(),
  pinned: z.boolean().optional(),
  movedChannel: z
    .object({ id: z.string().min(1), path: fileAddress.shape.path })
    .optional(),
  quoteKey: z.string().optional(),
  pluginOrigin: pluginCommentOrigin.optional(),
});
export function FileComments(props: ScreenProps) {
  let ref: z.infer<typeof address> | undefined;
  try {
    ref = address.parse(JSON.parse(props.location.id ?? "{}"));
  } catch {}
  return ref ? (
    <Comments
      key={JSON.stringify([
        props.session.workspace.id,
        props.session.member.id,
        props.location.id,
      ])}
      {...props}
      file={{ projectId: ref.projectId, path: ref.path }}
      quoteKey={ref.quoteKey}
      pinned={!!(ref.pinned || ref.ref)}
      workingCopy={
        ref.pluginOrigin
          ? ref.pluginOrigin.target.fileSource === "local" &&
            !ref.pluginOrigin.target.ref
          : ref.workingCopy === true
      }
      pluginOrigin={ref.pluginOrigin}
      movedChannel={ref.movedChannel}
    />
  ) : (
    <p role="alert">Invalid file location.</p>
  );
}
async function readSource(file: FileAddress) {
  if (hasProjectRuntime()) {
    try {
      return documentFile.parse(await localCommand("local.files.read", file));
    } catch (e) {
      if (
        !(e instanceof LocalCommandError) ||
        !["not_connected", "folder_missing"].includes(e.code)
      )
        throw e;
    }
  }
  return requestCommandOutput(documentFile, "projects.files.read", file);
}
function FileProbe({
  file,
  scope,
  update,
}: {
  file: FileAddress;
  scope: string;
  update: (value: QuoteIndex | null) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ["file-comment-source", scope],
    queryFn: () => readSource(file),
    refetchInterval: 3000,
  });
  useLayoutEffect(() => {
    update(
      root.current && q.data?.encoding === "utf8"
        ? documentText(root.current, q.data.content).index
        : null,
    );
  }, [q.data, update]);
  if (q.data?.encoding !== "utf8") return null;
  return (
    <div hidden ref={root}>
      {/\.md$/i.test(file.path) ? (
        <MarkdownView source={q.data.content} />
      ) : (
        <pre>{q.data.content}</pre>
      )}
    </div>
  );
}
// Keep the live editor in the frame across a Drawer → split transition.
// Moving the footer into a different portal would lose the IME and selection.
function TabletCommentFooter({ children }: { children: ReactNode }) {
  const placement = useFramePlacement();
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<{ anchor: number; head: number } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    const field = () =>
      root.current?.querySelector<
        HTMLElement & {
          editor?: {
            view: {
              posAtDOM: (node: Node, offset: number) => number;
              domAtPos: (position: number) => { node: Node; offset: number };
            };
            state: {
              selection: { anchor: number; head: number };
              doc: { content: { size: number } };
            };
            commands: {
              focus: () => boolean;
              setTextSelection: (range: {
                from: number;
                to: number;
              }) => boolean;
            };
          };
        }
      >('[contenteditable="true"]');
    if (placement === "split") {
      const range = pending.current;
      pending.current = undefined;
      const input = field();
      if (!input?.editor || !range) return;
      input.editor.commands.focus();
      // WebKit resets the native caret when the editor moves into the split.
      // Apply the saved model offsets after Tiptap's deferred focus.
      const frame = requestAnimationFrame(() => {
        const active = input.editor;
        if (!active || !input.isConnected || !input.matches(":focus")) return;
        if (Math.max(range.anchor, range.head) > active.state.doc.content.size)
          return;
        active.commands.setTextSelection({
          from: range.anchor,
          to: range.head,
        });
        const start = active.view.domAtPos(range.anchor),
          end = active.view.domAtPos(range.head);
        document
          .getSelection()
          ?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
      });
      return () => cancelAnimationFrame(frame);
    }
    // Capture the selection before the header takes focus. DOM Ranges collapse
    // when a frame is moved, so retain only offsets within this file's editor.
    const panel = root.current?.closest(
      '[data-slot="drawer-tab"], [data-slot="floating-tab-dialog"]',
    );
    if (!panel) return;
    const remember = (event: Event) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest('button[aria-label="Open in split view"]')
      )
        return;
      const input = field(),
        active = input?.editor;
      if (!input || !active) return;
      const selected = document.getSelection();
      const { anchor, head } = active.state.selection;
      pending.current =
        selected?.anchorNode &&
        selected.focusNode &&
        input.contains(selected.anchorNode) &&
        input.contains(selected.focusNode)
          ? {
              anchor: active.view.posAtDOM(
                selected.anchorNode,
                selected.anchorOffset,
              ),
              head: active.view.posAtDOM(
                selected.focusNode,
                selected.focusOffset,
              ),
            }
          : { anchor, head };
    };
    panel.addEventListener("pointerdown", remember, true);
    panel.addEventListener("keydown", remember, true);
    return () => {
      panel.removeEventListener("pointerdown", remember, true);
      panel.removeEventListener("keydown", remember, true);
    };
  }, [placement]);
  return (
    <div ref={root} data-ipad-file-comment="">
      {children}
    </div>
  );
}

function Comments(
  props: ScreenProps & {
    file: FileAddress;
    quoteKey?: string;
    pinned: boolean;
    pluginOrigin?: PluginCommentOrigin;
    workingCopy: boolean;
    movedChannel?: { id: string; path: string };
  },
) {
  const placement = useFramePlacement(),
    layout = frameLayouts(placement),
    size =
      placement === "drawer" || placement === "split"
        ? "compact"
        : placement === "floating"
          ? "floating"
          : "standard";
  const project = useQuery(
    fileProjectQuery(props.session, props.file.projectId),
  );
  const quoteRequest = useRef<AbortController | null>(null);
  const postRequest = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      quoteRequest.current?.abort();
      postRequest.current?.abort();
    },
    [],
  );
  const [pluginQuoteKey, setPluginQuoteKey] = useState(
    props.pluginOrigin ? props.quoteKey : undefined,
  );
  const scope = addressKey(props.session, props.file);
  const [draft, setDraft] = useState<FileCommentDraft>(() => ({
    body: "",
    privatePost: false,
    anchor: draftQuote(scope, props.quoteKey),
    mentions: [],
  }));
  const currentDraft = useRef(draft);
  const ownSnapshot = useRef<{ key: string; raw: string | null }>(null);
  const [loadedKey, setLoadedKey] = useState<string>();
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const pluginText = useRef(false);
  const submission = useRef<{ id: string; payload: string } | null>(null),
    sending = useRef(false),
    editor = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false),
    [draftedBy, setDraftedBy] = useState<PluginDraftAuthor>(),
    [error, setError] = useState(""),
    [posted, setPosted] = useState<{ path: string; channelId: string } | null>(
      null,
    );
  const client = useQueryClient(),
    q = useFileComments(
      props.session,
      props.movedChannel
        ? { ...props.file, path: props.movedChannel.path }
        : props.file,
      !props.movedChannel && props.workingCopy,
      props.movedChannel?.id,
    );
  const storage = useMemo(
    () => conversationDraftStorage(props.session),
    [props.session],
  );
  // A pinned read can have its own Git permission, which fileChannel.get
  // does not verify. Plugin anchors can also carry arbitrary private data.
  const ordinary = !props.pinned && !props.pluginOrigin && !props.movedChannel;
  const deleted = q.data?.pathState === "deleted";
  const draftSource = props.workingCopy
    ? q.localDraftSource
    : !deleted && project.data?.defaultBranch
      ? { defaultBranch: project.data.defaultBranch }
      : undefined;
  const draftKey =
    ordinary && q.address && draftSource
      ? fileCommentDraftKey(props.session, props.file, q.address, draftSource)
      : undefined;
  const mayPostHere =
    project.isFetchedAfterMount &&
    !project.error &&
    project.data?.id === props.file.projectId &&
    canWriteProjectFiles(project.data) &&
    (!props.workingCopy || q.localSourceChecked) &&
    q.isFetchedAfterMount &&
    !q.error &&
    q.data?.canPost === true;
  const draftVisible =
    !ordinary ||
    (mayPostHere &&
      (draftKey
        ? loadedKey === draftKey
        : !loadedKey &&
          (!props.quoteKey || (props.workingCopy && q.localFile))));
  const authorizedKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    authorizedKey.current = mayPostHere ? draftKey : undefined;
    if (
      ownSnapshot.current &&
      ownSnapshot.current.key !== authorizedKey.current
    )
      postRequest.current?.abort();
    return () => {
      authorizedKey.current = undefined;
    };
  }, [mayPostHere, draftKey]);
  const { body, privatePost, anchor } = draftVisible
    ? draft
    : { body: "", privatePost: false, anchor: null };
  useLayoutEffect(() => {
    if (!mayPostHere || !draftKey || ownSnapshot.current?.key === draftKey)
      return;
    const { raw, draft: saved } = readFileCommentDraft(draftKey, storage);
    // A new selection may open the same file while it already has a draft.
    // Resume that draft as a unit, including a previously removed quote.
    const next = saved ?? {
      body: "",
      privatePost: false,
      anchor: draftQuote(scope, props.quoteKey, draftKey),
      mentions: [],
    };
    currentDraft.current = next;
    ownSnapshot.current = { key: draftKey, raw };
    pluginText.current = false;
    submission.current = null;
    setDraftedBy(undefined);
    setDraft(next);
    setLoadedKey(draftKey);
    if (!next.anchor || saved) {
      if (saved) forgetQuote(props.quoteKey);
      setDraftSaveFailed(false);
      return;
    }
    const written = saveFileCommentDraft(draftKey, storage, raw, next);
    if (written) {
      ownSnapshot.current.raw = written.raw;
      forgetQuote(props.quoteKey);
    }
    setDraftSaveFailed(!written);
  }, [mayPostHere, draftKey, storage, scope, props.quoteKey]);

  function updateDraft(patch: Partial<FileCommentDraft>, save = true) {
    const owned = ownSnapshot.current;
    if (
      (draftKey || owned) &&
      (!owned || owned.key !== draftKey || owned.key !== authorizedKey.current)
    )
      return;
    const next = { ...currentDraft.current, ...patch };
    currentDraft.current = next;
    setDraft(next);
    if (!save || (pluginText.current && next.body.trim())) return;
    pluginText.current = false;
    if (!owned || owned.key !== draftKey) return;
    const written = saveFileCommentDraft(owned.key, storage, owned.raw, next);
    if (written) owned.raw = written.raw;
    setDraftSaveFailed(!written);
  }
  const uploads = useUploads(
    props,
    body,
    false,
    draftKey && draftVisible
      ? {
          storage,
          remove: (id) =>
            updateDraft({
              body: withoutAttachment(currentDraft.current.body, id),
            }),
        }
      : undefined,
  );
  const existing =
    q.data?.channelId ??
    (posted && posted.path === q.address?.path ? posted.channelId : null);
  const channelId = props.movedChannel?.id ?? existing;
  // The server hides a file channel from a reader once its last visible
  // thread is deleted, so the Timeline reports that channel as missing. Read
  // the file discussion again instead: it returns the empty state, or the
  // denial when the reader lost access to the file. The Timeline's cached
  // 404 is dropped so a new comment in the same channel loads fresh.
  const [recheckingChannel, setRecheckingChannel] = useState<string | null>(
    null,
  );
  const refetchComments = q.refetch;
  const session = props.session;
  const recheckChannel = useCallback(() => {
    if (!existing) return;
    setPosted(null);
    setRecheckingChannel(existing);
    void refetchComments().finally(() => {
      const conversations = conversationsKey({ session });
      client.removeQueries({
        queryKey: [...conversations, "channel", existing],
      });
      client.removeQueries({
        queryKey: [...conversations, "list", false, existing],
      });
      setRecheckingChannel(null);
    });
  }, [client, existing, session, refetchComments]);
  const useFileFooter =
    !existing ||
    !!pluginQuoteKey ||
    !!anchor ||
    !!body ||
    privatePost ||
    uploads.busy ||
    busy ||
    (ordinary && (!mayPostHere || (!!draftKey && !draftVisible)));
  const trackingPath = props.movedChannel?.path ?? q.address?.path;
  const readError = q.error ?? project.error;
  const confirmedDenial =
    accessDenied(q.currentError) ||
    (project.isFetchedAfterMount && accessDenied(project.error));
  const readablePath =
    !readError && project.data && q.isFetchedAfterMount && q.data
      ? (props.movedChannel?.path ?? props.file.path)
      : undefined;
  const presence = useFileCommentPresence(props.session, props.location, {
    readable:
      !!readablePath &&
      project.isFetchedAfterMount &&
      !!q.data?.channelId &&
      q.data.threadCount > 0,
    defaultBranch: project.data?.defaultBranch,
  });
  const missingBranch =
    presence.state === "missing" ? presence.branch : undefined;
  const { setTitle, reportNotFound } = props;
  useLayoutEffect(() => {
    if (confirmedDenial) reportNotFound?.();
    else if (readablePath)
      setTitle(`${fileNameOf(readablePath)} | Comments`, "message-circle");
  }, [confirmedDenial, readablePath, reportNotFound, setTitle]);
  const lastChannel = useRef<{ id: string; path: string } | null>(null);
  useLayoutEffect(() => {
    if (!trackingPath || q.error || project.error) {
      lastChannel.current = null;
      return;
    }
    // Polling the old path may return an empty discussion before the rename event.
    // Remember its identity only for routing. Content and posting use the live query.
    if (channelId) lastChannel.current = { id: channelId, path: trackingPath };
    const previous = lastChannel.current;
    if (!previous || previous.path !== trackingPath) {
      lastChannel.current = null;
      return;
    }
    const trackingId = previous.id;
    function moved(e: Event) {
      const change = movedChannel.safeParse(
        eventPayload(e, props.session, "fileChannel.pathChanged"),
      ).data;
      if (
        !change ||
        change.projectId !== props.file.projectId ||
        change.oldPath !== trackingPath ||
        change.channelId !== trackingId
      )
        return;
      const origin = props.pluginOrigin;
      const followsPath =
        !props.workingCopy &&
        !origin?.target.ref &&
        props.file.path === change.oldPath;
      // The old location can be denied and unmounted during this same event.
      // The destination owns the fresh read and only renders the original channel.
      props.navigate(
        {
          kind: "fileComments",
          id: JSON.stringify({
            projectId: change.projectId,
            path: followsPath ? change.newPath : props.file.path,
            movedChannel: { id: trackingId, path: change.newPath },
            workingCopy: props.workingCopy,
            pluginOrigin:
              followsPath && origin?.target.filePath === change.oldPath
                ? {
                    ...origin,
                    target: { ...origin.target, filePath: change.newPath },
                  }
                : origin,
          }),
          title: "Comments",
        },
        { target: "current" },
      );
    }
    window.addEventListener(fileEvent, moved);
    return () => window.removeEventListener(fileEvent, moved);
  }, [
    channelId,
    trackingPath,
    q.error,
    project.error,
    props.workingCopy,
    props.pluginOrigin,
    props.file.projectId,
    props.file.path,
    props.navigate,
    props.session,
  ]);
  const shared = useSyncExternalStore(subscribeSurfaces, () => surface(scope));
  const pluginOutdated = usePluginCommentStatus(
    props.pluginOrigin,
    props.session,
    props.file,
  );
  const [probe, setProbe] = useState<QuoteIndex | null>(null);
  const outdatedThreads = useMemo(() => {
    if (props.pluginOrigin) return pluginOutdated;
    const index = shared ?? probe;
    if (!index) return undefined;
    const ids = new Set<string>();
    for (const { threadId, anchor } of q.data?.anchors ?? []) {
      if ("quote" in anchor && !index.find(anchor)) ids.add(threadId);
    }
    return ids;
  }, [props.pluginOrigin, pluginOutdated, shared, probe, q.data?.anchors]);
  useEffect(() => {
    if (!anchor) return;
    const frame = requestAnimationFrame(() =>
      editor.current
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [anchor, q.isPending]);
  // 07 AG-06: until the comment channel exists (or while this field holds a
  // quote or text), the first-comment field takes an unconnected app's draft.
  // Sending creates the channel with fileComment.ensure.
  const receivePluginDraft = useEffectEvent(
    async (
      draft: PluginDraft,
      signal: AbortSignal,
    ): ReturnType<PluginDraftReceiver> => {
      const text = draft.markdown;
      if (
        signal.aborted ||
        !text.trim() ||
        sending.current ||
        busy ||
        (pluginQuoteKey && !anchor) ||
        !q.data?.canPost
      )
        return { status: "unavailable" };
      pluginText.current = true;
      const previous = currentDraft.current.body;
      updateDraft({ body: previous.trim() ? `${previous}\n\n${text}` : text });
      setDraftedBy(draft.plugin);
      requestAnimationFrame(() => {
        if (!signal.aborted)
          editor.current
            ?.querySelector<HTMLElement>('[contenteditable="true"]')
            ?.focus();
      });
      return { status: "drafted" };
    },
  );
  const registerDraftReceiver =
    useFileFooter && draftVisible && !readError && q.data?.canPost
      ? props.registerPluginDraftReceiver
      : undefined;
  useEffect(() => {
    if (!registerDraftReceiver) return;
    return registerDraftReceiver((draft, lifetime) =>
      receivePluginDraft(draft, lifetime),
    );
  }, [registerDraftReceiver]);
  if (readError) {
    return (
      <FileCommentsBody
        size={size}
        path={props.file.path}
        content={{ state: accessDenied(readError) ? "no-access" : "error" }}
        retrying={q.retryingRead || project.isFetching}
        onRetry={() => {
          void q.retryRead?.();
          void project.refetch();
        }}
      />
    );
  }
  if (props.movedChannel && !q.data)
    return (
      <FileCommentsBody size={size} path="" content={{ state: "loading" }} />
    );
  function openFile(jump?: string) {
    if (jump && jumpToQuote(scope, jump)) return;
    props.navigate(
      {
        kind: "file",
        id: JSON.stringify({ ...props.file, jump }),
        title: props.file.path.split("/").at(-1),
      },
      { target: "current" },
    );
  }
  async function send() {
    if (
      sending.current ||
      (pluginQuoteKey && !anchor) ||
      busy ||
      uploads.busy ||
      !draftVisible ||
      !body.trim() ||
      !q.address ||
      !q.data?.canPost
    )
      return;
    sending.current = true;
    setBusy(true);
    setError("");
    const openedDraft = ownSnapshot.current;
    const sentSnapshot = openedDraft && { ...openedDraft };
    const controller = new AbortController();
    postRequest.current = controller;
    try {
      const file = q.address;
      const input = {
        file,
        fileAnchor: anchor ?? undefined,
        visibility: privatePost ? ("private" as const) : ("public" as const),
        body,
        file_mentions: draft.mentions,
        expectedWorkspaceId: props.session.workspace.id,
        expectedMemberId: props.session.member.id,
      };
      const payload = JSON.stringify([pluginQuoteKey, input]);
      if (submission.current?.payload !== payload)
        submission.current = { id: createUuid(), payload };
      const requestId = submission.current.id;
      if (pluginQuoteKey) {
        const comment = {
          requestId,
          body,
          isPrivate: privatePost,
          ...(input.file_mentions.length && {
            file_mentions: input.file_mentions,
          }),
        };
        await commitPluginQuote(
          pluginQuoteKey,
          props.session,
          props.file,
          comment,
          controller.signal,
        );
      } else {
        const { channelId } = props.movedChannel
          ? { channelId: props.movedChannel.id }
          : await props.command(
              fileCommentCommands.ensure,
              file,
              controller.signal,
            );
        await props.command(
          conversationCommands.createThread,
          { ...input, channelId, id: requestId },
          controller.signal,
        );
        setPosted({ channelId, path: file.path });
      }
      controller.signal.throwIfAborted();
      setPluginQuoteKey(undefined);
      submission.current = null;
      forgetQuote(props.quoteKey);
      const cleared = { privatePost, anchor: null, body: "", mentions: [] };
      // A successful send owns the version it sent, even if access was lost
      // while the reply was in flight. It must not clear a newer draft.
      const written =
        sentSnapshot &&
        saveFileCommentDraft(
          sentSnapshot.key,
          storage,
          sentSnapshot.raw,
          cleared,
        );
      if (ownSnapshot.current === openedDraft) {
        if (written && openedDraft) openedDraft.raw = written.raw;
        currentDraft.current = cleared;
        pluginText.current = false;
        setDraft(cleared);
        setDraftedBy(undefined);
        setDraftSaveFailed(false);
      }
      await client.invalidateQueries({
        queryKey: commentKey(props.session, q.address),
      });
    } catch (e) {
      if (!controller.signal.aborted) setError(msg(e));
    } finally {
      postRequest.current = null;
      sending.current = false;
      setBusy(false);
    }
  }
  function quote(threadId: string) {
    const item = q.data?.anchors.find((a) => a.threadId === threadId);
    if (!item) return null;
    const value = item.anchor;
    return (
      <FileCommentQuote
        text={"quote" in value ? value.quote : value.label}
        outdated={outdatedThreads?.has(threadId)}
        onOpen={() => {
          quoteRequest.current?.abort();
          if (!props.pluginOrigin) return openFile(threadId);
          const controller = new AbortController();
          quoteRequest.current = controller;
          void openPluginCommentQuote(
            props.pluginOrigin,
            props.file,
            threadId,
            props.session,
            props.navigate,
            controller.signal,
          ).catch((e) => {
            if (!controller.signal.aborted) setError(msg(e));
          });
        }}
      />
    );
  }

  const name = project.data?.name ?? "",
    label = `Comment on ${fileNameOf(props.file.path)}`;
  async function join() {
    if (busy) return;
    setBusy(true);
    try {
      await requestCommand("projects.join", {
        projectId: props.file.projectId,
      });
      await Promise.all([
        q.refetch(),
        project.refetch(),
        client.invalidateQueries({ queryKey: ["local-projects"] }),
        client.invalidateQueries({ queryKey: conversationsKey(props) }),
      ]);
      setError("");
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }
  const joinBar = (
    <FileCommentsJoinBar projectName={name} onJoinProject={() => void join()} />
  );
  const Footer = isIPad() ? TabletCommentFooter : FrameFooter;
  function footer(content: ReactNode) {
    return (
      <Footer>
        {q.data?.canPost ? (
          content
        ) : project.data?.role === null && !project.data.archived ? (
          joinBar
        ) : project.data?.role &&
          !project.data.archived &&
          project.data.access !== "granted" ? (
          <p role="status" className="px-3 py-2 text-sm">
            You can post after you get access to {project.data.repository}.{" "}
            <Button
              variant="link"
              onClick={() =>
                props.navigate({
                  kind: "project",
                  id: props.file.projectId,
                  title: project.data?.name,
                })
              }
            >
              Open project
            </Button>
          </p>
        ) : null}
        {error && <p role="alert">{error}</p>}
      </Footer>
    );
  }
  const fileFooter = (
    <div ref={editor} className="grid gap-2" inert={busy}>
      {anchor && (
        <div className="flex gap-2">
          <blockquote className="line-clamp-2 border-l-2 px-2">
            {"quote" in anchor ? anchor.quote : anchor.label}
          </blockquote>
          <Button
            aria-label="Remove quote"
            size="sm"
            variant="ghost"
            onClick={() => {
              forgetQuote(props.quoteKey);
              setPluginQuoteKey(undefined);
              updateDraft({ anchor: null });
            }}
          >
            ×
          </Button>
        </div>
      )}
      {pluginQuoteKey && !anchor && (
        <p role="alert">Open the original file to comment.</p>
      )}
      <ReplyEditor
        session={props.session}
        command={props.command}
        navigate={props.navigate}
        projectId={props.file.projectId}
        channelId={channelId}
        uploads={uploads}
        mentions={{
          files: draftVisible ? draft.mentions : undefined,
          change: (markdown, files) => {
            if (currentDraft.current.body === markdown)
              updateDraft({ mentions: files });
          },
        }}
        value={body}
        onChange={(value) => {
          // The editor reports the matching resolved file mentions immediately after the body.
          updateDraft({ body: value, mentions: [] }, false);
          if (!value.trim()) setDraftedBy(undefined);
        }}
        draftedBy={draftedBy}
        label={label}
        disabled={busy || q.isPending || (!!pluginQuoteKey && !anchor)}
        onSend={() => void send()}
        isPrivate={privatePost}
        onPrivateChange={(value) => updateDraft({ privatePost: value })}
      />
      {draftSaveFailed && (
        <p role="alert" className="px-3 py-2 text-sm">
          Couldn't save this draft on this device.
        </p>
      )}
    </div>
  );
  const headerProps = {
    projectName: name,
    path: props.file.path,
    onAction: (a: FileCommentsAction) => {
      if (a === "open-file") openFile();
      else
        void copyText(
          locationUrl(
            {
              kind: "fileComments",
              id: JSON.stringify({
                ...props.file,
                workingCopy: props.workingCopy,
                movedChannel: props.movedChannel,
                pluginOrigin: props.pluginOrigin,
              }),
            },
            project.data?.identifier,
          ).href,
        ).catch((e) => setError(msg(e)));
    },
  };
  const slots =
    layout.header === "wide"
      ? undefined
      : fileCommentsWindowHeader({ ...headerProps, layout: layout.header });
  return (
    <section className="flex h-full min-h-0 flex-col [&_[data-slot=file-comments]_.thread-posts>[data-slot=date-divider]:first-child]:mt-4">
      <FrameHeader>
        {slots?.header ?? <FileCommentsHeader {...headerProps} layout="wide" />}
      </FrameHeader>
      {slots && <FrameHeaderAction>{slots.moreAction}</FrameHeaderAction>}

      {!props.pluginOrigin &&
        !shared &&
        q.data?.anchors.some((a) => "quote" in a.anchor) && (
          <FileProbe file={props.file} scope={scope} update={setProbe} />
        )}
      {existing && recheckingChannel !== existing ? (
        <Timeline
          {...props}
          reportNotFound={recheckChannel}
          renderThreadQuote={quote}
          outdatedFileComments={outdatedThreads}
          renderFileChannel={({ listing, composer, onShowNewThreads }) => (
            <>
              <FileCommentsBody
                path={props.file.path}
                size={size}
                missingOnBranch={deleted ? undefined : missingBranch}
                deletedOnBranch={
                  missingBranch && deleted
                    ? project.data?.defaultBranch
                    : undefined
                }
                content={{ state: "ready", threads: listing, onShowNewThreads }}
              />
              {!useFileFooter && footer(composer)}
            </>
          )}
          location={{ kind: "channel", id: existing, title: props.file.path }}
        />
      ) : (
        <FileCommentsBody
          path={props.file.path}
          size={size}
          content={{
            state: q.isPending || recheckingChannel ? "loading" : "empty",
          }}
        />
      )}
      {useFileFooter &&
        !q.isPending &&
        footer(draftVisible ? fileFooter : null)}
    </section>
  );
}
