import { useQueryClient } from "@tanstack/react-query";
import type { ConversationThread } from "@work-system/protocol/conversations";
import type { RecordingConfirmation } from "@work-system/protocol/transcription-client";
import type {
  TranscriptionPost,
  TranscriptionStatus,
} from "@work-system/protocol/transcriptions";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { duration } from "@work-system/ui/patterns/transcription/format";
import {
  AudioLines,
  CircleAlert,
  Clock,
  CloudOff,
  LoaderCircle,
  RotateCw,
} from "lucide-react";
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
import { waitingForMacConsent } from "./legacy";
import { ModelAction, RecordingChoice } from "./models";
import { recordingRoot } from "./native";
import { type Receipt, recordingDecisions, useDecisions } from "./selection";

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

function savedDuration(ms: number) {
  return ms > 0 && ms < 1000 ? "<1 s" : duration(ms);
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
  status: Exclude<TranscriptionStatus, "selecting">;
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
  const [confirmation, setConfirmation] = useState<{
    notice: RecordingConfirmation;
    finish: (approved: boolean) => void;
  }>();
  const retrySession = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!canManage || !rootId) return;
    const session = new AbortController();
    retrySession.current = session;
    return () => session.abort();
  }, [client, canManage, rootId]);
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
    const signal = retrySession.current?.signal;
    if (busy || retryBlocked() || !signal || signal.aborted || !canManage)
      return;
    setBusy(true);
    setFailure("");
    try {
      if (paired) await client.retry();
      else
        await client.retry(
          rootId,
          (notice) =>
            new Promise<boolean>((resolve) => {
              if (signal.aborted) return resolve(false);
              const finish = (approved: boolean) => {
                window.removeEventListener("keydown", cancel);
                signal.removeEventListener("abort", abandon);
                setConfirmation(undefined);
                resolve(approved && !signal.aborted);
              };
              const abandon = () => finish(false);
              const cancel = (event: KeyboardEvent) => {
                if (event.key === "Escape") abandon();
              };
              signal.addEventListener("abort", abandon, { once: true });
              window.addEventListener("keydown", cancel);
              setConfirmation({ notice, finish });
            }),
        );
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
        {savedDuration(durationMs)}
        {speakerCount > 0 &&
          ` · ${speakerCount} ${speakerCount === 1 ? "speaker" : "speakers"}`}
      </p>
      {confirmation && canManage ? (
        <ModelAction
          workspaceName={p.session.workspace.name}
          selected={confirmation.notice}
          onOrganize={() => confirmation.finish(true)}
        />
      ) : (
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
      )}
    </div>
  );
}

