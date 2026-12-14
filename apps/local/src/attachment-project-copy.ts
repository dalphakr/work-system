import { randomUUID } from "node:crypto";
import { link, lstat, open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  attachmentChunkBytes,
  conversationCommands as c,
  maxAttachmentBytes,
} from "@work-system/protocol/conversations";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { assertPathNamesWithinLimit } from "./file-operations.ts";
import { LocalError } from "./http.ts";
import { checkSession, git } from "./lifetime.ts";
import { branch, relativePath, safePath, verifyParent } from "./projects.ts";

export type AttachmentReader = (
  source: "remote" | "local",
  command: "attachment.get" | "attachment.read",
  input: { id: string; offset?: number },
) => Promise<unknown>;

const destination = z.object({
  attachmentId: z.uuid(),
  source: z.enum(["remote", "local"]),
  folder: z.union([z.literal(""), relativeFilePath]),
  branch: z.string().min(1),
});

export async function copyProjectAttachment(
  root: string,
  input: unknown,
  read: AttachmentReader,
  authorize: () => void | Promise<void>,
) {
  const {
    attachmentId: id,
    source,
    folder,
    branch: expectedBranch,
  } = destination.parse(input);
  const metadata = async () =>
    c.attachment.output.parse(await read(source, "attachment.get", { id }));
  const file = await metadata();
  if (
    file.id !== id ||
    !file.ready ||
    file.size < 0 ||
    file.size > maxAttachmentBytes ||
    /[/\\]/.test(file.name)
  )
    throw new LocalError(
      "invalid_attachment",
      "The original attachment is unavailable.",
    );
  const path = relativePath.parse(
    folder ? `${folder}/${file.name}` : file.name,
  );
  assertPathNamesWithinLimit(path);
  const target = safePath(root, path);
  await verifyParent(root, target);
  const parent = await lstat(dirname(target));
  const verifyDestination = async () => {
    await verifyParent(root, target);
    const current = await lstat(dirname(target));
    if (
      !current.isDirectory() ||
      current.dev !== parent.dev ||
      current.ino !== parent.ino ||
      (await branch(root)) !== expectedBranch
    )
      throw new LocalError(
        "file_changed",
        "The destination changed. Choose the folder again.",
        409,
      );
    if (
      await git(root, "check-ignore", "-q", "--", path).then(
        () => true,
        () => false,
      )
    )
      throw new LocalError("ignored_file", "The destination is ignored.");
    checkSession();
  };
  await verifyDestination();
  const temp = join(dirname(target), `.work-system-${randomUUID()}`);
  const handle = await open(temp, "wx", 0o600);
  try {
    for (let offset = 0; offset < file.size; ) {
      const { data } = c.download.output.parse(
        await read(source, "attachment.read", { id, offset }),
      );
      const bytes = Buffer.from(data, "base64");
      if (
        !bytes.length ||
        bytes.length > attachmentChunkBytes ||
        bytes.length > file.size - offset ||
        bytes.toString("base64") !== data
      )
        throw new LocalError("invalid_attachment", "Invalid attachment data.");
      checkSession();
      await handle.writeFile(bytes);
      offset += bytes.length;
    }
    const current = await metadata();
    if (
      !current.ready ||
      current.id !== id ||
      current.name !== file.name ||
      current.size !== file.size
    )
      throw new LocalError(
        "file_changed",
        "The original attachment changed.",
        409,
      );
    await authorize();
    await verifyDestination();
    await link(temp, target).catch((error) => {
      if (error.code === "EEXIST")
        throw new LocalError(
          "already_exists",
          "A file with this name already exists.",
          409,
        );
      throw error;
    });
    return { path };
  } finally {
    await handle.close();
    await rm(temp, { force: true });
  }
}
