import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { TranscriptionPost } from "@work-system/protocol/transcriptions";
import { AudioLinesIcon, RotateCwIcon } from "lucide-react";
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
import { processingRecording, wallTime } from "./transcription";
import { recordingFailure, waitingForMacConsent } from "./transcription-model";
import { ModelPanel, useLegacyConfirmation } from "./transcription-privacy";
import { recordingNotice } from "./transcription-selection";
import {
  useCapturePhase,
  useClient,
  usePhoneRecordings,
  useRecording,
} from "./transcription-session";
import { StatusPanel } from "./transcription-status-panel";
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

function watchNetwork(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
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
  const recordings = usePhoneRecordings();
  const entry = useRecording(post.rootId);
  const selecting = post.status === "selecting";
  const eligible =
    recorder &&
    post.canManage &&
    (post.source === "room" || post.source === "file") &&
    (selecting || pending);
  const [checked, setChecked] = useState<string>();
  useEffect(() => {
    if (!eligible) return;
    let active = true;
    void recordings.refresh(post.rootId).then(() => {
      if (active) setChecked(post.rootId);
    });
    return () => {
      active = false;
    };
  }, [recordings, eligible, post.rootId]);
  const selection =
    eligible && entry?.phase === "selecting" ? entry : undefined;
  const { connection } = useApp();
  const offline = useSyncExternalStore(
    watchNetwork,
    () => navigator.onLine === false,
  );
  const pendingNetwork = useSyncExternalStore(client.subscribe, () => {
    const state = client.snapshot();
    return (
      state.rootId === post.rootId &&
      state.phase === "pending" &&
      state.error === "Waiting for a connection to post this transcription."
    );
  });
  const notice = recordingNotice(
    post,
    recorder,
    entry,
    offline || connection === "offline" || pendingNetwork,
  );
  const partial = !!(post.incomplete || selection?.incomplete);
  const { durationMs } = post;
  const legacy = useLegacyConfirmation(post.rootId, partial, durationMs);
  const failure = recordingFailure(post, recorder);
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
  if (post.status === "ready") return null;
  if (notice || (pendingNetwork && pending && eligible && !entry))
    return (
      <StatusPanel
        durationMs={durationMs}
        icon="offline"
        title="Waiting for connection"
        reason="Saved on this device."
        modelName={notice?.name}
      />
    );
  if (selection)
    return (
      <ModelPanel entry={selection} partial={partial} durationMs={durationMs} />
    );
  if (canRetry && legacy.panel) return legacy.panel;
  if (
    waiting ||
    (selecting && post.source === "mac" && recorder && post.canManage)
  )
    return (
      <StatusPanel
        title="Waiting for your Mac"
        durationMs={durationMs}
        reason={
          waiting
            ? "Allow the workspace model there to create these private threads."
            : "Choose a model on the recording Mac."
        }
      />
    );
  if (selecting && !eligible)
    return (
      <StatusPanel title="Waiting for the organizer" durationMs={durationMs} />
    );
  if (selecting && !entry)
    return checked === post.rootId ? (
      <StatusPanel
        title="Recording unavailable"
        durationMs={durationMs}
        icon="error"
      />
    ) : (
      <StatusPanel
        title="Loading models"
        durationMs={durationMs}
        icon="loading"
      />
    );
  if (!failure && !pending) {
    const step =
      selecting || post.status === "receiving"
        ? 1
        : post.status === "separating"
          ? 2
          : 3;
    return (
      <StatusPanel
        durationMs={durationMs}
        title={
          step === 1
            ? "Saving transcript"
            : step === 2
              ? "Grouping speakers"
              : "Organizing replies"
        }
        step={step}
      />
    );
  }
  return (
    <StatusPanel
      durationMs={durationMs}
      icon="error"
      title={pending ? "Waiting to post" : "Couldn’t organize"}
      reason={
        pending
          ? (post.error ?? "Waiting to post from this device.")
          : failure?.reason
      }
      error={task.error && canRetry ? messageOf(task.error) : undefined}
    >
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
                if (await client.getSelection(post.rootId)) {
                  await recordings.refresh(post.rootId);
                  return;
                }
                await client.retry(post.rootId, legacy.confirm);
              } else {
                if (paired()) return;
                await client.retry(post.rootId, legacy.confirm);
              }
              await refreshChat(cache);
            })
          }
        >
          <RotateCwIcon size={16} aria-hidden />
          Try again
        </button>
      )}
    </StatusPanel>
  );
}