function useHoursLeft(expires?: number) {
  const [, update] = useState(0);
  const remaining = expires === undefined ? undefined : expires - Date.now();
  const hour = 3_600_000;
  useEffect(() => {
    if (remaining === undefined || remaining <= 0) return;
    const refresh = () => update((n) => n + 1);
    const timer = window.setTimeout(refresh, remaining % hour || hour);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [remaining]);
  return remaining === undefined ? undefined : Math.ceil(remaining / hour);
}

function watchConnection(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

function RecordingNotice({
  durationMs,
  expired,
  name,
  hours,
}: {
  durationMs: number;
  expired?: boolean;
  name?: string;
  hours?: number;
}) {
  const Icon = expired ? Clock : CloudOff;
  return (
    <div className="relative space-y-4 text-sm">
      {(durationMs > 0 || hours !== undefined) && (
        <p className="text-muted-foreground">
          {[
            durationMs > 0 && savedDuration(durationMs),
            !expired && hours !== undefined && `${hours} h left to organize`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      <div
        role="status"
        className="flex items-center gap-2.5 rounded-[10px] border bg-background p-3"
      >
        <Icon className="size-4 shrink-0" strokeWidth={1.5} />
        <div className="min-w-0 wrap-anywhere">
          <div className="font-medium">
            {expired ? "Recording expired" : "Waiting for connection"}
          </div>
          <div className="text-muted-foreground">
            {expired
              ? "It wasn’t organized within 24 hours."
              : `Organizes with ${name || "the selected model"} when you’re back online.`}
          </div>
        </div>
      </div>
    </div>
  );
}

const connectionPending =
  "Waiting for a connection to post this transcription.";

function Selecting({
  p,
  rootId,
  channelId,
  durationMs,
  incomplete,
  canManage,
  onPicking,
}: {
  onPicking?: (open: boolean) => void;
  p: Access;
  rootId: string;
  channelId: string;
  durationMs: number;
  incomplete?: boolean;
  canManage: boolean;
}) {
  const client = useCaptureClient(p);
  const store = recordingDecisions(client);
  const decision = useDecisions(client).get(rootId);
  const hours = useHoursLeft(decision?.expires);
  const offline = useSyncExternalStore(
    watchConnection,
    () => window.navigator.onLine === false,
    () => false,
  );
  const waiting = useSyncExternalStore(
    client.subscribe,
    () => {
      const state = client.snapshot();
      return (
        state.rootId === rootId &&
        state.phase === "pending" &&
        state.error === connectionPending
      );
    },
    () => false,
  );
  useEffect(() => {
    if (canManage && !store.snapshot().has(rootId))
      void store.refresh(rootId, channelId);
  }, [store, rootId, channelId, canManage]);
  if (!canManage || decision?.channelId !== channelId) return null;
  if (hours !== undefined && hours <= 0)
    return <RecordingNotice durationMs={durationMs} expired />;
  if (decision.queued && (waiting || offline))
    return (
      <RecordingNotice
        durationMs={durationMs}
        name={decision.queuedName}
        hours={hours}
      />
    );
  if (decision.submitting || decision.queued)
    return (
      <Processing
        p={p}
        status="receiving"
        rootId={rootId}
        durationMs={durationMs}
        canManage
      />
    );
  return (
    <div className="relative space-y-4 text-sm">
      {(durationMs > 0 || hours !== undefined) && (
        <p className="text-muted-foreground">
          {[
            durationMs > 0 && savedDuration(durationMs),
            hours !== undefined && `${hours} h left to organize`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      <RecordingChoice
        client={client}
        recording={decision}
        incomplete={incomplete}
        onPicking={onPicking}
        session={p.session}
      />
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
  if (
    meta.status === "failed" &&
    meta.error === "The recording expired before a model was selected."
  )
    return <RecordingNotice durationMs={meta.durationMs} expired />;
  const recorder = meta.canManage && row.authorId === p.session.member.id;
  const failure =
    recorder && meta.status === "failed" ? meta.modelFailure : undefined;
  const platform = capturePlatform();
  const otherDevice =
    (platform !== "mac" &&
      (meta.source === "mac" || failure?.scope === "personal")) ||
    (platform === "ipad" && meta.source === "call");
  if (meta.status === "selecting")
    return (
      <Selecting
        key={row.id}
        p={p}
        rootId={row.id}
        channelId={row.channelId}
        durationMs={meta.durationMs}
        incomplete={meta.incomplete}
        canManage={recorder && !otherDevice}
      />
    );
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
      key={`${row.id}:${meta.status}`}
      p={p}
      {...meta}
      status={meta.status}
      canManage={recorder && !otherDevice}
      error={reason}
    />
  );
}

function useCaptureReceipt(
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
      // The controller has no local post to organize. A failed Stop and an
      // older, explicit consent hold still belong to the paired controls.
      if (
        state.phase === "stopping" &&
        state.source === "mac" &&
        capturePlatform() !== "mac" &&
        !waitingForMacConsent(state)
      )
        return null;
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

export function useReceipts(
  p: Access,
  channelId: string | undefined,
  serverRows: readonly ConversationThread[],
) {
  const client = useCaptureClient(p);
  const store = recordingDecisions(client);
  const decisions = useDecisions(client);
  const fallback = useCaptureReceipt(p, channelId, serverRows);
  useEffect(() => {
    if (!decisions.size) return;
    for (const row of serverRows) {
      if (decisions.has(row.id))
        store.acknowledge(
          row.id,
          recordingRoot(row) &&
            row.authorId === p.session.member.id &&
            row.transcription?.status === "selecting" &&
            row.transcription.canManage,
          row.transcription?.incomplete,
        );
    }
  }, [store, decisions, serverRows, p.session.member.id]);
  const [picking, setPicking] = useState<Receipt>();
  const receipts: Receipt[] = [];
  for (const { receipt } of decisions.values()) {
    if (
      receipt &&
      receipt.channelId === channelId &&
      !serverRows.some((row) => row.id === receipt.rootId)
    )
      receipts.push(receipt);
  }
  if (fallback && !decisions.get(fallback.rootId)?.receipt)
    receipts.push(fallback);
  // Preserve the actual listbox, pointer target and keyboard highlight while
  // the server replaces the optimistic post. Only defer a still-permitted row.
  const held =
    picking &&
    picking.channelId === channelId &&
    serverRows.find(
      (row) =>
        row.id === picking.rootId &&
        recordingRoot(row) &&
        row.authorId === p.session.member.id &&
        row.transcription?.canManage &&
        row.transcription.status === "selecting",
    );
  if (held && picking) receipts.push(picking);
  return { receipts, setPicking, heldId: held ? held.id : undefined };
}

export function PendingRecording({
  p,
  size,
  receipt,
  setPicking,
}: {
  setPicking?: (receipt?: Receipt) => void;
  p: Access;
  size: ThreadSize;
  receipt: Receipt;
}) {
  const client = useCaptureClient(p);
  const state = useCaptureState(client);
  const cache = useQueryClient();
  const same = state.rootId === receipt.rootId;
  const pending = same && state.phase === "pending";
  const platform = capturePlatform();
  const paired = same && state.source === "mac" && platform !== "mac";
  const store = recordingDecisions(client);
  const decision = useDecisions(client).get(receipt.rootId);
  const [restoredQueue, setRestoredQueue] = useState(false);
  useEffect(() => {
    let active = true;
    if (
      pending &&
      !paired &&
      !state.model &&
      !store.snapshot().has(receipt.rootId)
    )
      void store.refresh(receipt.rootId, receipt.channelId).then((result) => {
        if (active) setRestoredQueue(result === "absent");
      });
    return () => {
      active = false;
    };
  }, [pending, paired, state.model, store, receipt]);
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
        (decision?.isPrivate ?? (same ? state.isPrivate : receipt.isPrivate))
          ? "private"
          : undefined
      }
      notSynced={pending && !paired}
      actions={
        <div aria-hidden className={platform === "ipad" ? "h-8" : "h-7"} />
      }
      attachments={
        decision ? (
          <Selecting
            p={p}
            {...receipt}
            incomplete={same && state.incomplete}
            canManage
            onPicking={(open) => setPicking?.(open ? receipt : undefined)}
          />
        ) : pending &&
          !paired &&
          !state.model &&
          state.error === connectionPending ? (
          restoredQueue && <RecordingNotice durationMs={receipt.durationMs} />
        ) : (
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
        )
      }
    >
      <span className="font-medium">Transcribed conversation</span>
    </ThreadRow>
  );
}
