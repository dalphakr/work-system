import {
  conversationCommands as chat,
  maxAttachmentBytes,
} from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { requireRepository, withTabletRepo } from "../git/index.ts";
import { tabletGit } from "../git/operations.ts";
import { padAction } from "../native.ts";
import { fromBase64, imageAsset } from "../plugin-files/assets.ts";
import {
  address,
  authorize,
  base64,
  changed,
  invalid,
  localResult,
  pathSchema,
  readOnly,
  stale,
} from "./access.ts";
import { checkout, inspect, read, sourceOf } from "./checkout.ts";
import { save } from "./edits.ts";

const copySchema = z.object({
  attachmentId: z.uuid(),
  source: z.enum(["remote", "local"]),
  branch: z.string().min(1),
  folder: z.union([z.literal(""), pathSchema]),
});
async function download(input: unknown, signal?: AbortSignal) {
  const { attachmentId: id, folder, source, branch } = copySchema.parse(input);
  if (source !== "remote")
    throw new LocalCommandError(
      "not_found",
      "This attachment isn't stored in the workspace.",
    );
  const file = await callCommand(chat.attachment, { id }, signal);
  if (
    file.id !== id ||
    !file.ready ||
    file.size < 0 ||
    file.size > maxAttachmentBytes ||
    /[/\\]/.test(file.name)
  )
    throw invalid();
  const path = pathSchema.parse(folder ? folder + "/" + file.name : file.name);
  const bytes = new Uint8Array(file.size);
  for (let offset = 0; offset < file.size; ) {
    signal?.throwIfAborted();
    const next = await callCommand(chat.download, { id, offset }, signal);
    const block = fromBase64(next.data);
    if (!block.length || offset + block.length > bytes.length) throw changed();
    bytes.set(block, offset);
    offset += block.length;
  }
  const latest = await callCommand(chat.attachment, { id }, signal);
  if (
    !latest.ready ||
    latest.id !== file.id ||
    latest.size !== file.size ||
    latest.name !== file.name
  )
    throw changed();
  return { path, bytes, branch, folder };
}

export const transfers = new Set([
  "local.files.open",
  "local.files.copyAttachment",
  "local.saveImage",
  "local.files.export",
  "local.customFile.locations",
]);

export function transfer(name: string, input: unknown, signal?: AbortSignal) {
  return localResult(async () => {
    if (name === "local.customFile.locations") {
      const { projectIds, ...identity } = z
        .object({
          projectIds: z.array(z.string()),
          expectedMemberId: z.string(),
          expectedWorkspaceId: z.string(),
        })
        .parse(input);
      const projects = [];
      for (const projectId of new Set(projectIds)) {
        signal?.throwIfAborted();
        try {
          const result = z
            .object({ branch: z.string().min(1) })
            .parse(
              await tabletGit(
                "local.getStatus",
                { ...identity, projectId, checkoutOnly: true },
                signal,
              ),
            );
          projects.push({ projectId, branch: result.branch });
        } catch (error) {
          if (
            !(error instanceof LocalCommandError) ||
            ![
              "not_connected",
              "folder_missing",
              "not_found",
              "forbidden",
            ].includes(error.code)
          )
            throw error;
        }
      }
      return { projects };
    }
    const args = address.parse(input);
    const opening = name === "local.files.open";
    if (
      !opening &&
      (args.ref || args.refOrigin || args.fileSource === "remote")
    )
      throw readOnly();
    const attachment =
      name === "local.files.copyAttachment"
        ? await download(input, signal)
        : null;
    return withTabletRepo(
      args.projectId,
      async (repo) => {
        authorize(repo, args, undefined, !opening);
        await requireRepository(repo);
        const c = await checkout(repo, args.branch, signal);
        if (attachment) {
          if (c.branch !== attachment.branch) throw stale();
          if (
            attachment.folder &&
            !(await inspect(repo, attachment.folder))?.isDirectory()
          )
            throw changed();
          await save(c, [
            { path: attachment.path, bytes: attachment.bytes, ifMatch: null },
          ]);
          return { path: attachment.path };
        }
        const { path } = z.object({ path: pathSchema }).parse(input);
        if (opening) {
          const file = await read(c, path, args.ref);
          signal?.throwIfAborted();
          await padAction("preview", {
            base64: base64(file.bytes),
            name: path.split("/").at(-1),
          });
          return { ok: true };
        }
        if (name === "local.saveImage") {
          if (!/\.(md|markdown)$/i.test(path)) throw readOnly();
          const { source, ...image } = z
            .object({
              source: z.string().min(1),
              mimeType: z.string(),
              data: z.string(),
              originalName: z.string().optional(),
            })
            .parse(input);
          if (
            source !== sourceOf(c, path) ||
            !(await inspect(repo, path))?.isFile()
          )
            throw changed();
          const img = await imageAsset(image);
          const stem = path.slice(0, path.lastIndexOf("/") + 1);
          const dot = img.name.lastIndexOf(".");
          for (let index = 0; index < 10000; index++) {
            const leaf = index
              ? img.name.slice(0, dot) + " " + index + img.name.slice(dot)
              : img.name;
            const relativePath = "assets/" + leaf;
            const destination = pathSchema.parse(stem + relativePath);
            if (await inspect(repo, destination)) continue;
            await save(c, [
              { path: destination, bytes: img.bytes, ifMatch: null },
            ]);
            return { relativePath };
          }
          throw invalid();
        }
        if (name === "local.files.export") {
          const data = z
            .object({
              sourcePath: pathSchema,
              uri: z.string(),
              viewId: z.string(),
              blob: z.string(),
            })
            .parse(input);
          if (data.sourcePath === path) throw readOnly();
          const verified = await callCommand(
            pluginCommands.verifyView,
            { viewId: data.viewId, uri: data.uri, operation: "write" },
            signal,
          );
          if (
            !verified.writable ||
            verified.projectId !== args.projectId ||
            verified.memberId !== repo.identity.memberId ||
            verified.workspaceId !== repo.identity.workspaceId ||
            verified.ref ||
            verified.filePath !== data.sourcePath ||
            verified.resourceUri !== data.uri
          )
            throw readOnly();
          const bytes = fromBase64(data.blob);
          if (!bytes.length || bytes.byteLength > 100 * 1024 * 1024)
            throw invalid();
          await save(c, [{ path, bytes, ifMatch: null }]);
          return { path };
        }
        throw invalid();
      },
      signal,
    );
  }, signal);
}
