import { useQueryClient } from "@tanstack/react-query";
import type { ConversationThread } from "@work-system/protocol/conversations";
import type {
  TranscriptionPost,
  TranscriptionStatus,
} from "@work-system/protocol/transcriptions";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  type ThreadSize,
  ThreadStackAvatar,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import {
  duration,
  timeRange,
} from "@work-system/ui/patterns/transcription/format";
import {
  AudioLines,
  CircleAlert,
  FileText,
  LoaderCircle,
  RotateCw,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ScreenProps } from "../../../feature";
import { postTimestamp } from "../../timestamps";
import { key } from "../data";
import { type PostMember, postAuthor } from "../post-author";
import { captureError, useCaptureClient, useCaptureState } from "./client";
import { useMeetingReader } from "./reader";

type Access = Pick<ScreenProps, "command" | "session">;
export function inProgress(post?: TranscriptionPost) {
  return !!post && post.status !== "failed" && post.status !== "ready";
}

// The count opens a recording for reading. A zero-count Reply button
// and actions on individual speech posts still request the editor.
export function isRecordingCount(row: ConversationThread) {
  return (
    row.transcription?.rootId === row.id &&
    (row.transcription.postCount ?? row.replyCount) > 0
  );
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
}: {
  p: Access;
  status: TranscriptionStatus;
  durationMs: number;
  speakerCount?: number;
  rootId?: string;
  error?: string;
  canManage: boolean;
  pending?: boolean;
}) {
  const client = useCaptureClient(p);
  const cache = useQueryClient();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  async function retry() {
    if (busy) return;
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
        {failed ? (
          <CircleAlert className="size-4 text-destructive" />
        ) : (
          <LoaderCircle className="size-4 animate-spin" />
        )}
        <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
          <div className="font-medium">
            {pending
              ? "Waiting to post"
              : failed
                ? "Couldn't create the thread from this transcript."
                : "Analyzing conversation"}
          </div>
          <div className="text-muted-foreground">
            {pending
              ? "Saved on this device. Not posted yet."
              : failed
                ? error || "Try again on the recording device."
                : labels[status]}
          </div>
          {(failure || (pending && error)) && (
            <p role="alert" className="text-destructive">
              {failure || error}
            </p>
          )}
        </div>
        {failed ? (
          canManage && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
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

export function Recording({
  p,
  row,
  members,
}: {
  p: Access;
  row: ConversationThread;
  members?: readonly PostMember[];
}) {
  const reader = useMeetingReader();
  const meta = row.transcription;
  if (!meta || row.deletedAt || meta.turn) return null;
  if (meta.status !== "ready")
    return <Processing key={meta.status} p={p} {...meta} />;
  return (
    <div className="@container relative">
      <div className="flex min-h-[50px] items-center gap-2.5 rounded-[10px] border border-input py-2 pr-2 pl-3 text-sm">
        <AudioLines className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Recorded conversation</div>
          <div className="text-xs text-muted-foreground">
            {timeRange(meta.recordedAt, meta.durationMs)} · {meta.speakerCount}{" "}
            {meta.speakerCount === 1 ? "speaker" : "speakers"}
          </div>
        </div>
        <div className="flex -space-x-1 @max-[460px]:hidden">
          {row.replyAuthors
            ?.filter((a) => a.speaker)
            .slice(0, 4)
            .map((a) => (
              <ThreadStackAvatar
                key={a.speaker?.id}
                person={postAuthor(a, members, p.session.member)}
              />
            ))}
        </div>
        {reader && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => reader.open(row, "original")}
          >
            <FileText />
            Transcript
          </Button>
        )}
      </div>
      {meta.incomplete && (
        <p className="mt-2 text-xs text-muted-foreground">
          Part of the conversation may be missing.
        </p>
      )}
    </div>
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
  const pending = useSyncExternalStore(
    client.subscribe,
    () => {
      const state = client.snapshot();
      if (state.phase === "error") return null;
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
    if (!pending) return;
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
  const pending = state.rootId === receipt.rootId && state.phase === "pending";
  const { session } = p;
  useEffect(() => {
    if (pending) return;
    const timer = setInterval(
      () =>
        void cache.invalidateQueries({
          queryKey: [...key({ session }), "list", false, receipt.channelId],
        }),
      3000,
    );
    return () => clearInterval(timer);
  }, [receipt, pending, session, cache]);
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
      status={receipt.isPrivate ? "private" : undefined}
      notSynced={pending}
      attachments={
        <Processing
          p={p}
          durationMs={receipt.durationMs}
          status={pending ? "failed" : "receiving"}
          pending={pending}
          canManage
          error={pending ? state.error : undefined}
        />
      }
    >
      <span className="font-medium">Transcribed conversation</span>
    </ThreadRow>
  );
}
