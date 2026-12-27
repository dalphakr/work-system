import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { pluginBridge } from "@work-system/protocol/plugins";
import type { z } from "zod";

export type FileSnapshot = { text: string; etag: string; revision?: number };
export type FileWrite = {
  text: string;
  ifMatch?: string | null;
  revision: number;
  assetOperationIds?: string[];
};
export type FileDraft = Omit<FileWrite, "assetOperationIds"> & {
  ifMatch: string;
};
export type SaveProblem =
  | "load-failed"
  | "conflict"
  | "source-changed"
  | "deleted"
  | "save-failed";
type ChangeReason = "changed" | "deleted" | "sourceChanged";
type ConflictChoice =
  | "keepEditing"
  | "overwrite"
  | "recreate"
  | "reload"
  | "discard";

export type FileState = {
  text: string;
  dirty: boolean;
  editable: boolean;
  reopening: boolean;
  problem: SaveProblem | null;
};

type FileTransport = {
  read: () => Promise<FileSnapshot>;
  write: (file: FileWrite) => Promise<{ etag: string; revision: number }>;
  readDraft: () => Promise<{
    draft: FileDraft | null;
    /** null means the source is gone. Older hosts omit the snapshot. */
    file?: FileSnapshot | null;
  }>;
  keepDraft: (draft: FileDraft) => Promise<{ revision: number }>;
  discardDraft: (draft: FileDraft) => Promise<void>;
  editing: (
    edit: z.input<(typeof pluginBridge)["work-system/editing"]>,
  ) => void | Promise<void>;
  readOnlyNotice: () => void;
};

export type AssetBase = { revision: number; current: () => boolean };
type AssetChange = {
  operationId: string;
  active: () => boolean;
  insert: () => boolean;
  commit: () => void;
  cancel: () => void;
};

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
}

export class MarkdownFileSync {
  private saved?: FileSnapshot;
  private text = "";
  private problem: SaveProblem | null = null;
  private epoch = 0;
  private externalRead?: number;
  private reload?: { epoch: number; etag?: string };
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;
  private savingText?: string;
  private reportedDirty = false;
  private recordedEdit: Promise<boolean> = Promise.resolve(true);
  private disposed = false;
  private reopening = false;
  private pendingWrite?: { ifMatch: string | null };
  private restoredDraft?: FileDraft;
  private keptText?: string;
  private keepOriginal = false;
  private assetWrite?: {
    change: AssetChange;
    revision: number;
    committed: boolean;
  };

  constructor(
    private readonly transport: FileTransport,
    private writable: boolean,
    private readonly onState: (state: FileState) => void,
  ) {}

  private get dirty() {
    const lastText = this.keepOriginal ? this.keptText : this.saved?.text;
    return (
      this.saved !== undefined &&
      (this.text !== lastText ||
        // After an external edit or deletion, saved.text no longer describes the disk.
        this.pendingWrite !== undefined ||
        (this.writable &&
          (this.problem === "conflict" || this.problem === "deleted")) ||
        (this.savingText !== undefined && this.text !== this.savingText))
    );
  }

  private get editable() {
    return (
      this.writable &&
      !this.reopening &&
      Boolean(this.saved?.etag) &&
      this.saved?.revision !== undefined &&
      (this.problem !== "source-changed" || this.dirty || this.keepOriginal)
    );
  }

  setWritable(writable: boolean) {
    if (this.disposed || this.reopening || this.writable === writable) return;
    if (!writable) this.cancelAsset();
    this.writable = writable;
    if (!writable) {
      clearTimeout(this.timer);
      ++this.epoch;
      this.pendingWrite = undefined;
      this.restoredDraft = undefined;
      this.keepOriginal = false;
      this.keptText = undefined;
      if (this.problem !== "source-changed") this.problem = null;
      this.text = this.saved?.text ?? "";
      this.savingText = undefined;
    }
    this.publish();
    if (this.problem !== "source-changed" && (!this.saved || writable))
      void this.read(writable);
  }

