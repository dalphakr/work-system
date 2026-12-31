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
import {
  countLabel,
  duration,
  processingRecording,
  wallTime,
} from "./transcription";
import { recordingFailure, waitingForMacConsent } from "./transcription-model";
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
  recorder,
  pending = false,
  waiting = false,
}: {
  post: TranscriptionPost;
  recorder: boolean;
  pending?: boolean;
  waiting?: boolean;
}) {
  const task = useTask();
  const client = useClient();
  const cache = useQueryClient();
  const failure = recordingFailure(post, recorder);
  const attention = waiting || pending || !!failure;
  const canRetry =
    recorder && post.canManage && !waiting && (pending || failure?.retry);
  const paired = () => {
    const current = client.snapshot();
    return (
      current.source === "mac" &&
      current.phase !== "idle" &&
      current.phase !== "error"
    );
  };
  const remoteActive = useSyncExternalStore(client.subscribe, paired);
  const step =
    post.status === "receiving" ? 0 : post.status === "separating" ? 1 : 2;
  const reason = waiting
    ? "Allow the workspace model there to create these private threads."
    : pending
      ? (post.error ?? "Waiting to post from this device.")
      : failure?.reason;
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
          {attention ? (
            <CircleAlertIcon size={16} className="tx-error" />
          ) : (
            <LoaderCircleIcon size={16} className="spin" />
          )}
          <div>
            <b>
              {waiting
                ? "Waiting for your Mac"
                : pending
                  ? "Waiting to post"
                  : failure
                    ? "Couldn’t create the thread from this transcript."
                    : "Analyzing conversation"}
            </b>
            <div>
              {attention
                ? reason
                : [
                    "Saving transcript",
                    "Grouping speakers",
                    "Organizing replies",
                  ][step]}
            </div>
            {canRetry && (
              <button
                type="button"
                className="tx-outline"
                disabled={task.pending || (!pending && remoteActive)}
                onClick={() =>
                  task.run(async () => {
                    // A phone retry during a paired recording is a remote
                    // Stop. Never route a stale failed row to that session.
                    if (pending) {
                      const current = client.snapshot();
                      if (
                        current.rootId !== post.rootId ||
                        current.phase !== "pending"
                      )
                        return;
                      await client.retry();
                    } else {
                      if (paired()) return;
                      await client.retry(post.rootId);
                    }
                    await refreshChat(cache);
                  })
                }
              >
                <RotateCwIcon size={14} />
                Try again
              </button>
            )}
            {task.error && canRetry && (
              <span role="alert" className="tx-error">
                {messageOf(task.error)}
              </span>
            )}
          </div>
          {!attention && <span>{step + 1} of 3</span>}
        </div>
      )}
    </>
  );
}

export function useProcessing(rows: Thread[], channelId?: string) {
  const cache = useQueryClient();
  const processing = rows.find((row) => {
    const record = processingRecording(row);
    return record && !row.deletedAt && record.status !== "failed";
  });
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
  const capture = useCapturePhase(channelId);
  const cancelled =
    capture === "error" || capture === "recording" || capture === "paused";
  const phase = useSyncExternalStore(client.subscribe, () => {
    const state = client.snapshot();
    return state.channelId === channelId &&
      (state.phase === "pending" || state.phase === "stopping")
      ? state
      : null;
  });
  const [receipt, setReceipt] = useState<
    TranscriptionPost & {
      channelId: string;
      waiting: boolean;
      createdAt: string;
      isPrivate: boolean;
    }
  >();
  const latest = useRef(move);
  latest.current = move;
  const id = phase?.rootId ?? receipt?.rootId;
  const delivered = !!id && rows.some((row) => row.id === id);
  useLayoutEffect(() => {
    if (delivered || cancelled) {
      setReceipt(undefined);
      return;
    }
    if (!phase?.rootId) {
      // A discarded Mac request never produced a receipt to wait for.
      setReceipt((last) =>
        last?.channelId === channelId && !last.waiting ? last : undefined,
      );
      return;
    }
    const { rootId } = phase;
    const now = new Date().toISOString();
    setReceipt((last) => ({
      channelId,
      rootId,
      createdAt: last?.rootId === rootId ? last.createdAt : now,
      waiting: waitingForMacConsent(phase),
      isPrivate: phase.isPrivate,
      durationMs: phase.elapsedMs,
      speakerCount: new Set(phase.turns.map((turn) => turn.speaker.id)).size,
      revision: 0,
      canManage: true,
      status: "receiving",
      source: phase.source,
      incomplete: phase.incomplete,
      error: phase.error,
    }));
  }, [phase, delivered, cancelled, channelId]);
  useLayoutEffect(() => {
    if (receipt?.rootId) latest.current();
  }, [receipt?.rootId]);
  useEffect(() => {
    if (!receipt || phase || delivered) return;
    // An aborted local attempt or a deleted root must not linger in the feed.
    const timer = setTimeout(() => setReceipt(undefined), 15000);
    return () => clearTimeout(timer);
  }, [receipt, phase, delivered]);
  if (receipt?.channelId !== channelId || delivered || cancelled) return null;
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
          <time>{wallTime(receipt.createdAt)}</time>
          {receipt.isPrivate && <PrivateBadge />}
          <TranscriptBadge />
        </div>
        <strong>Transcribed conversation</strong>
        <Status
          key={receipt.rootId}
          post={receipt}
          recorder
          pending={phase?.phase === "pending"}
          waiting={receipt.waiting}
        />
      </div>
    </article>
  );
}
