import { useQueryClient } from "@tanstack/react-query";
import type { ConversationThread } from "@work-system/protocol/conversations";
import type {
  TranscriptionPost,
  TranscriptionStatus,
} from "@work-system/protocol/transcriptions";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { duration } from "@work-system/ui/patterns/transcription/format";
import { AudioLines, CircleAlert, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ScreenProps } from "../../../feature";
import { postTimestamp } from "../../timestamps";
import { key } from "../data";
import { postAuthor } from "../post-author";
import {
  captureError,
  capturePlatform,
  useCaptureClient,
  useCaptureState,
} from "./client";
import { waitingForMacConsent } from "./models";
import { recordingRoot } from "./native";

type Access = Pick<ScreenProps, "command" | "session">;
export function inProgress(post?: TranscriptionPost) {
  return !!post && post.status !== "failed" && post.status !== "ready";
}

export function hasTranscriptReceipt(row: ConversationThread) {
  return recordingRoot(row) && row.transcription?.status !== "ready";
}

export function TranscriptBadge() {
  return (
    <Badge variant="secondary" className="text-foreground">
      <AudioLines
        aria-hidden
        strokeWidth={1.5}
        className="size-3 text-foreground"
      />
      Transcript
    </Badge>
  );
}

const labels = {
  receiving: "Saving transcript",
  separating: "Grouping speakers",
  organizing: "Organizing replies",
};
const step = { receiving: 1, separating: 2, organizing: 3 };
function Processing({
  p,
  status,
  durationMs,
  speakerCount = 0,
  rootId,
  error,
  canManage,
  pending,
  waitingForMac,
  paired,
}: {
  p: Access;
  status: TranscriptionStatus;
  durationMs: number;
  speakerCount?: number;
  rootId?: string;
  error?: string;
  canManage: boolean;
  pending?: boolean;
  waitingForMac?: boolean;
  paired?: boolean;
}) {
  const client = useCaptureClient(p);
  const cache = useQueryClient();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  function retryBlocked() {
    const state = client.snapshot();
    if (pending) return state.phase !== "pending" || state.rootId !== rootId;
    // A paired controller uses retry() to repeat Stop. Never send Stop when
    // retrying an older recording while another call is active.
    return (
      state.source === "mac" &&
      !state.model &&
      state.phase !== "idle" &&
      state.phase !== "error"
    );
  }
  const blocked = useSyncExternalStore(
    client.subscribe,
    retryBlocked,
    () => false,
  );
  async function retry() {
    if (busy || retryBlocked()) return;
    setBusy(true);
    setFailure("");
    try {
      if (pending) await client.retry();
      else if (rootId) await client.retry(rootId);
      void cache.invalidateQueries({ queryKey: key(p) });
    } catch (reason) {
      setFailure(captureError(reason));
    } finally {
      setBusy(false);
    }
  }
  if (status === "ready") return null;
  const failed = status === "failed";
  const attention = failed || waitingForMac;
  const title = waitingForMac
    ? "Waiting for your Mac"
    : pending
      ? "Waiting to post"
      : failed
        ? "Couldn’t create the thread from this transcript."
        : "Analyzing conversation";
  const description = waitingForMac
    ? "Allow the workspace model there to create these private threads."
    : pending
      ? paired
        ? error || "Waiting for your Mac."
        : "Saved on this device. Not posted yet."
      : failed
        ? error || "Try again on the device that recorded this conversation."
        : labels[status];
  return (
    <div className="relative space-y-4 text-sm">
      <p className="text-muted-foreground">
        {duration(durationMs)}
        {speakerCount > 0 &&
          ` · ${speakerCount} ${speakerCount === 1 ? "speaker" : "speakers"}`}
      </p>
      <div
        role="status"
        className="flex flex-wrap items-center gap-2.5 rounded-[10px] border p-3"
      >
        {attention ? (
          <CircleAlert className="size-4 shrink-0 text-destructive" />
        ) : (
          <LoaderCircle className="size-4 animate-spin" />
        )}
        <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
          <div className="font-medium">{title}</div>
          <div className="text-muted-foreground">{description}</div>
          {(failure || (pending && !paired && error)) && (
            <p role="alert" className="text-destructive">
              {failure || error}
            </p>
          )}
        </div>
        {attention ? (
          !waitingForMac &&
          canManage && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || blocked}
              onClick={() => void retry()}
            >
              <RotateCw />
              Try again
            </Button>
          )
        ) : (
          <span className="text-muted-foreground tabular-nums">
            {step[status]} of 3
          </span>
        )}
      </div>
    </div>
  );
}

