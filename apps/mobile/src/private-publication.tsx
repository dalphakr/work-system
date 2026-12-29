import { useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  GitPullRequestIcon,
  LockKeyholeIcon,
  LockOpenIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Channel, refreshChat, type Thread, unavailable } from "./api";
import { visibleText } from "./composer-text";
import { pendingParents } from "./drafts";
import {
  includesPrivatePull,
  mayPublish,
  PrivatePullRequired,
  PublicationChanged,
  parentIsPrivate,
  publicationDetails,
  publishPrivate,
  readableBranch,
} from "./private-threads";
import { useLargeReaderText } from "./reader-text";
import { threadPlace } from "./thread-loading";
import { IconButton } from "./ui";
import {
  useApp,
  usePeople,
  useProjects,
  useRead,
  type WorkspaceUI,
} from "./workspace";
import "./publication.css";

type Preview = Awaited<ReturnType<typeof publicationDetails>>;
type Gate = { busy: boolean };
type Notice = { id: string; parent?: string | null; text: string };
const changes = new EventTarget();

export function PublicationReceipt({ post }: { post: Thread }) {
  const { api, me } = useApp();
  const [message, announce] = useState("");
  const previous = useRef(post.isPrivate);
  useEffect(() => {
    function receive(e: Event) {
      const notice = (e as CustomEvent<Notice>).detail;
      if (notice.id !== post.id && notice.parent !== post.id) return;
      announce(notice.text);
    }
    changes.addEventListener("published", receive);
    return () => changes.removeEventListener("published", receive);
  }, [post.id]);
  useLayoutEffect(() => {
    if (
      previous.current &&
      !post.isPrivate &&
      pendingParents(api.origin, me, post.channelId).has(post.id)
    )
      announce(
        (current) =>
          current || "This thread is now public. Your draft is still private.",
      );
    previous.current = post.isPrivate;
  }, [post, api, me]);
  return message ? (
    <div className="publication-receipt" role="status">
      <CircleCheckIcon size={16} aria-hidden />
      <span>{message}</span>
      <IconButton icon={XIcon} label="Dismiss" onClick={() => announce("")} />
    </div>
  ) : null;
}

// The open thread and its direct replies share their existing detail query.
// A nested item reached from a feed needs its own ancestry before publication.
export function usePublication(post: Thread, writable: boolean) {
  const ui = useApp();
  const eligible =
    writable &&
    post.authorId === ui.me.member.id &&
    !post.deletedAt &&
    post.isPrivate &&
    (mayPublish(post, ui.me.member.id) || post.type === "pr");
  const parentId = post.parentThreadId;
  const needsParent = eligible && !!parentId && post.type !== "pr";
  const direct = ui.route.kind === "thread" && ui.route.id === parentId;
  const detail = useRead(
    c.getThread,
    { threadId: direct && parentId ? parentId : post.id },
    needsParent,
  );
  if (
    !eligible ||
    detail.data?.inlineReviewDiscussion ||
    unavailable(detail.error)
  )
    return;
  const locked =
    needsParent &&
    (!detail.isSuccess ||
      (direct ? detail.data.thread.isPrivate : parentIsPrivate(detail.data)));
  return {
    disabled: locked,
    subtitle:
      locked && detail.isSuccess
        ? "Make the parent thread public first."
        : undefined,
    run: () => {
      if (!locked) openPublication(ui, post);
    },
  };
}

export function PublicationShortcut({ post }: { post: Thread }) {
  const action = usePublication(post, true);
  if (!action || action.disabled) return null;
  return (
    <button type="button" className="publish-shortcut" onClick={action.run}>
      <LockOpenIcon aria-hidden size={16} />
      Make public
    </button>
  );
}

function openPublication(ui: WorkspaceUI, post: Thread) {
  const gate = { busy: false };
  ui.show(
    post.type === "pr" ? "Continue on desktop" : "Make this thread public?",
    <PublicationSheet post={post} gate={gate} />,
    { canDismiss: () => !gate.busy },
  );
}

