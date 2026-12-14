import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, parseCommandInput } from "../../api.ts";
import { createUuid } from "../../uuid.ts";

export type PasteVersion = { uri: string; ifMatch: string; revision: number };
const maximum = 20 * 1024 * 1024;
const pasteRequest = pluginBridge["work-system/assets.paste"];
const path = z.string().regex(/^assets\/[^/\\]+$/);
interface Operation {
  version: PasteVersion;
  size?: number;
  mime?: string;
  dropEpoch?: number;
  hash?: string;
  canceled: boolean;
  stage?: Promise<string[]>;
  prepared?: string[];
  committed?: boolean;
  cleanup?: Promise<unknown>;
}
function denied(): never {
  throw new CommandError(
    "forbidden",
    "Paste an image into this document.",
    403,
  );
}
function changed(): never {
  throw new CommandError(
    "conflict",
    "The original document or edit changed.",
    409,
  );
}
export type DropStart = z.output<
  (typeof pluginBridge)["work-system/assets.dropStart"]
>;
type AssetSelection = z.output<
  (typeof pluginBridge)["work-system/assets.selection"]
>;
type AssetImage = { data: string; mimeType: string; originalName?: string };
async function dropImage(file: File): Promise<AssetImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { data: btoa(binary), mimeType: file.type, originalName: file.name };
}
export function observedPaste(
  host: {
    version(): PasteVersion | undefined;
    prepare(
      input: PasteVersion & {
        operationId: string;
        kind: "paste" | "drop";
        images: AssetImage[];
      },
    ): Promise<unknown>;
    cancel(id: string, uri: string): Promise<unknown>;
  },
  now = () => Date.now(),
) {
  const operations = new Map<string, Operation>();
  const seen = new Set<string>();
  let recent: number[] = [];
  let closed = false;
  let selection: AssetSelection | undefined;
  function verify(op: Operation, writing = false) {
    if (closed) denied();
    if (op.canceled && op.dropEpoch !== undefined) changed();
    if (op.canceled) denied();
    const v = host.version();
    if (
      !v ||
      v.uri !== op.version.uri ||
      v.ifMatch !== op.version.ifMatch ||
      (v.revision !== op.version.revision &&
        !(writing && v.revision === op.version.revision + 1)) ||
      (op.dropEpoch !== undefined &&
        !op.prepared &&
        selection?.selectionEpoch !== op.dropEpoch)
    )
      changed();
  }
  async function cancel(id: string) {
    const op = operations.get(id);
    if (!op || op.committed) return {};
    op.canceled = true;
    if (op.stage) {
      await op.stage.catch(() => {});
      op.cleanup ??= host.cancel(id, op.version.uri).catch((error) => {
        op.cleanup = undefined;
        throw error;
      });
      await op.cleanup;
    }
    return {};
  }
  function reserve(images: readonly Blob[]) {
    if (closed) denied();
    const v = host.version();
    if (!v)
      throw new CommandError(
        "read_only",
        "A writable local document is required.",
        403,
      );
    if (
      !images.length ||
      images.some(
        (image) =>
          !image.size || (image.type && !image.type.startsWith("image/")),
      )
    )
      throw new CommandError("invalid_input", "Paste an image.", 400);
    if (images.some((image) => image.size > maximum))
      throw new CommandError("too_large", "The image exceeds 20 MiB.", 413);
    const at = now();
    recent = recent.filter((t) => at - t < 60000);
    if (recent.length >= 30)
      throw new CommandError("rate_limited", "Too many image operations.", 429);
    recent.push(at);
    return { ...v };
  }
  async function stage(
    op: Operation,
    operationId: string,
    kind: "paste" | "drop",
    images: AssetImage[],
  ) {
    if (closed) denied();
    if (!op.committed) verify(op);
    op.stage ??= host
      .prepare({ ...op.version, operationId, kind, images })
      .then((value) => {
        const prepared = z
          .object({
            operationId: z.literal(operationId),
            revision: z.literal(op.version.revision),
            paths: z.array(path).length(images.length),
          })
          .parse(value);
        return prepared.paths;
      });
    const paths = await op.stage;
    if (!op.committed) {
      try {
        verify(op);
      } catch (error) {
        await cancel(operationId);
        throw error;
      }
    }
    op.prepared = paths;
    return paths;
  }
  return {
    async observe(inputId: string, image: Blob) {
      if (closed || seen.has(inputId)) denied();
      const v = reserve([image]);
      seen.add(inputId);
      const operationId = createUuid();
      const op: Operation = {
        version: { ...v },
        size: image.size,
        mime: image.type,
        canceled: false,
      };
      operations.set(operationId, op);
      const bytes = new Uint8Array(await image.arrayBuffer());
      verify(op);
      op.hash = bytesToHex(sha256(bytes));
      return { inputId, operationId, revision: v.revision };
    },
    async paste(raw: unknown) {
      const parsed = pasteRequest.safeParse(raw);
      if (!parsed.success) denied();
      const { data, mimeType, operationId, revision } = parsed.data;
      const op = operations.get(operationId);
      if (
        !op ||
        op.canceled ||
        !op.hash ||
        op.size === undefined ||
        op.mime !== mimeType ||
        data.length !== 4 * Math.ceil(op.size / 3)
      )
        denied();
      if (revision !== op.version.revision) changed();
      let binary: string;
      try {
        binary = atob(data);
      } catch {
        denied();
      }
      if (
        binary.length !== op.size ||
        bytesToHex(sha256(Uint8Array.from(binary, (c) => c.charCodeAt(0)))) !==
          op.hash
      )
        denied();
      const [prepared] = await stage(op, operationId, "paste", [
        { data, mimeType },
      ]);
      return pluginBridgeResults["work-system/assets.paste"].parse({
        operationId,
        path: prepared,
      });
    },
    selection(next: AssetSelection) {
      if (selection && next.selectionEpoch <= selection.selectionEpoch) return;
      selection = { ...next };
      for (const [id, op] of operations) {
        if (
          op.dropEpoch !== undefined &&
          !op.prepared &&
          !op.canceled &&
          (next.selectionEpoch !== op.dropEpoch ||
            next.revision !== op.version.revision)
        )
          void cancel(id).catch(() => {});
      }
    },
    async drop(
      files: readonly File[],
      point: { x: number; y: number },
      start: (input: DropStart) => Promise<boolean>,
      notify: (
        input: z.input<
          (typeof pluginBridge)["work-system/notifications/assets-dropped"]
        >,
      ) => Promise<void>,
    ) {
      const operationId = createUuid();
      try {
        const version = reserve(files);
        if (!selection || selection.revision !== version.revision) changed();
        const selectionEpoch = selection.selectionEpoch;
        const op: Operation = {
          version,
          dropEpoch: selectionEpoch,
          canceled: false,
        };
        operations.set(operationId, op);
        if (
          !(await start({
            operationId,
            revision: version.revision,
            selectionEpoch,
            ...point,
          }))
        )
          changed();
        verify(op);
        const images: AssetImage[] = [];
        for (const file of files) {
          images.push(await dropImage(file));
          verify(op);
        }
        const paths = await stage(op, operationId, "drop", images);
        await notify({
          operationId,
          revision: version.revision,
          ...point,
          paths,
        });
      } catch (error) {
        const failure = await cancel(operationId).then(
          () => error,
          (cleanupError) => cleanupError,
        );
        if (!closed)
          await notify({
            operationId,
            error: {
              code:
                z.object({ code: z.string().min(1) }).safeParse(failure).data
                  ?.code ?? "save_failed",
              message:
                failure instanceof Error
                  ? failure.message
                  : "Couldn't prepare the images.",
            },
          });
      }
    },
    write(raw: unknown) {
      const { assetOperationIds: ids } = parseCommandInput(
        z.object({ assetOperationIds: z.array(z.uuid()).optional() }),
        raw,
      );
      if (!ids?.length) return () => {};
      const write = parseCommandInput(
        z.object({
          uri: z.string(),
          revision: z.number().int(),
          ifMatch: z.string(),
          text: z.string(),
        }),
        raw,
      );
      if (new Set(ids).size !== ids.length) denied();
      const selected = ids.map((id) => {
        const op = operations.get(id);
        if (!op?.prepared || op.canceled || closed) denied();
        if (!op.committed) verify(op, true);
        if (
          write.uri !== op.version.uri ||
          write.ifMatch !== op.version.ifMatch ||
          write.revision !== op.version.revision + 1
        )
          changed();
        return op;
      });
      return () => {
        for (const op of selected) op.committed = true;
      };
    },
    cancel,
    invalidate: () => Promise.allSettled(Array.from(operations.keys(), cancel)),
    dispose() {
      closed = true;
      return Promise.allSettled(Array.from(operations.keys(), cancel));
    },
  };
}
