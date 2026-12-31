import { members, user } from "@work-system/db/schema/account";
import { firstLine } from "@work-system/markdown/first-line";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { listProjects } from "../projects/access.ts";
import { readableAttachment } from "./attachment-scope.ts";
import { verifiedView } from "./bridge.ts";
import { type FileIndex, projectFileIndex } from "./file-index.ts";
import { readableReference } from "./file-scope.ts";
import { mime, roots } from "./files.ts";
import {
  conversationReadScope,
  scopedConversationContext,
  scopedPost,
} from "./reads.ts";
import { installation, listActiveFileTypes, releaseInfo } from "./releases.ts";

type Request = z.infer<typeof pluginCommands.resolveLinks.input>;
type Item = z.infer<typeof pluginCommands.resolveLinks.output>["items"][number];

// The caller resolves Markdown syntax, working-copy paths and external URLs.
// Only this request may reuse a lookup: another view may have different rights.
export async function resolveLinks(
  registry: Registry,
  ctx: CommandContext,
  { viewId, targets }: Request,
  fileIndex: FileIndex = projectFileIndex,
) {
  const view = await verifiedView(registry, ctx, viewId);
  const { t } = view;
  const fileProjects = new Map<string, string>();
  let workspaceTypes:
    | Awaited<ReturnType<typeof listActiveFileTypes>>
    | undefined;
  const trees = new Map<string, Awaited<ReturnType<FileIndex>>>();
  const scope = conversationReadScope(view);
  const ids = targets
    .filter((target) => target.kind === "member")
    .map((target) => target.id);
  const rows = ids.length
    ? await ctx.db
        .select({ id: members.id, name: user.name })
        .from(members)
        .innerJoin(user, eq(user.id, members.id))
        .where(
          and(
            eq(members.workspaceId, ctx.actor.workspaceId),
            inArray(members.id, ids),
          ),
        )
    : [];
  const names = new Map(rows.map((row) => [row.id, row.name]));
  async function lookup({
    kind,
    id,
  }: Request["targets"][number]): Promise<Item> {
    switch (kind) {
      case "file": {
        const f = await readableReference(registry, ctx, view, id, "remote");
        const ref = view.input.ref;
        const key = JSON.stringify([f.project.id, ref]);
        const tree =
          trees.get(key) ?? (await fileIndex(ctx, f.project.id, ref));
        trees.set(key, tree);
        const regular = tree.paths.includes(f.path);
        if (!regular) workspaceTypes ??= await listActiveFileTypes(ctx);
        const folder =
          !regular &&
          roots(
            tree.paths,
            [...view.fileTypes, ...(workspaceTypes ?? [])].filter(
              (t) => t.kind === "folder",
            ),
          ).includes(f.path);
        if (!folder && !regular) return { found: false };
        fileProjects.set(id, f.project.id);
        const name = f.path.split("/").at(-1) ?? f.path;
        const family = mime(name).split("/")[0];
        return {
          found: true,
          kind: "file",
          name,
          icon: folder
            ? "folder"
            : ["image", "video", "audio"].includes(family ?? "")
              ? `file-${family}`
              : "file-text",
        };
      }
      case "member": {
        const name = names.get(id);
        return name
          ? { found: true, kind, name, icon: "user" }
          : { found: false };
      }
      case "thread": {
        const post = await scopedPost(ctx, scope, id);
        // 01 D-45: private conversation links read as a label in the name.
        const previews = await rewriteConversationLinksForPreview(
          scopedConversationContext(ctx, scope),
          [post.body],
        );
        return {
          found: true,
          kind,
          name: firstLine(previews.get(post.body) ?? post.body) || "Thread",
          icon: "message-square",
        };
      }
      case "app": {
        const app = await installation(ctx, id);
        if (!app.enabled) return { found: false };
        const { catalog } = await releaseInfo(ctx, app);
        return {
          found: true,
          kind,
          name: catalog.metadata.displayName,
          icon: catalog.metadata.icon || "blocks",
        };
      }
      case "attachment": {
        const file = await readableAttachment(
          registry,
          ctx,
          t,
          `attachment://${id}`,
        );
        const type = mime(file.name);
        const family = type.split("/")[0];
        const icon =
          family && ["image", "video", "audio"].includes(family)
            ? `file-${family}`
            : type.startsWith("text/") || type === "application/pdf"
              ? "file-text"
              : "file";
        return { found: true, kind: "file", name: file.name, icon };
      }
    }
  }
  const cache = new Map<string, Item>();
  const items: Item[] = [];
  for (const target of targets) {
    const key = `${target.kind}:${target.id}`;
    let item = cache.get(key);
    if (!item) {
      try {
        item = await lookup(target);
      } catch (error) {
        if (
          !(error instanceof CommandError) ||
          ![403, 404].includes(error.status)
        )
          throw error;
        item =
          target.kind === "thread"
            ? { found: false, conversation: true }
            : { found: false };
      }
      cache.set(key, item);
    }
    items.push(item);
  }
  await verifiedView(registry, ctx, viewId);
  if (fileProjects.size) {
    const current = new Set(
      (await listProjects(ctx, false, false)).map((p) => p.id),
    );
    targets.forEach(({ kind, id }, index) => {
      const projectId = fileProjects.get(id);
      if (kind === "file" && projectId && !current.has(projectId))
        items[index] = { found: false };
    });
  }
  return { items };
}
