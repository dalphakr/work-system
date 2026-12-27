import { MarkdownFileProvider, MarkdownView } from "@work-system/markdown";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { relativeTime } from "@work-system/ui/lib/date-time";
import {
  CircleAlertIcon,
  FileTextIcon,
  LoaderCircleIcon,
  RotateCwIcon,
  Undo2Icon,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import {
  type Channel,
  messageOf,
  RequestError,
  type Thread,
  unavailable,
} from "./api";
import { DocumentBody } from "./body";
import { MessagePerson } from "./channels";
import { visibleText } from "./composer-text";
import {
  canEditSummary,
  type SummaryDraft,
  type SummaryPart,
  summaryContent,
  summaryDraft,
  summaryLinks,
  summaryRequest,
  validSummary,
} from "./context-summary";
import { EmptyList } from "./foundation-list";
import { internalLink, readerAddress } from "./links";
import { firstLine, isDirect, nameOf } from "./navigation";
import { useOpenLink } from "./reader-navigation";
import { useContextActions } from "./thread-context-actions";
import { ContextEditor, ContextEditorBar } from "./thread-context-editor";
import { LineTabs } from "./timeline";
import { Confirm, Header, Page } from "./ui";
import { useApp, usePeople, useRead, useScreenState } from "./workspace";
import "./thread-context.css";

const sections = [
  { value: "preceding", label: "Earlier" },
  { value: "body", label: "Body" },
  { value: "following", label: "Replies" },
] as const;

function Skeleton() {
  return (
    <div role="status" aria-label="Loading the context" aria-busy="true">
      <div className="ctx-status ctx-skel" aria-hidden>
        <div className="ctx-line">
          <span className="f-skel" style={{ width: "44%" }} />
        </div>
        <div className="ctx-row">
          <span className="f-skel" style={{ width: "38%" }} />
          <span className="f-skel" style={{ width: 72 }} />
        </div>
      </div>
      <div className="ctx-body ctx-skel" aria-hidden>
        {[96, 88, 92, 70].map((width) => (
          <span className="f-skel" key={width} style={{ width: `${width}%` }} />
        ))}
      </div>
    </div>
  );
}

function Sources({
  channel,
  ancestors,
}: {
  channel: Channel;
  ancestors: Thread[];
}) {
  const { go, me, api } = useApp();
  const parents = ancestors.filter((thread) => !thread.deletedAt);
  const name = nameOf(channel, me.member.id);
  return (
    <p className="ctx-line">
      Built from{" "}
      {parents.length ? (
        parents.map((thread, i) => (
          <span key={thread.id}>
            {i > 0 && ", "}
            <button
              className="ctx-src"
              type="button"
              onClick={() => go({ kind: "thread", id: thread.id })}
            >
              {firstLine(visibleText(thread.body, api.origin))}
            </button>
          </span>
        ))
      ) : (
        <button
          className="ctx-src"
          type="button"
          onClick={() => go({ kind: "channel", id: channel.id })}
        >
          {isDirect(channel) ? name : `# ${name}`}
        </button>
      )}
    </p>
  );
}

// Summaries are their own Markdown, with no file ordinals from the post.
// Resolve a project link through the reader only when the person opens it.
const ContextText = memo(function ContextText({
  summary,
  original,
  thread,
}: {
  summary?: string;
  original?: string;
  thread: Thread;
}) {
  const { api, me, show, go } = useApp();
  const { people } = usePeople();
  const open = useOpenLink();
  if (!summary && !original) return null;
  return (
    <div
      className="ctx-body m-markdown"
      onClickCapture={(event) => {
        const id =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-member-mention]")
                ?.dataset.memberMention
            : undefined;
        const member = id && people.get(id);
        if (member) {
          event.preventDefault();
          show(member.name, <MessagePerson id={member.id} />);
        }
      }}
    >
      {original ? (
        <DocumentBody source={original} thread={thread} />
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
          <MarkdownView
            source={summaryLinks(summary ?? "").markdown}
            taskCheckboxesDisabled
          />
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
    <div className="ctx-problem" role="status">
      <CircleAlertIcon size={16} aria-hidden />
      <span>
        {[message, reason !== message && reason, retry]
          .filter(Boolean)
          .join(" ")}
      </span>
    </div>
  );
}

export function ThreadContext({ id }: { id: string }) {
  const { api, popRoute, show, close } = useApp();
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
    thread?.isPrivate ||
    thread?.type === "activity" ||
    detail.data?.ancestors.some((row) => row.isPrivate)
  );
  const channel = useRead(
    c.getChannel,
    { channelId: thread?.channelId ?? "" },
    !!thread && !hidden,
  );
  const read = useRead(
    contextCommands.getThread,
    summaryRequest(id, part),
    !hidden,
  );
  const { people } = usePeople();
  const actions = useContextActions(id, part, channel.data, read.data);
  const revoked =
    hidden ||
    actions.denied ||
    (read.data && read.data.threadId !== id) ||
    (thread && thread.id !== id) ||
    (thread && channel.data && channel.data.id !== thread.channelId) ||
    [detail.error, channel.error, read.error].some(unavailable);
  useLayoutEffect(() => {
    if (revoked) popRoute();
  }, [revoked, popRoute]);

  const content =
    read.data && thread
      ? summaryContent(read.data, part, thread.body)
      : undefined;
  const saved = content?.saved;
  const author = saved?.editedBy && people.get(saved.editedBy);
  const editable =
    !revoked && !!thread && canEditSummary(channel.data, read.data, part);
  const editing = editable && initial;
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

  function confirmReset() {
    if (!editable || !saved?.editedBy || actions.pending) return;
    const { updatedAt, editedBy } = saved;
    show(
      "Discard edits to this context?",
      <div className="m-delete-confirm">
        <Confirm
          action="Reset"
          danger
          description={
            part === "preceding"
              ? "Your edit is removed and Earlier is put together again from its sources."
              : "Your edit is removed and the summary is made again."
          }
          onAccept={() => {
            close();
            void actions.run({ kind: "reset", updatedAt, editedBy });
          }}
        />
      </div>,
      { dialog: true },
    );
  }
  const error =
    (!detail.data && detail.error) ||
    (!channel.data && channel.error) ||
    (!read.data && read.error);
  const updating =
    actions.pending?.kind === "refresh" || actions.pending?.part === part;
  const failed = actions.failure;
  const saveFailure = failed?.kind === "save" ? failed : undefined;
  const refreshFailure = failed?.kind === "refresh" ? failed : undefined;
  function retry() {
    if (!detail.data) void detail.refetch();
    if (thread && !channel.data) void channel.refetch();
    if (!read.data || content?.unavailable) void read.refetch();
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
      <div
        role="tabpanel"
        id="m-thread-panel"
        aria-labelledby={`m-thread-tab-${part}`}
      >
        {editing ? (
          <>
            {saveFailure && (
              <ContextProblem
                message="Couldn't save changes."
                error={saveFailure.error}
                retry="Tap Save to try again."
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
            icon={CircleAlertIcon}
            title="Couldn't load the context."
            action={
              <button type="button" className="f-btn outlined" onClick={retry}>
                <RotateCwIcon size={16} aria-hidden />
                Try again
              </button>
            }
          >
            {content?.unavailable
              ? "This summary isn’t available on this workspace version."
              : failureReason(error)}
          </EmptyList>
        ) : !content || !channel.data || !detail.data ? (
          <Skeleton />
        ) : (
          <>
            <div className="ctx-status">
              {part === "preceding" && (
                <Sources
                  channel={channel.data}
                  ancestors={detail.data.ancestors}
                />
              )}
              {!saved?.summary ? (
                <p className="ctx-line">Sent as written. No summary yet.</p>
              ) : (
                <div className="ctx-row">
                  <span>
                    Updated {relativeTime(saved.updatedAt).toLowerCase()}
                  </span>
                  <button
                    type="button"
                    className="f-btn ghost sm ctx-refresh"
                    aria-busy={updating || undefined}
                    aria-disabled={updating || undefined}
                    aria-label={updating ? "Updating the summary" : undefined}
                    onClick={() => void actions.run({ kind: "refresh" })}
                  >
                    {updating ? (
                      <LoaderCircleIcon
                        className="spin"
                        size={16}
                        aria-hidden
                      />
                    ) : (
                      <RotateCwIcon size={16} aria-hidden />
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
                      <Undo2Icon size={16} aria-hidden />
                      Reset
                    </button>
                  )}
                </div>
              )}
              {refreshFailure && (
                <ContextProblem
                  message="Couldn't update the summary."
                  error={refreshFailure.error}
                />
              )}
              {failed?.kind === "reset" && (
                <ContextProblem
                  message="Couldn't reset the summary."
                  error={failed.error}
                />
              )}
            </div>
            <ContextText
              summary={saved?.summary}
              original={content.original}
              thread={detail.data.thread}
            />
          </>
        )}
      </div>
    </Page>
  );
}