export function useProcessing(rows: Thread[], channelId?: string) {
  const cache = useQueryClient();
  const recordings = usePhoneRecordings();
  useLayoutEffect(() => {
    for (const row of rows) {
      if (!recordings.snapshot().has(row.id)) continue;
      if (
        row.deletedAt ||
        !row.transcription?.canManage ||
        row.transcription.status !== "selecting"
      )
        recordings.forget(row.id);
      else recordings.delivered(row.id, row.transcription.incomplete);
    }
  }, [rows, recordings]);
  const processing = rows.find((row) => {
    const record = processingRecording(row);
    return (
      record &&
      !row.deletedAt &&
      record.status !== "failed" &&
      record.status !== "selecting"
    );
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
  const recordings = usePhoneRecordings();
  const entries = useSyncExternalStore(
    recordings.subscribe,
    recordings.snapshot,
  );
  const local = [...entries.values()].filter(
    (entry) =>
      entry.local &&
      entry.channelId === channelId &&
      !rows.some((row) => row.id === entry.rootId),
  );
  return (
    <>
      {local.map(
        (entry) =>
          entry.local && (
            <LocalPost
              key={entry.rootId}
              receipt={{ ...entry.local, isPrivate: entry.isPrivate }}
              move={move}
            />
          ),
      )}
      <PendingReceipt channelId={channelId} rows={rows} move={move} />
    </>
  );
}

// Paired requests and older recordings do not emit a local selection event.
// A network failure can also restore a pending row from the device vault.
function PendingReceipt({
  channelId,
  rows,
  move,
}: {
  channelId: string;
  rows: Thread[];
  move: () => void;
}) {
  const client = useClient();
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
  const id = phase?.rootId ?? receipt?.rootId;
  const local = !!useRecording(id ?? "")?.local;
  const delivered = !!id && rows.some((row) => row.id === id);
  useLayoutEffect(() => {
    if (delivered || cancelled || local) {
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
      status:
        phase.source === "mac" &&
        phase.phase === "stopping" &&
        !phase.awaitingMacConsent
          ? "selecting"
          : "receiving",
      source: phase.source,
      incomplete: phase.incomplete,
      error: phase.error,
    }));
  }, [phase, delivered, cancelled, channelId, local]);
  useEffect(() => {
    if (!receipt || phase || delivered) return;
    // An aborted local attempt or a deleted root must not linger in the feed.
    const timer = setTimeout(() => setReceipt(undefined), 15000);
    return () => clearTimeout(timer);
  }, [receipt, phase, delivered]);
  if (receipt?.channelId !== channelId || delivered || cancelled || local)
    return null;
  return (
    <LocalPost
      receipt={receipt}
      move={move}
      pending={phase?.phase === "pending"}
    />
  );
}

function LocalPost({
  receipt,
  move,
  pending,
}: {
  receipt: TranscriptionPost & {
    isPrivate: boolean;
    createdAt: string;
    waiting?: boolean;
  };
  move: () => void;
  pending?: boolean;
}) {
  const { me } = useApp();
  const latest = useRef(move);
  latest.current = move;
  useLayoutEffect(() => {
    latest.current();
  }, [receipt.rootId]);
  return (
    <article
      className="m-post tx-pending"
      data-skip-read=""
      data-pending-transcript={receipt.rootId}
    >
      <div className="m-byline">
        <span className="m-author">
          <Avatar name={me.member.name} url={me.member.avatar} size={40} />
          <strong className="m-ellipsis">{me.member.name}</strong>
        </span>
        <span className="m-when">
          <time dateTime={receipt.createdAt}>
            {wallTime(receipt.createdAt)}
          </time>
        </span>
        {receipt.isPrivate && <PrivateBadge />}
        <TranscriptBadge />
      </div>
      <div className="m-post-content">
        <Status
          key={receipt.rootId}
          post={receipt}
          recorder
          pending={pending}
          waiting={receipt.waiting}
        />
      </div>
    </article>
  );
}
