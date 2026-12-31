import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { TranscriptionPost } from "@work-system/protocol/transcriptions";
import {
  AudioLinesIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  RotateCwIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { messageOf, refreshChat, type Thread } from "./api";
import { isForeground } from "./native";
import { PrivateBadge } from "./private-badge";
import { countLabel, duration, wallTime } from "./transcription";
import { useCapturePhase, useClient } from "./transcription-session";
import { Avatar } from "./ui";
import { useApp, useTask } from "./workspace";

export function TranscriptBadge() {
  return (
    <span className="tx-badge tx-transcript-badge">
      <AudioLinesIcon size={12} strokeWidth={1.5} aria-hidden />
      Transcript
    </span>
  );
}

export function Status({
  post,
  pending = false,
}: {
  post: TranscriptionPost;
  pending?: boolean;
}) {
  const task = useTask();
  const client = useClient();
  const cache = useQueryClient();
  const failed = pending || post.status === "failed";
  const step =
    post.status === "receiving" ? 0 : post.status === "separating" ? 1 : 2;
  const reason =
    post.error ??
    (pending
      ? "Waiting to post from this device."
      : "Try again on the device that recorded this conversation.");
  return (
    <>
      <div className="tx-meta">
        {duration(post.durationMs)}
        {post.speakerCount > 0 &&
          ` · ${countLabel(post.speakerCount, "speaker")}`}
      </div>
      {post.incomplete && <small>Part of this recording is missing.</small>}
      {post.status !== "ready" && (
        <div className="tx-progress" role="status">
          {failed ? (
            <CircleAlertIcon size={16} className="tx-error" />
          ) : (
            <LoaderCircleIcon size={16} className="spin" />
          )}
          <div>
            <b>
              {pending
                ? "Waiting to post"
                : failed
                  ? "Couldn't create the thread from this transcript."
                  : "Analyzing conversation"}
            </b>
            <div>
              {failed
                ? reason
                : [
                    "Saving transcript",
                    "Grouping speakers",
                    "Organizing replies",
                  ][step]}
            </div>
            {failed && post.canManage && (
              <button
                type="button"
                className="tx-outline"
                disabled={task.pending}
                onClick={() =>
                  task.run(async () => {
                    if (pending) await client.retry();
                    else await client.retry(post.rootId);
                    await refreshChat(cache);
                  })
                }
              >
                <RotateCwIcon size={14} />
                Try again
              </button>
            )}
            {task.error && (
              <span role="alert" className="tx-error">
                {messageOf(task.error)}
              </span>
            )}
          </div>
          {!failed && <span>{step + 1} of 3</span>}
        </div>
      )}
    </>
  );
}

export function useProcessing(rows: Thread[], channelId?: string) {
  const cache = useQueryClient();
  const processing = rows.find(
    (row) =>
      row.transcription &&
      !row.deletedAt &&
      row.transcription.status !== "ready" &&
      row.transcription.status !== "failed",
  );
  const id = processing?.id;
  useEffect(() => {
    if (!id) return;
    const timer = setInterval(() => {
      if (!isForeground()) return;
      void cache.invalidateQueries(
        {
          queryKey: channelId
            ? ["chat", c.listThreads.name, channelId]
            : ["chat", c.getThread.name, { threadId: id }],
        },
        { cancelRefetch: false },
      );
    }, 4000);
    return () => clearInterval(timer);
  }, [cache, channelId, id]);
}

// Leave the composer immediately. Retain a local placeholder across the
// posted event until the refreshed channel page contains its real ID.
export function PendingRecording({
  channelId,
  rows,
  move,
}: {
  channelId: string;
  rows: Thread[];
  move: () => void;
}) {
  const client = useClient();
  const { me } = useApp();
  const failed = useCapturePhase(channelId) === "error";
  const phase = useSyncExternalStore(client.subscribe, () => {
    const state = client.snapshot();
    return state.channelId === channelId &&
      (state.phase === "pending" || state.phase === "stopping")
      ? state
      : null;
  });
  const [receipt, setReceipt] = useState<TranscriptionPost>();
  const [createdAt, setCreatedAt] = useState("");
  const [privatePost, setPrivate] = useState(false);
  const seen = useRef<string | undefined>(undefined);
  const latest = useRef(move);
  latest.current = move;
  const id = phase?.rootId ?? receipt?.rootId;
  const delivered = !!id && rows.some((row) => row.id === id);
  useLayoutEffect(() => {
    if (delivered || failed) {
      setReceipt(undefined);
      return;
    }
    if (!phase?.rootId) return;
    if (seen.current !== phase.rootId) {
      seen.current = phase.rootId;
      setCreatedAt(new Date().toISOString());
      setPrivate(phase.isPrivate);
    }
    setReceipt({
      rootId: phase.rootId,
      durationMs: phase.elapsedMs,
      speakerCount: new Set(phase.turns.map((turn) => turn.speaker.id)).size,
      revision: 0,
      canManage: true,
      status: "receiving",
      source: phase.source,
      incomplete: phase.incomplete,
      error: phase.error,
    });
  }, [phase, delivered, failed]);
  useLayoutEffect(() => {
    if (receipt?.rootId) latest.current();
  }, [receipt?.rootId]);
  useEffect(() => {
    if (!receipt || phase || delivered) return;
    // An aborted local attempt or a deleted root must not linger in the feed.
    const timer = setTimeout(() => setReceipt(undefined), 15000);
    return () => clearTimeout(timer);
  }, [receipt, phase, delivered]);
  if (!receipt || delivered || failed) return null;
  return (
    <article
      className="tx-pending"
      data-skip-read=""
      data-pending-transcript={receipt.rootId}
    >
      <Avatar name={me.member.name} url={me.member.avatar} size={36} />
      <div>
        <div className="tx-head">
          <b>{me.member.name}</b>
          <time>{wallTime(createdAt)}</time>
          {privatePost && <PrivateBadge />}
          <TranscriptBadge />
        </div>
        <strong>Transcribed conversation</strong>
        <Status post={receipt} pending={phase?.phase === "pending"} />
      </div>
    </article>
  );
}
