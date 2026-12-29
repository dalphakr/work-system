import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { mime } from "@work-system/protocol/plugin-file-mime";
import type { pluginBridge } from "@work-system/protocol/plugins";
import { z } from "zod";
import { digest, invalid, pathSchema } from "../files/access.ts";
import { absolute, inspect, read } from "../files/checkout.ts";
import {
  conflict,
  type FileBinding,
  forbidden,
  inCheckout,
  type View,
  verify,
} from "./scope.ts";

const operation = z.strictObject({ operationId: z.uuid() });
const image = z.strictObject({
  data: z.base64().min(1),
  mimeType: z.string(),
  originalName: z.string().min(1).optional(),
});
const prepare = operation.extend({
  ifMatch: z.string().min(1).max(512),
  revision: z.int().min(0).max(2147483646),
  kind: z.enum(["paste", "drop"]),
  images: z.array(image).min(1),
});
type Receipt = { etag: string; revision: number };
export type Prepared = {
  paths: string[];
  bytes: Uint8Array[];
  hash: string;
  ifMatch: string;
  revision: number;
  committed?: { key: string; ack: Receipt };
};
export function fromBase64(value: unknown) {
  const decoded = atob(z.base64().parse(value));
  if (btoa(decoded) !== value) throw invalid();
  return Uint8Array.from(decoded, (c) => c.charCodeAt(0));
}

const formats = new Map([
  ["image/png", "png"],
  ["image/svg+xml", "svg"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/bmp", "bmp"],
  ["image/x-icon", "ico"],
  ["image/vnd.microsoft.icon", "ico"],
]);
function filename(input: z.output<typeof image>) {
  const ext = formats.get(input.mimeType);
  if (!ext) throw invalid();
  const d = new Date();
  const stamp = [
    d.getFullYear(),
    d.getMonth() + 1,
    d.getDate(),
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
  ]
    .map((v) => String(v).padStart(2, "0"))
    .join("");
  const name = input.originalName ?? `Pasted image ${stamp}.${ext}`;
  if (
    name.startsWith(".") ||
    /[\\/:\p{Cc}]/u.test(name) ||
    formats.get(mime(name)) !== ext
  )
    throw invalid();
  return name;
}
export async function imageAsset(value: unknown) {
  const input = image.parse(value);
  const bytes = fromBase64(input.data);
  if (bytes.length > 20 * 1024 * 1024) throw invalid();
  await inspectImage(bytes, input.mimeType);
  return { name: filename(input), bytes };
}
async function inspectImage(bytes: Uint8Array, mimeType: string) {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  const valid = {
    svg:
      mimeType === "image/svg+xml" &&
      new DOMParser().parseFromString(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        "image/svg+xml",
      ).documentElement.localName === "svg",
    png: starts(137, 80, 78, 71, 13, 10, 26, 10),
    jpg: starts(255, 216, 255),
    gif: /^GIF8[79]a/.test(head),
    bmp: head.startsWith("BM"),
    webp: head.startsWith("RIFF") && head.slice(8, 12) === "WEBP",
    ico: starts(0, 0, 1, 0),
    avif: /^ftypavi[fs]/.test(head.slice(4)),
  };
  if (!valid[formats.get(mimeType) as keyof typeof valid]) throw invalid();
  const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
  // Decode SVG as an inert image, never insert the supplied markup into the host.
  if (mimeType === "image/svg+xml") {
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode().catch(() => {
        throw invalid();
      });
      if (!image.naturalWidth || !image.naturalHeight) throw invalid();
    } finally {
      URL.revokeObjectURL(url);
    }
    return;
  }
  const bitmap = await createImageBitmap(blob, {
    resizeWidth: 1,
    resizeHeight: 1,
  }).catch(() => null);
  if (!bitmap) throw invalid();
  bitmap.close();
}
function directory(path: string) {
  return path.slice(0, path.lastIndexOf("/") + 1);
}
const normalized = (v: string) => v.normalize("NFC").toLowerCase();