  private publish(revisionChanged = false) {
    if (this.disposed) return;
    const dirty = this.dirty;
    if (dirty !== this.reportedDirty || revisionChanged) {
      this.reportedDirty = dirty;
      const digest = dirty
        ? bytesToHex(sha256(new TextEncoder().encode(this.text)))
        : undefined;
      const revision = this.revision;
      // An external read may already have advanced the host past the visible text.
      const ifMatch = this.pendingWrite
        ? this.pendingWrite.ifMatch
        : (this.restoredDraft?.ifMatch ?? this.saved?.etag);
      this.recordedEdit = Promise.resolve(
        this.transport.editing({
          dirty,
          revision,
          digest,
          ...(digest &&
            ifMatch !== undefined && {
              pending: { revision, ifMatch, contentHash: digest },
            }),
        }),
      ).then(
        () => true,
        () => false,
      );
    }
    this.onState({
      text: this.text,
      dirty,
      editable: this.editable,
      reopening: this.reopening,
      problem: this.problem,
    });
  }

  load() {
    return this.read(true);
  }

  async waitForQueryEdit() {
    if (!(await this.recordedEdit))
      throw new Error("Couldn't confirm the file's editing status.");
  }

  queryInput() {
    const saved = this.saved;
    if (
      this.disposed ||
      this.reopening ||
      this.problem ||
      this.keepOriginal ||
      !saved?.etag ||
      saved.revision === undefined
    )
      return;
    const dirty = this.dirty;
    return {
      revision: {
        etag: saved.etag,
        revision: this.revision,
      },
      ...(dirty ? { documentText: this.text } : {}),
    };
  }

  get assetSelectionRevision() {
    return !this.disposed && this.editable && !this.problem
      ? this.revision
      : undefined;
  }

  assetBase(expectedRevision = this.revision): AssetBase | undefined {
    const epoch = this.epoch;
    const saved = this.saved;
    const current = () =>
      epoch === this.epoch &&
      !this.disposed &&
      !this.writing &&
      !this.assetWrite &&
      this.editable &&
      !this.problem &&
      !this.keepOriginal &&
      this.saved === saved &&
      this.revision === expectedRevision;
    return current() ? { revision: expectedRevision, current } : undefined;
  }

  async commitAsset(base: AssetBase, change: AssetChange) {
    if (!base.current()) {
      change.cancel();
      return false;
    }
    const pending = { change, revision: base.revision + 1, committed: false };
    this.assetWrite = pending;
    try {
      if (!change.insert() || this.revision !== pending.revision) {
        this.cancelAsset();
        return false;
      }
      await this.flush();
      return pending.committed;
    } finally {
      if (this.assetWrite === pending) this.cancelAsset();
    }
  }

  private cancelAsset() {
    const asset = this.assetWrite;
    this.assetWrite = undefined;
    asset?.change.cancel();
  }

