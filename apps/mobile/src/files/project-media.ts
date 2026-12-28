import { commandErrorResponse } from "@work-system/protocol/command";
import {
  type ProjectMediaInput,
  projectMediaFormat,
  projectMediaInput,
} from "@work-system/protocol/project-media";
import { RequestError, type Workspace } from "../api";
import { native, observe, randomId } from "../native";
import { fromBase64 } from "../transfer";

type Metadata = {
  status: number;
  body?: unknown;
  mime?: string;
  size?: number;
  revision?: string;
  localStream?: boolean;
};

function invalid() {
  return new RequestError(
    "invalid_media",
    "This file could not be verified. Try again.",
    0,
  );
}

export type ProjectBlob = { bytes: Uint8Array<ArrayBuffer>; revision: string };
async function readLocalStream(
  transfer: string,
  bytes: Uint8Array,
  signal: AbortSignal,
  progress?: (bytes: number, total: number) => void,
) {
  // The address is constant. Neither a file nor a workspace can choose a URL
  // for this request. The Android host can serve the handle only once.
  if (location.origin !== "https://appassets.androidplatform.net")
    throw invalid();
  const response = await fetch("/reader", {
    headers: { "X-Work-System-Transfer": transfer },
    mode: "same-origin",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (
    response.status !== 200 ||
    !response.body ||
    response.headers.get("content-type")?.split(";")[0] !==
      "application/octet-stream"
  ) {
    await response.body?.cancel();
    throw invalid();
  }
  const reader = response.body.getReader();
  let offset = 0,
    last = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      if (value.byteLength > bytes.length - offset) throw invalid();
      bytes.set(value, offset);
      offset += value.byteLength;
      if (performance.now() - last > 120 || offset === bytes.length) {
        progress?.(offset, bytes.length);
        last = performance.now();
      }
    }
    if (offset !== bytes.length) throw invalid();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** One authorized GitHub blob, without placing the GitHub token or cookie in the reader. */
export async function readProjectMedia(
  api: Workspace,
  input: Omit<ProjectMediaInput, "knownRevision">,
  signal: AbortSignal,
  progress?: (bytes: number, total: number) => void,
  cached?: ProjectBlob,
): Promise<ProjectBlob> {
  const body = projectMediaInput.parse({
    ...input,
    knownRevision: cached?.revision,
  });
  const format = projectMediaFormat(body.path);
  if (!format) throw invalid();
  const transfer = randomId();
  const handle = { origin: api.origin, transfer };
  const lifetime = api.lifetime.signal;
  const controller = new AbortController();
  const stop = () => controller.abort();
  lifetime.throwIfAborted();
  signal.throwIfAborted();
  lifetime.addEventListener("abort", stop, { once: true });
  signal.addEventListener("abort", stop, { once: true });
  // On iPhone the network download completes before WebKit can read the
  // temporary file. Keep its byte count monotonic through both stages.
  let received = 0;
  const update = (offset: number, total: number) => {
    if (
      controller.signal.aborted ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(total) ||
      offset <= received ||
      offset > total ||
      total > format.limit
    )
      return;
    received = offset;
    progress?.(offset, total);
  };
  const unsubscribe = observe((event) => {
    if (
      event.event === "mediaProgress" &&
      event.token === transfer &&
      event.transferred !== undefined &&
      event.total !== undefined
    )
      update(event.transferred, event.total);
  });
  try {
    const result = await native<Metadata>(
      "mediaOpen",
      { ...handle, body },
      controller.signal,
    );
    controller.signal.throwIfAborted();
    if (result.status === 204) {
      if (!cached || result.revision !== cached.revision) throw invalid();
      return cached;
    }
    if (result.status !== 200) {
      const problem = commandErrorResponse.safeParse(result.body).data?.error;
      if (result.status === 401 || problem?.code === "unauthenticated")
        api.expired?.();
      throw new RequestError(
        problem?.code ?? "http_error",
        problem?.message ??
          (result.status === 404
            ? "Update your workspace server to read this file."
            : "Couldn't open this project file. Try again."),
        result.status,
        problem?.code === "too_large" ? problem.details?.byteSize : undefined,
      );
    }
    const { size, revision, mime } = result;
    if (
      size === undefined ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > format.limit ||
      mime !== format.type ||
      typeof revision !== "string" ||
      !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(revision)
    )
      throw invalid();
    const bytes = new Uint8Array(size);
    if (result.localStream) {
      await readLocalStream(transfer, bytes, controller.signal, update);
      controller.signal.throwIfAborted();
      return { bytes, revision };
    }
    let offset = 0;
    while (offset < size) {
      const part = await native<{ offset: number; data: string }>(
        "mediaRead",
        { ...handle, offset },
        controller.signal,
      );
      if (
        part.offset !== offset ||
        typeof part.data !== "string" ||
        part.data.length > 256 * 1024
      )
        throw invalid();
      const chunk = fromBase64(part.data);
      if (!chunk.length || chunk.length > size - offset) throw invalid();
      bytes.set(chunk, offset);
      offset += chunk.length;
      update(offset, size);
    }
    controller.signal.throwIfAborted();
    return { bytes, revision };
  } finally {
    unsubscribe();
    lifetime.removeEventListener("abort", stop);
    signal.removeEventListener("abort", stop);
    await native("mediaClose", handle).catch(() => {});
  }
}
