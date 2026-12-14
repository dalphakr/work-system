import type { StagedMediaInsertion } from "@work-system/editor";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import type { connectHost } from "./bridge";
import type { AssetBase, MarkdownFileSync } from "./file-sync";

const pasteAsset = "work-system/assets.paste";
const cancelAsset = "work-system/assets.cancel";
const pasteReady = pluginBridge["work-system/notifications/assets-paste-ready"];
const dropped = pluginBridge["work-system/notifications/assets-dropped"];
const operationOnly = pluginBridge[cancelAsset].loose();
const selectAssets = "work-system/assets.selection";
export const startDrop = "work-system/assets.dropStart";
const assetSelection = pluginBridge[selectAssets];
const dropStart = pluginBridge[startDrop];

type Host = Pick<ReturnType<typeof connectHost>, "request">;
type Paste = {
  file: File;
  base: AssetBase;
  insertion: StagedMediaInsertion;
  stop: () => void;
};

export function pasteInputId(event: ClipboardEvent): string | null {
  const frame: Window & {
    workSystemPluginInput?: { pasteId(event: ClipboardEvent): string | null };
  } = window;
  return frame.workSystemPluginInput?.pasteId(event) ?? null;
}

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export function assetOperations(
  host: Host,
  sync: MarkdownFileSync,
  report: (message: string) => void,
  onCommit?: () => void,
) {
  const pastes = new Map<string, Paste>();
  const drops = new Map<
    string,
    {
      input: z.output<typeof dropStart>;
      base: AssetBase;
      insertion: StagedMediaInsertion;
      operation: ReturnType<typeof attempt>;
    }
  >();
  const known = new Set<string>();
  const active = new Set<() => void>();
  let selectionEpoch = 0;
  let selectionRevision: number | undefined;
  let selectionQueued = false;
  let closed = false;

  function cancel(id: string) {
    void host
      .request(
        cancelAsset,
        pluginBridge[cancelAsset].parse({ operationId: id }),
      )
      .catch(() => {});
  }

  function attempt(
    id: string,
    insertion: StagedMediaInsertion,
    onAbort?: () => void,
  ) {
    let canceled = false;
    function abort() {
      if (canceled) return;
      canceled = true;
      release();
      onAbort?.();
      cancel(id);
      insertion.cancel();
    }
    active.add(abort);
    insertion.signal.addEventListener("abort", abort, { once: true });
    function release() {
      active.delete(abort);
      insertion.signal.removeEventListener("abort", abort);
    }
    return {
      abort,
      release,
      commit(base: AssetBase, paths: string[]) {
        return sync.commitAsset(base, {
          operationId: id,
          active: () => !canceled,
          insert: () =>
            !canceled &&
            insertion.insert(
              paths.map((uri) => ({ kind: "image", uri, label: "" })),
            ),
          commit() {
            release();
            insertion.complete();
            onCommit?.();
          },
          cancel: abort,
        });
      },
    };
  }

  function rejectNotice(params: unknown) {
    const identified = operationOnly.safeParse(params);
    if (!identified.success) return;
    const { operationId } = identified.data;
    const staged = drops.get(operationId);
    if (staged) staged.operation.abort();
    else if (!known.has(operationId)) {
      known.add(operationId);
      cancel(operationId);
    }
  }

  function cancelPending() {
    for (const { insertion } of pastes.values()) insertion.cancel();
    for (const abort of active) abort();
  }

  function selectionChanged(epoch: number) {
    if (closed || !Number.isSafeInteger(epoch) || epoch <= selectionEpoch)
      return;
    selectionEpoch = epoch;
    selectionRevision = sync.assetSelectionRevision;
    for (const { operation } of drops.values()) operation.abort();
    if (selectionQueued) return;
    selectionQueued = true;
    // ProseMirror emits selection changes before onUpdate publishes the edit.
    queueMicrotask(() => {
      selectionQueued = false;
      if (!closed && selectionRevision !== undefined)
        void host
          .request(
            selectAssets,
            assetSelection.parse({
              selectionEpoch,
              revision: selectionRevision,
            }),
          )
          .then((response) => pluginBridgeResults[selectAssets].parse(response))
          .catch(() => {});
    });
  }

  return {
    selectionChanged,
    selectionRevisionChanged(epoch: number) {
      if (selectionEpoch && selectionRevision !== sync.assetSelectionRevision)
        selectionChanged(epoch);
    },
    paste(
      inputId: string | null,
      images: readonly File[],
      insertion: StagedMediaInsertion,
    ) {
      const id = pasteReady.shape.inputId.safeParse(inputId);
      const [file] = images;
      const base = sync.assetBase();
      if (
        closed ||
        !id.success ||
        !base ||
        !file ||
        images.length !== 1 ||
        pastes.has(id.data)
      ) {
        insertion.cancel();
        if (!closed)
          report(
            images.length > 1
              ? "Paste one image at a time."
              : "Couldn't start pasting the image.",
          );
        return;
      }
      report("");
      const key = id.data;
      const timer = setTimeout(() => {
        insertion.cancel();
        if (!closed) report("The host didn't prepare the pasted image.");
      }, 10_000);
      function stop() {
        pastes.delete(key);
        clearTimeout(timer);
        insertion.signal.removeEventListener("abort", stop);
      }
      pastes.set(key, { base, file, insertion, stop });
      insertion.signal.addEventListener("abort", stop, { once: true });
    },

    async pasteReady(params: unknown) {
      const parsed = pasteReady.safeParse(params);
      if (!parsed.success) return rejectNotice(params);
      const { inputId, operationId, revision } = parsed.data;
      if (known.has(operationId)) return;
      known.add(operationId);
      const paste = pastes.get(inputId);
      paste?.stop();
      if (
        closed ||
        !paste ||
        paste.base.revision !== revision ||
        !paste.base.current()
      ) {
        paste?.insertion.cancel();
        cancel(operationId);
        return;
      }
      const operation = attempt(operationId, paste.insertion);
      try {
        if (paste.file.size > 20 * 1024 * 1024)
          throw new Error("The image is larger than 20 MB.");
        const data = base64(new Uint8Array(await paste.file.arrayBuffer()));
        if (paste.insertion.signal.aborted || !paste.base.current()) {
          operation.abort();
          return;
        }
        const prepared = pluginBridgeResults[pasteAsset].parse(
          await host.request(
            pasteAsset,
            pluginBridge[pasteAsset].parse({
              operationId,
              revision,
              data,
              mimeType: paste.file.type,
            }),
          ),
        );
        if (prepared.operationId !== operationId)
          throw new Error("The host returned a different image operation.");
        if (paste.insertion.signal.aborted || !paste.base.current()) {
          operation.abort();
          return;
        }
        await operation.commit(paste.base, [prepared.path]);
      } catch (error) {
        if (!closed && !paste.insertion.signal.aborted)
          report(
            error instanceof Error ? error.message : "Couldn't save the image.",
          );
        operation.abort();
      } finally {
        operation.release();
      }
    },

    dropStart(
      params: unknown,
      stageAt: (x: number, y: number) => StagedMediaInsertion | undefined,
    ) {
      const parsed = dropStart.safeParse(params);
      if (!parsed.success || closed) return { accepted: false };
      const input = parsed.data;
      const { operationId, revision, x, y } = input;
      if (input.selectionEpoch !== selectionEpoch) return { accepted: false };
      const previous = drops.get(operationId);
      if (previous) {
        if (!previous.base.current()) {
          previous.operation.abort();
          return { accepted: false };
        }
        return {
          accepted:
            previous.input.revision === revision &&
            previous.input.x === x &&
            previous.input.y === y,
        };
      }
      if (known.has(operationId)) return { accepted: false };
      const base = sync.assetBase(revision);
      const insertion = base ? stageAt(x, y) : undefined;
      if (!base || !insertion || insertion.signal.aborted)
        return { accepted: false };
      known.add(operationId);
      const operation = attempt(operationId, insertion, () =>
        drops.delete(operationId),
      );
      drops.set(operationId, { input, base, insertion, operation });
      return { accepted: true };
    },

    async dropReady(params: unknown) {
      const parsed = dropped.safeParse(params);
      if (!parsed.success) return rejectNotice(params);
      const input = parsed.data;
      const started = drops.get(input.operationId);
      if (!started) {
        if (!("error" in input) && !known.has(input.operationId)) {
          known.add(input.operationId);
          cancel(input.operationId);
        }
        return;
      }
      drops.delete(input.operationId);
      const { base, insertion, operation } = started;
      if ("error" in input) {
        operation.abort();
        if (!closed) report(input.error.message);
        return;
      }
      if (
        closed ||
        started.input.selectionEpoch !== selectionEpoch ||
        input.revision !== base.revision ||
        !base.current() ||
        insertion.signal.aborted
      )
        return operation.abort();
      report("");
      try {
        await operation.commit(base, input.paths);
      } catch (error) {
        if (!closed && !insertion.signal.aborted)
          report(
            error instanceof Error
              ? error.message
              : "Couldn't save the dropped images.",
          );
        operation.abort();
      } finally {
        operation.release();
      }
    },

    cancelPending,
    dispose() {
      closed = true;
      cancelPending();
    },
  };
}