  edit(text: string) {
    if (this.disposed || this.reopening) return;
    if (!this.editable) {
      this.transport.readOnlyNotice();
      return;
    }
    if (this.text === text) return;
    if (this.externalRead === this.epoch) {
      // The next action can be a conflict choice before this read completes.
      ++this.epoch;
      this.problem = "conflict";
    }
    this.text = text;
    ++this.revision;
    if (this.problem === "save-failed") this.problem = null;
    this.publish(true);
    clearTimeout(this.timer);
    if (this.dirty && (!this.problem || this.keepOriginal))
      this.timer = setTimeout(() => {
        void this.flush();
      }, 1000);
  }

  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.disposed) return false;
    if (this.problem === "save-failed") {
      this.problem = null;
      this.publish();
    }
    while (
      this.dirty &&
      this.editable &&
      (!this.problem || this.keepOriginal)
    ) {
      this.writing ??= this.save().finally(() => {
        this.writing = undefined;
      });
      if (!(await this.writing) || this.disposed) return false;
    }
    return !this.disposed && !this.dirty;
  }

  async changed(reason: ChangeReason, etag?: string) {
    if (this.disposed || this.reopening) return;
    if (reason === "changed" && etag && this.reload?.epoch === this.epoch) {
      // The host can observe the disk version as part of the explicit read.
      this.reload.etag = etag;
      return;
    }
    if (reason === "changed" && etag && etag === this.saved?.etag) return;
    if (this.keepOriginal) {
      if (reason !== "sourceChanged") return;
      const epoch = this.epoch;
      if ((await this.flush()) && epoch === this.epoch) await this.read(true);
      return;
    }
    if (reason !== "sourceChanged" && this.problem === "source-changed") return;
    this.cancelAsset();
    clearTimeout(this.timer);
    ++this.epoch;
    const dirty = this.dirty;
    this.pendingWrite = undefined;
    if (reason === "sourceChanged") {
      this.problem = "source-changed";
      this.publish();
      return;
    }
    if (reason === "deleted" && !dirty) {
      this.saved = undefined;
      this.text = "";
    }
    if (dirty || reason === "deleted") {
      this.problem = reason === "deleted" ? "deleted" : "conflict";
      this.publish();
      return;
    }
    await this.read(true, etag);
  }

  async resolve(choice: ConflictChoice, etag?: string): Promise<boolean> {
    if (this.disposed) return false;
    if (this.reopening) return choice === "reload";
    this.cancelAsset();
    clearTimeout(this.timer);
    const epoch = ++this.epoch;
    const revision = this.revision;
    const stale = () =>
      epoch !== this.epoch || this.disposed || revision !== this.revision;
    await this.writing;
    if (stale()) return false;
    if (choice === "keepEditing") {
      if (this.problem !== "source-changed" || !this.editable) return false;
      this.keepOriginal = true;
      return this.flush();
    }
    if (choice === "overwrite") {
      if (!this.editable) return false;
      if (this.problem !== "conflict" || !etag) return false;
      this.pendingWrite = { ifMatch: etag };
      this.problem = null;
      return this.flush();
    }
    if (choice === "recreate") {
      if (!this.editable || this.problem !== "deleted") return false;
      this.pendingWrite = { ifMatch: null };
      this.problem = null;
      return this.flush();
    }
    if (choice === "reload" && this.problem === "source-changed") {
      // The host opens the new source with a new view grant.
      this.reopening = true;
      this.saved = undefined;
      this.text = "";
      this.pendingWrite = undefined;
      this.restoredDraft = undefined;
      this.keepOriginal = false;
      this.keptText = undefined;
      this.problem = null;
      this.publish();
      return true;
    }
    if (choice === "discard") {
      if (this.restoredDraft && this.problem !== "source-changed") {
        try {
          await this.transport.discardDraft(this.restoredDraft);
        } catch {
          return false;
        }
        if (stale()) return false;
        this.restoredDraft = undefined;
      }
      this.text = "";
      this.saved = undefined;
      this.problem = "deleted";
      this.publish();
      return true;
    }
    this.keepOriginal = false;
    this.keptText = undefined;
    return this.read(false);
  }

  dispose() {
    this.disposed = true;
    this.cancelAsset();
    ++this.epoch;
    clearTimeout(this.timer);
  }

  private async read(
    restore: boolean,
    externalEtag?: string,
  ): Promise<boolean> {
    if (this.disposed || this.reopening) return false;
    const epoch = ++this.epoch;
    if (externalEtag) this.externalRead = epoch;
    const reload: typeof this.reload = restore ? undefined : { epoch };
    if (reload) this.reload = reload;
    const before = this.revision;
    const resuming = this.keepOriginal;
    const stale = () => epoch !== this.epoch || this.disposed;
    let draft: FileDraft | null = null;
    try {
      let snapshot: FileSnapshot | null | undefined;
      if (restore && this.writable) {
        const recovery = await this.transport
          .readDraft()
          .catch((error: unknown) => {
            const code = errorCode(error);
            if (code === "-32601" || code === "method_not_found") return null;
            throw error;
          });
        draft = recovery?.draft ?? null;
        snapshot = recovery?.file;
      }
      if (stale()) return false;
      if (resuming && (!draft || draft.ifMatch !== this.saved?.etag))
        return false;
      if (snapshot === null)
        throw Object.assign(new Error("The original file was deleted."), {
          code: "not_found",
        });
      const file = snapshot ?? (await this.transport.read());
      if (stale()) return false;
      if (resuming) {
        // Save any input made during either read to the original source first.
        if (!(await this.flush()) || stale()) return false;
        if (this.revision !== before || this.dirty) return this.read(true);
        if (draft?.text !== this.text) return false;
        this.keepOriginal = false;
        this.keptText = undefined;
      }
      const changed = () =>
        this.revision !== before ||
        (reload?.etag !== undefined && reload.etag !== file.etag);
      if (reload && this.restoredDraft && !changed()) {
        await this.transport.discardDraft(this.restoredDraft);
        if (stale()) return false;
        this.restoredDraft = undefined;
      }
      if (changed()) {
        if (this.problem !== "source-changed") {
          this.problem = "conflict";
        }
        this.publish();
        return false;
      }
      this.pendingWrite = undefined;
      this.saved = file;
      this.restoredDraft = draft ?? undefined;
      this.text = draft?.text ?? file.text;
      this.revision = Math.max(file.revision ?? 0, draft?.revision ?? 0);
      this.problem = draft && draft.ifMatch !== file.etag ? "conflict" : null;
      this.publish();
      if (draft && this.dirty && !this.problem)
        this.timer = setTimeout(() => {
          void this.flush();
        }, 1000);
      return true;
    } catch (error) {
      if (epoch !== this.epoch) return false;
      if (
        draft &&
        this.writable &&
        this.revision === before &&
        errorCode(error) === "not_found"
      ) {
        this.keepOriginal = false;
        this.keptText = undefined;
        this.saved = {
          text: "",
          etag: draft.ifMatch,
          revision: draft.revision,
        };
        this.restoredDraft = draft;
        this.text = draft.text;
        this.revision = draft.revision;
        this.problem = "deleted";
        this.publish();
        return true;
      }
      if (
        this.problem !== "source-changed" &&
        this.problem !== "conflict" &&
        this.problem !== "deleted"
      )
        this.problem = !this.saved
          ? "load-failed"
          : errorCode(error) === "not_found"
            ? "deleted"
            : "save-failed";
      this.publish();
      return false;
    } finally {
      if (this.externalRead === epoch) this.externalRead = undefined;
      if (this.reload === reload) this.reload = undefined;
    }
  }

  private async save(): Promise<boolean> {
    if (!this.saved || !this.editable) return false;
    const epoch = this.epoch;
    const text = this.text;
    const revision = this.revision;
    const asset = this.assetWrite;
    if (asset && asset.revision !== revision) {
      this.cancelAsset();
      return false;
    }
    this.savingText = text;
    try {
      if (this.keepOriginal) {
        const result = await this.transport.keepDraft({
          text,
          revision,
          ifMatch: this.saved.etag,
        });
        if (epoch !== this.epoch) return false;
        if (result.revision !== revision)
          throw new Error("Unexpected draft revision.");
        this.keptText = text;
        return true;
      }
      const authorized = this.pendingWrite;
      const input = {
        text,
        revision,
        ifMatch: authorized ? authorized.ifMatch : this.saved.etag,
        ...(asset && { assetOperationIds: [asset.change.operationId] }),
      };
      let result: Awaited<ReturnType<FileTransport["write"]>>;
      try {
        result = await this.transport.write(input);
      } catch (error) {
        if (
          !asset?.change.active() ||
          errorCode(error) !== undefined ||
          epoch !== this.epoch
        )
          throw error;
        // The host can acknowledge the same operation again if its first reply was lost.
        result = await this.transport.write(input);
      }
      if (epoch !== this.epoch) return false;
      if (result.revision !== revision)
        throw new Error("Unexpected saved revision.");
      this.pendingWrite = undefined;
      this.saved = { text, ...result };
      if (asset) {
        asset.committed = true;
        this.assetWrite = undefined;
        asset.change.commit();
      }
      if (this.restoredDraft) {
        const restored = this.restoredDraft;
        this.restoredDraft = undefined;
        await this.transport.discardDraft(restored).catch(() => {});
      }
      return epoch === this.epoch;
    } catch (error) {
      if (epoch !== this.epoch) return false;
      if (asset) this.cancelAsset();
      const code = errorCode(error);
      const conflict = code === "conflict" || code === "file_changed";
      if (conflict || code === "source_changed") {
        this.pendingWrite = undefined;
      }
      this.problem =
        this.keepOriginal || code === "source_changed"
          ? "source-changed"
          : conflict
            ? "conflict"
            : "save-failed";
      clearTimeout(this.timer);
      return false;
    } finally {
      this.savingText = undefined;
      if (epoch === this.epoch) this.publish();
    }
  }
}
