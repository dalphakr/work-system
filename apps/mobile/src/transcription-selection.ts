import type {
  RecordingSelection,
  TranscriptionClient,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import type { TranscriptionPost } from "@work-system/protocol/transcriptions";
import {
  confirmedModel,
  expiredRecording,
  modelKey,
  type PhoneModel,
} from "./transcription-model";

type Recorder = Pick<
  TranscriptionClient,
  | "snapshot"
  | "subscribeSelection"
  | "subscribePosted"
  | "getSelection"
  | "organize"
>;

type SavedSelection = RecordingSelection &
  Pick<TranscriptionPost, "incomplete">;

export type PhoneSelection = SavedSelection & {
  // The server row replaces this presentation only. The picker, selected
  // route and submission still belong to the same root in either location.
  local?: TranscriptionPost & { createdAt: string };
  chosen?: string;
  phase: "selecting" | "saving" | "queued" | "expired";
  queuedName?: string;
  error?: unknown;
};

export function recordingNotice(
  post: TranscriptionPost,
  recorder: boolean,
  entry: PhoneSelection | undefined,
  offline: boolean,
) {
  if (expiredRecording(post)) return { kind: "expired" } as const;
  if (
    !recorder ||
    !post.canManage ||
    post.status !== "selecting" ||
    post.rootId !== entry?.rootId ||
    (post.source !== "room" && post.source !== "file")
  )
    return;
  if (entry.phase === "expired") return { kind: "expired" } as const;
  if (entry.phase === "queued" && offline)
    return {
      kind: "queued" as const,
      name: entry.queuedName?.trim() || "the selected model",
      expires: entry.expires,
    };
}

function expiredEntry({
  rootId,
  channelId,
  isPrivate,
  local,
}: PhoneSelection): PhoneSelection {
  return { rootId, channelId, isPrivate, local, phase: "expired" };
}

function placeholder(
  { rootId }: RecordingSelection,
  current: TranscriptionState,
): PhoneSelection["local"] {
  return {
    rootId,
    source: current.source,
    durationMs: current.elapsedMs,
    speakerCount: 0,
    incomplete: current.incomplete,
    status: "selecting",
    canManage: true,
    revision: 0,
    createdAt: new Date().toISOString(),
  };
}

// Scoped to one signed-in recorder. No model permission or speech is cached
// here. The device vault owns recovery and the server owns model admission.
export class PhoneRecordings {
  private entries = new Map<string, PhoneSelection>();
  private listeners = new Set<() => void>();
  private disposed = false;
  private expiry = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    private client: Recorder,
    private reloadModels: (channelId: string) => void,
    private remember?: (isPrivate: boolean, key: string) => void,
  ) {}

  snapshot = () => this.entries;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(rootId: string, item?: PhoneSelection) {
    if (this.disposed) return;
    const previous = this.entries.get(rootId);
    if (item?.expires !== previous?.expires || !item) {
      clearTimeout(this.expiry.get(rootId));
      this.expiry.delete(rootId);
      if (item?.expires !== undefined) {
        const remaining = item.expires - Date.now();
        if (remaining <= 0) item = expiredEntry(item);
        else
          this.expiry.set(
            rootId,
            setTimeout(() => {
              const entry = this.entries.get(rootId);
              if (entry) this.update(rootId, expiredEntry(entry));
            }, remaining),
          );
      }
    }
    this.entries = new Map(this.entries);
    if (item) this.entries.set(rootId, item);
    else this.entries.delete(rootId);
    for (const notify of this.listeners) notify();
  }

  listen() {
    this.disposed = false;
    const selection = this.client.subscribeSelection(
      (recording: SavedSelection) => {
        const current = this.client.snapshot();
        if (current.source === "mac" || current.source === "call") return;
        this.update(recording.rootId, {
          ...recording,
          incomplete: recording.incomplete || current.incomplete,
          phase: "selecting",
          local: placeholder(recording, current),
        });
      },
    );
    const posted = this.client.subscribePosted((rootId) => {
      void this.refresh(rootId);
    });
    return () => {
      selection();
      posted();
      this.disposed = true;
      for (const timer of this.expiry.values()) clearTimeout(timer);
      this.expiry.clear();
      this.entries.clear();
    };
  }

  delivered(rootId: string, incomplete?: boolean) {
    const entry = this.entries.get(rootId);
    if (entry && (entry.local || (incomplete && !entry.incomplete)))
      this.update(rootId, {
        ...entry,
        local: undefined,
        incomplete: entry.incomplete || incomplete,
      });
  }

  forget(rootId: string) {
    if (this.entries.has(rootId)) this.update(rootId);
  }

  async refresh(rootId: string) {
    const previous = this.entries.get(rootId);
    if (
      this.disposed ||
      previous?.phase === "saving" ||
      previous?.phase === "expired"
    )
      return;
    const recording: SavedSelection | undefined | null = await this.client
      .getSelection(rootId)
      .catch(() => null);
    if (this.disposed || recording === null) return;
    const current = this.entries.get(rootId);
    if (current?.phase !== previous?.phase) return;
    if (!recording) {
      if (current?.phase === "selecting") this.forget(rootId);
      return;
    }
    if (
      recording.rootId !== rootId ||
      (current && current.channelId !== recording.channelId)
    )
      return;
    if (current?.phase === "queued") this.reloadModels(recording.channelId);
    const expires = recording.expires ?? current?.expires;
    const state = this.client.snapshot();
    const incomplete =
      current?.incomplete ||
      recording.incomplete ||
      (state.rootId === rootId ? state.incomplete : undefined);
    if (
      current?.phase === "selecting" &&
      current.isPrivate === recording.isPrivate &&
      current.incomplete === incomplete &&
      current.expires === expires
    )
      return;
    const restored =
      !current &&
      state.phase === "pending" &&
      state.rootId === rootId &&
      state.channelId === recording.channelId;
    this.update(rootId, {
      ...current,
      ...recording,
      ...(restored && { local: placeholder(recording, state) }),
      expires,
      incomplete,
      queuedName: undefined,
      phase: "selecting",
    });
  }

  choose(rootId: string, model: PhoneModel) {
    const entry = this.entries.get(rootId);
    if (entry?.phase === "selecting")
      this.update(rootId, {
        ...entry,
        chosen: modelKey(model),
        error: undefined,
      });
  }

  async organize(displayed: PhoneSelection, model: PhoneModel) {
    const { rootId } = displayed;
    const entry = this.entries.get(rootId);
    if (
      this.disposed ||
      entry !== displayed ||
      entry.phase !== "selecting" ||
      (entry.chosen !== undefined && entry.chosen !== modelKey(model))
    )
      return;
    if (entry.expires !== undefined && entry.expires <= Date.now()) {
      this.update(rootId, expiredEntry(entry));
      return;
    }
    this.update(rootId, {
      ...entry,
      phase: "saving",
      chosen: modelKey(model),
      error: undefined,
    });
    try {
      await this.client.organize(
        rootId,
        confirmedModel(model, entry.isPrivate),
      );
      if (!this.disposed && model.scope === "workspace" && !model.costNotice)
        this.remember?.(entry.isPrivate, model.selectionKey);
      const saved = this.entries.get(rootId);
      if (saved?.phase !== "saving") return;
      this.update(rootId, {
        ...saved,
        phase: "queued",
        queuedName: model.name,
      });
    } catch (error) {
      const failed = this.entries.get(rootId);
      if (failed?.phase !== "saving") return;
      this.update(rootId, { ...failed, phase: "selecting", error });
    }
    // A rejection event may race the local write. Consult the vault again
    // once the write has settled, even when the server post is still loading.
    await this.refresh(rootId);
  }
}
