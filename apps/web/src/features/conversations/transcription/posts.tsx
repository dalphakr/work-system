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
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ScreenProps } from "../../../feature";
import { postTimestamp } from "../../timestamps";
import { key } from "../data";
import { postAuthor } from "../post-author";
import { captureError, useCaptureClient, useCaptureState } from "./client";
import { recordingRoot } from "./native";

type Access = Pick<ScreenProps, "command" | "session">;
export function inProgress(post?: TranscriptionPost) {
  return !!post && post.status !== "failed" && post.status !== "ready";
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

export function RecordingProgress({
  p,
  row,
}: {
  p: Access;
  row: ConversationThread;
}) {
  const meta = row.transcription;
  if (!recordingRoot(row) || !meta || meta.status === "ready") return null;
  return <Processing key={meta.status} p={p} {...meta} />;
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