export async function prepareImages(
  view: View,
  file: FileBinding,
  input: unknown,
  signal?: AbortSignal,
) {
  const { operationId, kind, images, ifMatch, revision } = prepare.parse(input);
  if (
    view.builtin !== "markdown" ||
    (kind === "paste"
      ? images.length !== 1 || images[0]?.originalName
      : images.some((i) => !i.originalName))
  )
    throw forbidden();
  const names = images.map(filename);
  const bytes = images.map((i) => {
    if (i.data.length > Math.ceil((20 * 1024 ** 2) / 3) * 4) throw invalid();
    const result = fromBase64(i.data);
    if (result.length > 20 * 1024 ** 2) throw invalid();
    return result;
  });
  const hash = digest([
    kind,
    images.map((i, n) => [
      i.originalName ?? null,
      i.mimeType,
      bytesToHex(sha256(bytes[n] as Uint8Array)),
    ]),
  ]);
  return inCheckout(view, file, true, signal, async (c) => {
    const check = () =>
      verify(
        view,
        file,
        "write",
        signal,
        {
          asset: {
            phase: "prepare",
            sourceKey: file.source,
            contentHash: hash,
            operationId,
            ifMatch,
            revision,
          },
        },
        c,
      );
    await check();
    if (
      view.etag !== ifMatch ||
      revision < view.revision ||
      (await read(c, file.path)).etag !== ifMatch
    )
      throw conflict();
    const old = view.prepared.get(operationId);
    if (old) {
      if (
        old.hash !== hash ||
        old.revision !== revision ||
        old.ifMatch !== ifMatch
      )
        throw conflict();
      return { operationId, revision, paths: [...old.paths] };
    }
    for (const [n, item] of images.entries())
      await inspectImage(bytes[n] as Uint8Array, item.mimeType);
    const folder = `${directory(file.path)}assets`;
    const info = await inspect(c.repo, folder);
    if (info && !info.isDirectory()) throw conflict();
    const used = new Set(
      (info
        ? await c.repo.fs.promises.readdir(absolute(c.repo, folder))
        : []
      ).map(normalized),
    );
    for (const op of view.prepared.values())
      for (const path of op.paths) used.add(normalized(path.slice(7)));
    const paths = names.map((name) => {
      let candidate = name;
      const dot = name.lastIndexOf(".");
      for (let i = 1; used.has(normalized(candidate)); i++)
        candidate = `${name.slice(0, dot)} ${i}${name.slice(dot)}`;
      used.add(normalized(candidate));
      const relative = `assets/${candidate}`;
      pathSchema.parse(directory(file.path) + relative);
      return relative;
    });
    await check();
    view.prepared.set(operationId, { paths, bytes, hash, ifMatch, revision });
    return { operationId, revision, paths: [...paths] };
  });
}

export async function cancelImages(
  view: View,
  file: FileBinding,
  input: unknown,
  signal?: AbortSignal,
) {
  const { operationId } = operation.parse(input);
  return inCheckout(view, file, true, signal, async (c) => {
    if (!view.prepared.get(operationId)?.committed)
      view.prepared.delete(operationId);
    await verify(
      view,
      file,
      "write",
      signal,
      {
        asset: { phase: "cancel", operationId },
      },
      c,
    );
    return { ok: true };
  });
}

function references(document: string, path: string) {
  const forms = new Set([
    path,
    encodeURI(path),
    path.split("/").map(encodeURIComponent).join("/"),
  ]);
  let count = 0;
  for (const form of forms) {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    count += Array.from(
      document.matchAll(
        new RegExp(`(?:^|[\\s(\\[<"'=:])${escaped}(?=$|[\\s)\\]>"'|#])`, "gu"),
      ),
    ).length;
  }
  return count;
}

type Write = z.output<(typeof pluginBridge)["openai/resources/write"]>;
export function assetCommit(
  view: View,
  file: FileBinding,
  args: Write,
  documentHash: string,
) {
  const {
    assetOperationIds: operationIds,
    revision,
    ifMatch,
    text: document,
  } = args;
  if (!revision || !ifMatch || !operationIds || document === undefined)
    throw invalid();
  const ops = operationIds.map((id) => {
    const op = view.prepared.get(id);
    if (!op || op.revision !== revision - 1 || op.ifMatch !== ifMatch)
      throw conflict();
    return op;
  });
  const key = digest([documentHash, [...operationIds].sort()]);
  const receipt = ops[0]?.committed?.ack;
  if (ops.some((op) => op.committed?.key !== (receipt ? key : undefined)))
    throw conflict();
  return {
    proof: {
      phase: "commit" as const,
      operationIds,
      documentHash,
      revision,
      ifMatch,
      sourceKey: file.source,
    },
    receipt,
    files(before?: Uint8Array) {
      if (!before) throw conflict();
      const prior = new TextDecoder("utf-8", { fatal: true }).decode(before);
      return ops.flatMap((op) =>
        op.paths.map((path, i) => {
          const bytes = op.bytes[i];
          if (!bytes || references(document, path) <= references(prior, path))
            throw conflict();
          return {
            path: pathSchema.parse(directory(file.path) + path),
            bytes,
            ifMatch: null,
          };
        }),
      );
    },
    record(ack: Receipt) {
      for (const op of ops) {
        op.committed = { key, ack };
        op.bytes = [];
      }
    },
  };
}