export function RecordingProgress({
  p,
  row,
}: {
  p: Access;
  row: ConversationThread;
}) {
  const meta = row.transcription;
  if (!recordingRoot(row) || !meta || meta.status === "ready") return null;
  const recorder = meta.canManage && row.authorId === p.session.member.id;
  const failure =
    recorder && meta.status === "failed" ? meta.modelFailure : undefined;
  const platform = capturePlatform();
  const otherDevice =
    (platform !== "mac" &&
      (meta.source === "mac" || failure?.scope === "personal")) ||
    (platform === "ipad" && meta.source === "call");
  let reason =
    meta.error?.trim() ||
    "The recording device couldn’t finish the transcription.";
  if (otherDevice && recorder) {
    reason = "Try again on the device that recorded this conversation.";
  } else if (failure?.name.trim()) {
    reason =
      failure.scope === "personal"
        ? `Reconnect ${failure.name} on this Mac, then try again.`
        : `${failure.name} didn’t respond.`;
  }
  return (
    <Processing
      key={meta.status}
      p={p}
      {...meta}
      canManage={recorder && !otherDevice}
      error={reason}
    />
  );
}

type Receipt = {
  rootId: string;
  channelId: string;
  createdAt: string;
  durationMs: number;
  isPrivate: boolean;
};

export function useReceipt(
  p: Access,
  channelId: string | undefined,
  serverRows: readonly ConversationThread[],
) {
  const client = useCaptureClient(p);
  const [receipt, setReceipt] = useState<Receipt>();
  const posted = useRef<string | undefined>(undefined);
  useEffect(() => {
    posted.current = undefined;
    return client.subscribePosted((rootId, id) => {
      if (id === channelId) posted.current = rootId;
    });
  }, [client, channelId]);
  const pending = useSyncExternalStore(
    client.subscribe,
    () => {
      const state = client.snapshot();
      if (state.phase === "error" || state.phase === "paused") return null;
      return channelId &&
        channelId === state.channelId &&
        (state.phase === "pending" || state.phase === "stopping")
        ? state.rootId
        : undefined;
    },
    () => undefined,
  );
  const ack = serverRows.some((row) => row.id === (pending ?? receipt?.rootId));
  useEffect(() => {
    if (ack || !channelId || pending === null) {
      setReceipt(undefined);
      return;
    }
    if (!pending) {
      // A paired discard can end a frozen Stop without ever creating a post.
      setReceipt((current) =>
        current?.rootId === posted.current ? current : undefined,
      );
      return;
    }
    const state = client.snapshot();
    if (state.rootId !== pending) return;
    setReceipt((current) =>
      current?.rootId === pending
        ? current
        : {
            rootId: pending,
            channelId,
            createdAt: new Date().toISOString(),
            durationMs: state.elapsedMs,
            isPrivate: state.isPrivate,
          },
    );
  }, [client, pending, channelId, ack]);
  return !ack && receipt?.channelId === channelId ? receipt : undefined;
}

export function PendingRecording({
  p,
  size,
  receipt,
}: {
  p: Access;
  size: ThreadSize;
  receipt: Receipt;
}) {
  const client = useCaptureClient(p);
  const state = useCaptureState(client);
  const cache = useQueryClient();
  const same = state.rootId === receipt.rootId;
  const pending = same && state.phase === "pending";
  const paired = same && state.source === "mac" && !state.model;
  const waitingForMac = same && waitingForMacConsent(state);
  const { session } = p;
  useEffect(() => {
    if (pending || waitingForMac) return;
    const timer = setInterval(
      () =>
        void cache.invalidateQueries({
          queryKey: [...key({ session }), "list", false, receipt.channelId],
        }),
      3000,
    );
    return () => clearInterval(timer);
  }, [receipt, pending, waitingForMac, session, cache]);
  return (
    <ThreadRow
      size={size}
      author={postAuthor(
        { authorId: session.member.id },
        undefined,
        session.member,
      )}
      {...postTimestamp(receipt.createdAt, false, size)}
      afterTimestamp={<TranscriptBadge />}
      status={
        (same ? state.isPrivate : receipt.isPrivate) ? "private" : undefined
      }
      notSynced={pending && !paired}
      attachments={
        <Processing
          p={p}
          rootId={receipt.rootId}
          durationMs={receipt.durationMs}
          status={pending ? "failed" : "receiving"}
          pending={pending}
          paired={paired}
          waitingForMac={waitingForMac}
          canManage={!waitingForMac}
          error={pending && !waitingForMac ? state.error : undefined}
        />
      }
    >
      <span className="font-medium">Transcribed conversation</span>
    </ThreadRow>
  );
}
