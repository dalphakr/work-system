import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { gitCommitSha, gitRefOrigin } from "@work-system/protocol/git-ref";
import { projectRef, relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { LocalCommandError } from "../../features/local/client.ts";
import type { withTabletRepo } from "../git/index.ts";

export type Repo = Parameters<Parameters<typeof withTabletRepo>[1]>[0];
export type TabletIdentity = Repo["identity"] & { checkoutBranch?: string };
export type TabletPath = {
  projectId: string;
  path: string;
  identity?: TabletIdentity;
  ref?: string | null;
  refOrigin?: z.infer<typeof gitRefOrigin>;
};
export const text = new TextEncoder();
export const digest = (parts: unknown[]) =>
  bytesToHex(sha256(text.encode(JSON.stringify(parts))));
export const pathSchema = relativeFilePath.refine(
  (path) =>
    path
      .split("/")
      .every(
        (part) =>
          text.encode(part).length <= 255 &&
          !/^(?:\.git|git~1)[ .]*$/i.test(
            part.normalize("NFKC").replace(/\p{Cf}/gu, ""),
          ),
      ) && !/[\ud800-\udfff]/u.test(path),
);
export const address = projectRef.extend({
  expectedMemberId: z.string().min(1).optional(),
  expectedWorkspaceId: z.string().min(1).optional(),
  branch: z.string().optional(),
  ref: gitCommitSha.nullish(),
  refOrigin: gitRefOrigin.optional(),
  fileSource: z.enum(["local", "remote"]).optional(),
});
export type Address = z.infer<typeof address>;
export const changed = () =>
  new LocalCommandError(
    "file_changed",
    "The file changed. Reload it before saving.",
  );
export const stale = () =>
  new LocalCommandError(
    "changes_changed",
    "The working copy changed. Refresh and try again.",
  );
export const missing = () =>
  new LocalCommandError("not_found", "File not found.");
export const invalid = () =>
  new LocalCommandError("invalid_input", "Invalid project file request.");
export const exists = () =>
  new LocalCommandError(
    "already_exists",
    "A file or folder with this name already exists.",
  );
export const readOnly = () =>
  new LocalCommandError("read_only", "This file is read-only.");
export const unsupported = () =>
  new LocalCommandError("unsupported_file", "This file cannot be opened.");
export const errorCode = (e: unknown) =>
  e && typeof e === "object" && "code" in e ? e.code : undefined;

export async function localResult<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  try {
    return await run();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LocalCommandError) throw error;
    if (error instanceof z.ZodError) throw invalid();
    if (error instanceof Error && error.name === "AbortError") throw error;
    switch (errorCode(error)) {
      case "ENOENT":
        throw missing();
      case "EEXIST":
        throw exists();
      case "ENOSPC":
        throw new LocalCommandError(
          "storage_full",
          "Free up device storage and try again.",
        );
      case "ENOTDIR":
      case "EISDIR":
      case "ELOOP":
        throw invalid();
      default:
        throw new LocalCommandError(
          "file_error",
          "Could not access the project files.",
        );
    }
  }
}

export function scopeOf(id: TabletIdentity) {
  return digest([
    id.storageOrigin ?? id.origin,
    id.workspaceId,
    id.memberId,
    id.projectId,
    id.repository.toLowerCase(),
    id.defaultBranch,
  ]);
}

export function authorize(
  repo: Repo,
  args: Address,
  expected: TabletIdentity | undefined,
  write: boolean,
) {
  const { identity: id } = repo;
  if (
    !id.memberId ||
    !id.workspaceId ||
    !id.origin ||
    (args.expectedMemberId && args.expectedMemberId !== id.memberId) ||
    (args.expectedWorkspaceId && args.expectedWorkspaceId !== id.workspaceId) ||
    (expected &&
      (expected.memberId !== id.memberId ||
        expected.workspaceId !== id.workspaceId ||
        expected.origin !== id.origin))
  )
    throw new LocalCommandError(
      "wrong_account",
      "The workspace account changed.",
    );
  if (
    !id.repository ||
    id.projectId !== args.projectId ||
    (expected && scopeOf(expected) !== scopeOf(id))
  )
    throw new LocalCommandError(
      "repository_mismatch",
      "The project repository changed.",
    );
  if (write && !repo.writable)
    throw new LocalCommandError(
      "forbidden",
      "Write access to this project is unavailable.",
    );
  if (write && (args.ref || args.refOrigin || args.fileSource === "remote"))
    throw readOnly();
  if (args.refOrigin && !args.ref) throw invalid();
}

export const base64 = (bytes: Uint8Array) => {
  const parts = [];
  for (let start = 0; start < bytes.length; start += 0x6000)
    parts.push(
      btoa(String.fromCharCode(...bytes.subarray(start, start + 0x6000))),
    );
  return parts.join("");
};
export function asText(path: string, bytes: Uint8Array) {
  if (
    bytes.subarray(0, 8192).includes(0) ||
    /\.(pdf|png|jpe?g|gif|webp|avif|bmp|ico|mp[34]|wav|m4[av]|ogg|flac|mov|webm)$/i.test(
      path,
    )
  )
    return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}