function PublicationSheet({ post, gate }: { post: Thread; gate: Gate }) {
  const ui = useApp(),
    { api, me } = ui;
  const cache = useQueryClient();
  const { people } = usePeople();
  const projects = useProjects();
  const large = useLargeReaderText();
  const [snapshot, setSnapshot] = useState<Preview & { channel: Channel }>();
  const [status, setStatus] = useState<
    "loading" | "failed" | "ready" | "saving" | "error" | "changed" | "pull"
  >("loading");
  const [retry, again] = useState(0);
  const [latePull, setLatePull] = useState(false);
  const [all, choose] = useState(false);
  const [logs, setLogs] = useState(true);
  const alert = useRef<HTMLParagraphElement>(null);
  const latest = useRef(ui);
  latest.current = ui;
  const controller = useRef<AbortController | undefined>(undefined);
  const current = useRead(c.getThread, { threadId: post.id }, !!snapshot);
  const grant = useRead(
    c.getChannel,
    { channelId: post.channelId },
    !!snapshot,
  );
  const revoked =
    unavailable(current.error) ||
    unavailable(grant.error) ||
    (current.isSuccess &&
      (!readableBranch(current.data, me.member.id) ||
        !!current.data.thread.deletedAt)) ||
    (grant.isSuccess && (grant.data.archived || !grant.data.canPost));
  useLayoutEffect(() => {
    if (!revoked) return;
    controller.current?.abort();
    gate.busy = false;
    latest.current.close();
  }, [gate, revoked]);
  useEffect(() => {
    if (retry > 0) setStatus("loading");
    const request = new AbortController();
    controller.current = request;
    const { signal } = request;
    async function load() {
      try {
        const [preview, channel] = await Promise.all([
          publicationDetails(api, post, me.member.id, signal),
          api.call(c.getChannel, { channelId: post.channelId }, signal),
        ]);
        if (signal.aborted) return;
        if (
          channel.id !== post.channelId ||
          !channel.canPost ||
          channel.archived ||
          preview.review ||
          preview.detail.inlineReviewDiscussion ||
          (post.type !== "pr" && parentIsPrivate(preview.detail))
        )
          throw new PublicationChanged();
        setSnapshot({ ...preview, channel });
        setStatus("ready");
      } catch (error) {
        if (signal.aborted) return;
        if (unavailable(error) || error instanceof PublicationChanged) {
          latest.current.close();
          void refreshChat(cache);
          if (!unavailable(error))
            latest.current.toast(
              "This thread changed. Reopen it and check what will become public.",
            );
        } else setStatus("failed");
      }
    }
    void load();
    return () => request.abort();
  }, [api, cache, me.member.id, post, retry]);
  useLayoutEffect(() => {
    if (status === "changed" || status === "error" || status === "pull")
      alert.current?.scrollIntoView({ block: "nearest" });
  }, [status]);
  if (revoked) return null;
  const thread = snapshot?.detail.thread ?? post;
  const issue = snapshot?.issue;
  const member =
    issue?.assigneeId && issue.assigneeId !== me.member.id
      ? people.get(issue.assigneeId)
      : undefined;
  const count = snapshot?.detail.privateReplyCount ?? 0;
  const desktop = thread.type === "pr";
  const project = projects.data?.projects.find(
    (p) => p.id === snapshot?.channel.projectId,
  )?.name;
  const busy = status === "saving";
  const waiting = thread.agentPostKind === "thread" && !thread.body.trim();

  const explain =
    includesPrivatePull(thread) || latePull
      ? "A reply is a private pull request. Publish it with its changes on desktop first."
      : snapshot?.running
        ? "Wait for the agent to finish."
        : undefined;
  const blocked =
    !snapshot ||
    desktop ||
    busy ||
    waiting ||
    status === "changed" ||
    status === "pull" ||
    (all && !!explain);
  const parents = pendingParents(api.origin, me, thread.channelId);
  const pending =
    parents.has(thread.id) ||
    [...parents].some((threadId) => {
      const detail = cache.getQueryData<Preview["detail"]>([
        "chat",
        c.getThread.name,
        { threadId },
      ]);
      return (
        detail &&
        readableBranch(detail, me.member.id) &&
        detail.ancestors.some((a) => a.id === thread.id)
      );
    });
  const text = visibleText(thread.body, api.origin);
  const invalidate = () => {
    void refreshChat(cache);
    if (
      snapshot?.channel.type === "file" ||
      (snapshot && isDataChannel(snapshot.channel.type))
    )
      void cache.invalidateQueries({
        queryKey: [snapshot.channel.type === "file" ? "files" : "data"],
      });
  };
  async function submit() {
    const signal = controller.current?.signal;
    if (!snapshot || !signal || signal.aborted || blocked || gate.busy) return;
    gate.busy = true;
    setStatus("saving");
    try {
      const [session, channel] = await Promise.all([
        api.call(accountCommands.getSession, {}, signal),
        api.call(c.getChannel, { channelId: thread.channelId }, signal),
      ]);
      if (
        session.workspace.id !== me.workspace.id ||
        session.member.id !== me.member.id ||
        channel.id !== snapshot.channel.id ||
        channel.type !== snapshot.channel.type ||
        channel.projectId !== snapshot.channel.projectId ||
        threadPlace(channel, me.member.id) !==
          threadPlace(snapshot.channel, me.member.id)
      )
        throw new PublicationChanged();
      await publishPrivate(
        api,
        session,
        snapshot.detail,
        channel,
        { scope: all ? "with_replies" : "thread_only", includeWorkLogs: logs },
        signal,
        issue,
      );
      if (signal.aborted) return;
      const message = all
        ? "Thread and replies made public."
        : thread.parentThreadId
          ? "Reply made public."
          : "Thread made public.";
      const { route } = latest.current;
      if (route.kind === "thread")
        changes.dispatchEvent(
          new CustomEvent<Notice>("published", {
            detail: {
              id: thread.id,
              parent: thread.parentThreadId,
              text: message,
            },
          }),
        );
      else latest.current.toast(message);
      gate.busy = false;
      latest.current.close();
    } catch (error) {
      if (signal.aborted) return;
      gate.busy = false;
      if (unavailable(error)) {
        latest.current.close();
        return;
      }
      if (error instanceof PrivatePullRequired) {
        setLatePull(true);
        setStatus("pull");
      } else if (error instanceof PublicationChanged) setStatus("changed");
      else setStatus("error");
    } finally {
      gate.busy = false;
      invalidate();
    }
  }
  return (
    <div className="pub" data-large-text={large || undefined}>
      <div className="pub-content">
        {!snapshot ? (
          <div className="preview-retry">
            {status === "failed" ? (
              <>
                <p className="pub-error" role="alert">
                  <CircleAlertIcon size={16} />
                  Couldn’t load the publication scope.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setStatus("loading");
                    again(retry + 1);
                  }}
                >
                  <RotateCwIcon size={16} />
                  Try again
                </button>
              </>
            ) : (
              <span role="status">Checking replies…</span>
            )}
          </div>
        ) : desktop ? (
          <>
            <p>
              Publishing this pull request also publishes its changes
              {issue?.isPrivate ? ` and ${issue.identifier}` : ""}. Open Work
              System on desktop to review them together.
            </p>
            <div className="pr-card">
              <GitPullRequestIcon size={18} />
              <div>
                <strong>{text}</strong>
                <small>
                  {[project, issue?.identifier].filter(Boolean).join(" · ")}
                </small>
              </div>
            </div>
            <p className="sub">Nothing has been published.</p>
          </>
        ) : (
          <>
            <p>
              Everyone who can view{" "}
              <b>{threadPlace(snapshot.channel, me.member.id)}</b> will see it.
              You can’t make it private again.
            </p>
            <div className="pub-preview">
              <small>
                <LockKeyholeIcon size={13} />
                Private<span>·</span>
                {new Date(thread.createdAt).toLocaleTimeString("en-US", {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </small>
              <p>{text}</p>
            </div>
            {count > 0 && (
              <fieldset
                className="choices"
                disabled={busy || status === "changed"}
              >
                <legend>What to make public</legend>
                <label>
                  <input
                    type="radio"
                    name="scope"
                    value="thread_only"
                    checked={!all}
                    onChange={() => {
                      choose(false);
                      if (status === "pull") setStatus("ready");
                    }}
                  />
                  <span>Thread only</span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="scope"
                    value="with_replies"
                    checked={all}
                    disabled={!!explain}
                    onChange={() => choose(true)}
                  />
                  <span>
                    Thread and all replies ({count})
                    {explain && status !== "pull" && <small>{explain}</small>}
                  </span>
                </label>
                {thread.agentPostKind === "thread" && all && (
                  <label className="logs">
                    <input
                      type="checkbox"
                      checked={logs}
                      onChange={(e) => setLogs(e.target.checked)}
                    />
                    <span>
                      Include work logs
                      <small>
                        Commands, outputs, and file names from the agent’s work.
                      </small>
                    </span>
                  </label>
                )}
              </fieldset>
            )}
            {issue && (
              <p className="sub">
                {issue.identifier} will be public too.
                {member ? ` ${member.name} will be notified.` : ""}
              </p>
            )}
            {pending && (
              <p className="sub">
                <LockKeyholeIcon size={15} />
                Drafts and unsent replies stay private.
              </p>
            )}
            {waiting && (
              <p role="status" className="sub">
                Waiting to sync.
              </p>
            )}
            {(status === "changed" ||
              status === "error" ||
              status === "pull") && (
              <p className="pub-error" role="alert" ref={alert}>
                <CircleAlertIcon size={17} />
                <span>
                  {status === "changed"
                    ? new PublicationChanged().message
                    : status === "pull"
                      ? new PrivatePullRequired().message
                      : "Couldn’t make this thread public. Check your connection and try again."}
                </span>
              </p>
            )}
          </>
        )}
      </div>
      <footer>
        {desktop ? (
          <button type="button" className="accept" onClick={ui.close}>
            Done
          </button>
        ) : (
          <>
            <button
              type="button"
              className="cancel"
              disabled={busy}
              onClick={ui.close}
            >
              {status === "changed" ? "Close" : "Cancel"}
            </button>
            <button
              type="button"
              className="accept"
              disabled={blocked}
              aria-busy={busy}
              onClick={submit}
            >
              {busy ? "Publishing…" : "Make public"}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
