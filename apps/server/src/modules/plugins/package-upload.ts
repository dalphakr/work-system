import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import {
  attachmentParts,
  attachments,
} from "@work-system/db/schema/conversations";
import { maxAttachmentBytes } from "@work-system/protocol/conversations";
import { relativeFilePath } from "@work-system/protocol/projects";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { fromBufferPromise } from "yauzl";
import { type CommandContext, CommandError } from "../../registry.ts";
import { invalid } from "./package.ts";
import { missing } from "./releases.ts";

async function unpack(bytes: Buffer) {
  const zip = await fromBufferPromise(bytes, {
    strictFileNames: true,
    validateEntrySizes: true,
  });
  const files: { path: string; bytes: Buffer }[] = [];
  const paths = new Map<string, { path: string; directory: boolean }>();
  const roots = new Set<string>();
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const directory = entry.fileName.endsWith("/");
      const path = directory ? entry.fileName.slice(0, -1) : entry.fileName;
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (
        !relativeFilePath.safeParse(path).success ||
        path.includes(":") ||
        (mode && mode !== (directory ? 0o040000 : 0o100000)) ||
        entry.isEncrypted() ||
        (directory && entry.uncompressedSize !== 0)
      )
        invalid("ZIP entries must be ordinary package files or directories.");
      const parts = path.split("/");
      let current = "";
      for (const [i, part] of parts.entries()) {
        if (!i) roots.add(part);
        current = current ? `${current}/${part}` : part;
        const key = current.normalize("NFC").toLowerCase();
        const isDir = directory || i < parts.length - 1;
        const previous = paths.get(key);
        if (
          previous &&
          (previous.path !== current || !isDir || !previous.directory)
        )
          invalid("Conflicting paths in the ZIP package.");
        paths.set(key, { path: current, directory: isDir });
      }
      if (directory) continue;
      if (
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize > maxAttachmentBytes - total
      )
        invalid("Plugin package exceeds 100 MB.");
      const buffer = Buffer.alloc(entry.uncompressedSize);
      let offset = 0;
      const stream = await zip.openReadStreamPromise(entry);
      for await (const chunk of stream) {
        if (!Buffer.isBuffer(chunk) || offset + chunk.length > buffer.length)
          invalid("Invalid ZIP entry size.");
        offset += chunk.copy(buffer, offset);
      }
      if (offset !== buffer.length || crc32(buffer) !== entry.crc32)
        invalid("Invalid ZIP entry contents.");
      total += buffer.length;
      files.push({ path, bytes: buffer });
    }
  } finally {
    zip.close();
  }
  if (
    !files.some(
      (f) => f.path === "plugin.json" || f.path === ".codex-plugin/plugin.json",
    ) &&
    roots.size === 1
  ) {
    const [root] = roots;
    const prefix = root + "/";
    if (files.every((f) => f.path.startsWith(prefix)))
      return files.map((f) => ({ ...f, path: f.path.slice(prefix.length) }));
  }
  return files;
}

export async function uploadedSource(
  ctx: CommandContext,
  uploadId: string,
  expectedHash?: string,
) {
  const [file] = await ctx.db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.id, uploadId),
        eq(attachments.workspaceId, ctx.actor.workspaceId),
        eq(attachments.uploaderId, ctx.actor.memberId),
        isNull(attachments.threadId),
        eq(attachments.agentOnly, false),
        sql`${attachments.createdAt} >= now() - interval '7 days'`,
      ),
    )
    .for("share");
  if (!file) throw missing();
  if (
    !file.ready ||
    file.received !== file.size ||
    !file.name.toLowerCase().endsWith(".zip") ||
    file.size > maxAttachmentBytes
  )
    invalid("Choose a complete ZIP upload of at most 100 MB.");
  const bytes = Buffer.alloc(file.size);
  let offset = 0;
  while (offset < bytes.length) {
    const parts = await ctx.db
      .select({ offset: attachmentParts.offset, data: attachmentParts.data })
      .from(attachmentParts)
      .where(
        and(
          eq(attachmentParts.attachmentId, uploadId),
          gte(attachmentParts.offset, offset),
        ),
      )
      .orderBy(attachmentParts.offset)
      .limit(16);
    if (!parts.length) invalid("Incomplete ZIP upload.");
    for (const part of parts) {
      const chunk = Buffer.from(part.data, "base64");
      if (
        part.offset !== offset ||
        !chunk.length ||
        offset + chunk.length > bytes.length
      )
        invalid("Incomplete ZIP upload.");
      offset += chunk.copy(bytes, offset);
    }
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (expectedHash && hash !== expectedHash)
    throw new CommandError(
      "revision_changed",
      "Inspect this package again.",
      409,
    );
  return packageSource(bytes, file.name, hash);
}

/** Uploaded and directory ZIPs use the same limits, path checks, and immutable source. */
export async function packageSource(bytes: Buffer, name: string, hash: string) {
  let files: Awaited<ReturnType<typeof unpack>>;
  try {
    files = await unpack(bytes);
  } catch (error) {
    if (error instanceof CommandError) throw error;
    invalid("The uploaded ZIP could not be read.");
  }
  return {
    projectId: null,
    path: name,
    commitSha: hash,
    treeSha: hash,
    files,
  };
}
