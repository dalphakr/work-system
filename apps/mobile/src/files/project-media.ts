import { commandErrorResponse } from "@work-system/protocol/command";
import {
  type ProjectMediaInput,
  projectMediaFormat,
  projectMediaInput,
} from "@work-system/protocol/project-media";
import { RequestError, type Workspace } from "../api";
import { native, randomId } from "../native";
import { fromBase64 } from "../transfer";

type Metadata = {
  status: number;
  body?: unknown;
  mime?: string;
  size?: number;
  revision?: string;
};

function invalid() {
  return new RequestError(
    "invalid_media",
    "This file could not be verified. Try again.",
    0,
  );
}

export type ProjectBlob = { bytes: Uint8Array<ArrayBuffer>; revision: string };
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
      progress?.(offset, size);
    }
    controller.signal.throwIfAborted();
    return { bytes, revision };
  } finally {
    lifetime.removeEventListener("abort", stop);
    signal.removeEventListener("abort", stop);
    await native("mediaClose", handle).catch(() => {});
  }
}
