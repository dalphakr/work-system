import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownFileProvider, MarkdownView } from "@work-system/markdown";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { relativeTime } from "@work-system/ui/lib/date-time";
import {
  CircleAlertIcon,
  FileTextIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
  RotateCwIcon,
  Undo2Icon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { messageOf, RequestError, type Thread, unavailable } from "./api";
import { DocumentBody } from "./body";
import {
  canEditSummary,
  replySources,
  type SummaryDraft,
  type SummaryPart,
  summarySections as sections,
  summaryContent,
  summaryDraft,
  summaryLinks,
  summaryRequest,
  validSummary,
  writtenMessages,
} from "./context-summary";
import { EmptyList } from "./foundation-list";
import { internalLink, readerAddress } from "./links";
import { usePostedMentions } from "./posted-mentions";
import { readableBranch, visibleTo } from "./private-threads";
import { useOpenLink } from "./reader-navigation";
import { replyPages, visibleReplies } from "./reply-pages";
import { useContextActions } from "./thread-context-actions";
import { ContextEditor, ContextEditorBar } from "./thread-context-editor";
import { useContextReset } from "./thread-context-reset";
import { ContextByline, ContextReadout } from "./thread-context-sources";
import { LineTabs } from "./timeline";
import { Header, Page } from "./ui";
import { useApp, usePeople, useRead, useScreenState } from "./workspace";
import "./thread-context.css";

function Skeleton() {
  return (
    <>
      <div className="ctx-status ctx-skel" aria-hidden>
        <div className="ctx-line">
          <span className="f-skel" style={{ width: "44%" }} />
        </div>
        <div className="ctx-line">
          <span className="f-skel" style={{ width: "63%" }} />
        </div>
      </div>
      <div className="ctx-body ctx-skel" aria-hidden>
        {[96, 88, 92, 70].map((width) => (
          <span className="f-skel" key={width} style={{ width: `${width}%` }} />
        ))}
      </div>
    </>
  );
}

const sourceTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// Summaries are their own Markdown, with no file ordinals from the post.
// Resolve a project link through the reader only when the person opens it.
const ContextText = memo(function ContextText({
  summary,
  original,
  thread,
  messages,
  replies,
}: {
  replies?: Thread[];
  messages?: ReturnType<typeof writtenMessages>;
  summary?: string;
  original?: string;
  thread: Thread;
}) {
  const { api, me, go } = useApp();
  const { people } = usePeople();
  const open = useOpenLink();
  const root = useRef<HTMLDivElement>(null);
  const mention = usePostedMentions(
    root,
    people,
    !original && !replies && !!summary,
  );
  if (!summary && !original && !replies?.length) return null;
  return (
    <div
      ref={root}
      className="ctx-body m-markdown"
      data-posted-mentions={mention ? "" : undefined}
      onClickCapture={mention}
    >
      {original ? (
        <article>
          <ContextByline post={thread} people={people} />
          <DocumentBody source={original} thread={thread} />
        </article>
      ) : replies ? (
        <ol className="ctx-written" aria-label="Replies, as sent">
          {replies.map((reply) => (
            <li key={reply.id}>
              <ContextByline post={reply} people={people} />
              <DocumentBody source={reply.body} thread={reply} />
            </li>
          ))}
        </ol>
      ) : (
        <MarkdownFileProvider
          value={{
            origin: api.origin,
            allowDrawer: false,
            onOpenUrl: open,
            renderIsolatedFrame: () => null,
            resolveMemberMention(id) {
              const member = people.get(id);
              return (
                member && {
                  name: member.name,
                  isSelf: member.id === me.member.id,
                }
              );
            },
            renderReference(ref) {
              if (ref.kind !== "link") return;
              const address = readerAddress(ref.target, api.origin);
              if (address?.kind === "file")
                return (
                  <button
                    className="ctx-file"
                    type="button"
                    onClick={() => open(ref.target)}
                  >
                    <FileTextIcon size={14} strokeWidth={1.75} aria-hidden />
                    {ref.label ?? address.file.path.split("/").at(-1)}
                  </button>
                );
              const channel = /^channel:\/\/([\w-]+)$/.exec(ref.target)?.[1];
              const route = internalLink(ref.target, api.origin);
              if (channel || route || address)
                return (
                  <button
                    type="button"
                    className="ctx-link"
                    onClick={() =>
                      channel
                        ? go({ kind: "channel", id: channel })
                        : open(ref.target)
                    }
                  >
                    {ref.label}
                  </button>
                );
            },
          }}
        >
          {messages ? (
            <ol className="ctx-written" aria-label="Earlier messages, as sent">
              {messages.map(({ threadId, author, postedAt, body }) => (
                <li key={threadId}>
                  <p className="ctx-written-meta">
                    <b>{author}</b>
                    <time dateTime={postedAt}>
                      {sourceTime.format(new Date(postedAt))}
                    </time>
                  </p>
                  <MarkdownView
                    source={summaryLinks(body).markdown}
                    taskCheckboxesDisabled
                  />
                </li>
              ))}
            </ol>
          ) : (
            <MarkdownView
              source={summaryLinks(summary ?? "").markdown}
              taskCheckboxesDisabled
            />
          )}
        </MarkdownFileProvider>
      )}
    </div>
  );
});

function failureReason(error: unknown) {
  return error instanceof RequestError
    ? messageOf(error)
    : "Can't reach the server.";
}

function ContextProblem({
  message,
  error,
  retry,
}: {
  message: string;
  error: unknown;
  retry?: string;
}) {
  const reason = failureReason(error);
  return (
    <div className="ctx-problem" role="alert">
      <CircleAlertIcon size={16} strokeWidth={2} aria-hidden />
      <span>
        {[message, reason !== message && reason].filter(Boolean).join(" ")}
        {retry && <span className="ctx-next">{retry}</span>}
      </span>
    </div>
  );
}

export function ThreadContext({ id }: { id: string }) {
  const [closed, setClosed] = useScreenState("context-closed", false);
  if (closed)
    return (
      <Page header={<Header title="Thread" />} className="ctx-denied">
        <div role="alert" className="f-empty" data-fill>
          <LockKeyholeIcon size={24} strokeWidth={1.75} aria-hidden />
          <b>This page doesn't exist or you don't have access.</b>
        </div>
      </Page>
    );
  return <ContextReader key={id} id={id} setClosed={setClosed} />;
}

function ContextReader({
  id,
  setClosed,
}: {
  id: string;
  setClosed: (closed: boolean) => void;
}) {
  const { api, me, go, close } = useApp();
  const cache = useQueryClient();
  const [initial, setInitial] = useState<SummaryDraft>();
  const draft = useRef<SummaryDraft | undefined>(undefined);
  const [valid, setValid] = useState<boolean>();
  const [part, setPart] = useScreenState<SummaryPart>(
    "context-part",
    "preceding",
  );
  const scroll = useRef<HTMLDivElement>(null);
  const detail = useRead(c.getThread, { threadId: id });
  const thread = detail.data?.thread;
  const hidden = !!(
    thread?.deletedAt ||
    thread?.type === "activity" ||
    (detail.data && !readableBranch(detail.data, me.member.id))
  );
  const channel = useRead(
    c.getChannel,
    { channelId: thread?.channelId ?? "" },
    !!thread && !hidden,
  );
  const read = useRead(
    contextCommands.getThread,
    summaryRequest(id, part, thread?.isPrivate),
    !!thread && !hidden,
  );
  const { people } = usePeople();
  const actions = useContextActions(id, part, channel.data, read.data);
  const denied =
    hidden ||
    actions.denied ||
    (read.data && read.data.threadId !== id) ||
    (thread && thread.id !== id) ||
    (thread && channel.data && channel.data.id !== thread.channelId) ||
    [detail.error, channel.error, read.error].some(unavailable);

  const showReplies =
    !denied &&
    !!thread &&
    !!channel.data &&
    part === "following" &&
    read.data?.summaries.following === null;
  const replies = useInfiniteQuery({
    ...replyPages(api, id, null, thread && thread.replyCount > 40 ? 100 : 40),
    enabled: showReplies,
  });
  const revoked = denied || (showReplies && unavailable(replies.error));
  useLayoutEffect(() => {
    if (!revoked) return;
    // Retire the reader and its editor. Popping here would briefly restore
    // the previous thread and its cached title before access is rechecked.
    close();
    setClosed(true);
    const scope = { threadId: id };
    cache.removeQueries({
      queryKey: ["chat", contextCommands.getThread.name, scope],
    });
    cache.removeQueries({ queryKey: ["chat", c.getThread.name, scope] });
    cache.removeQueries({ queryKey: ["chat", c.listReplies.name, id] });
  }, [revoked, close, setClosed, cache, id]);

  // A short, unsummarized discussion usually already has this page cached.
  // Follow the original cursors if the server returned more than one page.
  const { hasNextPage, isFetching, isSuccess, fetchNextPage } = replies;
  useEffect(() => {
    if (showReplies && isSuccess && hasNextPage && !isFetching)
      void fetchNextPage({ cancelRefetch: false });
  }, [showReplies, isSuccess, hasNextPage, isFetching, fetchNextPage]);
  const rows = useMemo(
    () =>
      showReplies && thread && !hasNextPage
        ? replySources(
            thread,
            visibleReplies(replies.data?.pages).filter((row) =>
              visibleTo(row, me.member.id),
            ),
          )
        : undefined,
    [showReplies, thread, hasNextPage, replies.data?.pages, me.member.id],
  );

  const content =
    read.data && thread
      ? summaryContent(read.data, part, thread.body)
      : undefined;
  const saved = content?.saved;
  const messages = useMemo(
    () => (part === "preceding" ? writtenMessages(read.data) : undefined),
    [part, read.data],
  );
  const author = saved?.editedBy && people.get(saved.editedBy);
  const editable =
    !revoked &&
    !!thread &&
    !thread.isPrivate &&
    canEditSummary(channel.data, read.data, part);
  const editing = editable && initial;
  const confirmReset = useContextReset(
    part,
    editable && !editing && !actions.pending ? saved : undefined,
    actions.run,
  );
  useLayoutEffect(() => {
    if (!editing) {
      draft.current = undefined;
      if (initial) setInitial(undefined);
      return;
    }
    draft.current = editing;
    const back = (event: Event) => {
      event.preventDefault();
      setInitial(undefined);
    };
    window.addEventListener("reader-back", back);
    return () => {
      draft.current = undefined;
      window.removeEventListener("reader-back", back);
    };
  }, [initial, editing]);
  if (revoked) return null;

  function begin() {
    if (!editable || !saved || actions.pending) return;
    const value = summaryDraft(saved.summary, api.origin);
    actions.clearFailure();
    scroll.current?.scrollTo(0, 0);
    setValid(validSummary(id, part, saved.summary));
    setInitial(value);
  }

  async function save() {
    if (!editing || !draft.current || actions.pending) return;
    const submitted = draft.current;
    if (await actions.saveDraft(submitted, () => draft.current))
      setInitial((value) => (value === editing ? undefined : value));
  }

  const error =
    (!detail.data && detail.error) ||
    (!channel.data && channel.error) ||
    (!read.data && read.error) ||
    (showReplies && replies.error);
  const loading =
    !editing &&
    !error &&
    !content?.unavailable &&
    (!content ||
      !channel.data ||
      !detail.data ||
      (showReplies && (replies.isPending || hasNextPage)));
  const updating =
    actions.pending?.kind === "refresh" || actions.pending?.part === part;
  const failed = actions.failure;
  const saveFailure = failed?.kind === "save" ? failed : undefined;
  const refreshFailure = failed?.kind === "refresh" ? failed : undefined;
  function retry() {
    if (!detail.data) void detail.refetch();
    if (thread && !channel.data) void channel.refetch();
    if (!read.data || content?.unavailable) void read.refetch();
    if (showReplies && replies.isError) {
      if (replies.isFetchNextPageError) void replies.fetchNextPage();
      else void replies.refetch();
    }
  }

  return (
    <Page
      className={editing ? "ctx-page ctx-editing" : "ctx-page"}
      scrollRef={scroll}
      header={
        editing ? (
          <ContextEditorBar
            disabled={!valid || !!actions.pending}
            cancel={() => setInitial(undefined)}
            save={() => void save()}
          />
        ) : (
          <Header
            title="Thread context"
            action={
              editable ? (
                <button
                  type="button"
                  className="ab-text"
                  disabled={!!actions.pending}
                  onClick={begin}
                >
                  Edit
                </button>
              ) : undefined
            }
          />
        )
      }
    >
      <LineTabs
        label="Thread context"
        disabledDescription={editing ? "context-edit-note" : undefined}
        current={part}
        options={
          editing
            ? sections.map((option) => ({
                ...option,
                disabled: option.value !== part,
              }))
            : sections
        }
        select={(next) => {
          if (editing || next === part) return;
          scroll.current?.scrollTo(0, 0);
          setPart(next);
        }}
      />
      {loading && (
        <span className="f-sr" role="status">
          Loading the context
        </span>
      )}
      <div
        role="tabpanel"
        aria-busy={loading || undefined}
        tabIndex={editing ? undefined : 0}
        id="m-thread-panel"
        aria-labelledby={`m-thread-tab-${part}`}
      >
        {editing ? (
          <>
            <p id="context-edit-note" className="ctx-edit-note">
              Save or cancel to switch sections.
            </p>
            {saveFailure && (
              <ContextProblem
                message="Couldn't save the summary."
                error={saveFailure.error}
                retry="Your text is kept. Tap Save to try again."
              />
            )}
            <ContextEditor
              key={part}
              failed={saveFailure}
              id={id}
              part={part}
              label={
                sections.find((section) => section.value === part)?.label ?? ""
              }
              origin={api.origin}
              initial={editing}
              draft={draft}
              valid={valid}
              setValid={setValid}
            />
          </>
        ) : error || content?.unavailable ? (
          <EmptyList
            fill
            icon={CircleAlertIcon}
            title="Couldn't load the context."
            action={
              <button type="button" className="f-btn outlined" onClick={retry}>
                <RotateCwIcon size={16} strokeWidth={2} aria-hidden />
                Try again
              </button>
            }
          >
            {content?.unavailable
              ? "This summary isn’t available on this workspace version."
              : failureReason(error)}
          </EmptyList>
        ) : loading || !content || !channel.data || !detail.data ? (
          <Skeleton />
        ) : (
          <ContextReadout
            thread={detail.data.thread}
            channel={channel.data}
            part={part}
            data={read.data}
            asWritten={!saved?.summary || !!messages}
            openChannel={(id) => go({ kind: "channel", id })}
            status={
              <>
                {!thread?.isPrivate && saved?.summary && !messages && (
                  <div className="ctx-row">
                    <span>
                      Updated {relativeTime(saved.updatedAt).toLowerCase()}
                    </span>
                    <button
                      type="button"
                      className="f-btn ghost sm ctx-refresh"
                      aria-busy={updating || undefined}
                      aria-disabled={!!actions.pending || undefined}
                      aria-label={updating ? "Updating the summary" : undefined}
                      onClick={
                        actions.pending
                          ? undefined
                          : () => void actions.run({ kind: "refresh" })
                      }
                    >
                      {updating ? (
                        <LoaderCircleIcon
                          className="spin"
                          size={16}
                          aria-hidden
                        />
                      ) : (
                        <RotateCwIcon size={16} strokeWidth={2} aria-hidden />
                      )}
                      <span role={updating ? "status" : undefined}>
                        {updating
                          ? "Updating..."
                          : refreshFailure
                            ? "Try again"
                            : "Refresh"}
                      </span>
                    </button>
                  </div>
                )}
                {refreshFailure && (
                  <ContextProblem
                    message="Couldn't update the summary."
                    error={refreshFailure.error}
                  />
                )}
                {saved?.editedBy && (author || editable) && (
                  <div className="ctx-row">
                    {author && <span>Edited by {author.name}</span>}
                    {editable && (
                      <button
                        type="button"
                        className="f-btn ghost sm ctx-reset"
                        disabled={!!actions.pending}
                        onClick={confirmReset}
                      >
                        <Undo2Icon size={16} strokeWidth={2} aria-hidden />
                        Reset
                      </button>
                    )}
                  </div>
                )}
                {failed?.kind === "reset" && (
                  <ContextProblem
                    message="Couldn't reset the summary."
                    error={failed.error}
                  />
                )}
              </>
            }
          >
            <ContextText
              messages={messages}
              replies={rows}
              summary={saved?.summary}
              original={content.original}
              thread={detail.data.thread}
            />
          </ContextReadout>
        )}
      </div>
    </Page>
  );
}
