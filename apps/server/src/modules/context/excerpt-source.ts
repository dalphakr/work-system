import type { CommandContext } from "../../registry.ts";
import { missing } from "../conversations/access.ts";
import { loadPosts, sharedThreadPolicy } from "./data.ts";
import { excerptLinks } from "./excerpt-links.ts";
import { publicBody } from "./memory-sources.ts";
import { digest } from "./representation.ts";
import { excerptRoute } from "./share-route.ts";

export async function excerptSource(
  ctx: CommandContext,
  threadId: string,
  sourceId: string,
  excludePrivateThreads?: boolean,
) {
  // Cloud mention reads have a separate, narrower policy and entry point.
  if (ctx.authenticatedMentionAgent || ctx.onBehalfOfCloudAgent) missing();
  const { channel, path, ids } = await excerptRoute(
    ctx,
    threadId,
    sourceId,
    excludePrivateThreads,
  );
  const policy = sharedThreadPolicy(ctx, excludePrivateThreads);
  const [post] = await loadPosts(ctx, channel, {
    ids: [sourceId],
    excludePrivateThreads,
    policy,
  });
  if (!post || post.deletedAt) missing();
  const { text, links } = await excerptLinks(ctx, publicBody(post), policy);
  const role = post.agent || post.kind === "answer" ? "agent" : "member";
  // A page version is a consistency check, never a capability. Bind it to
  // this reader, the forwarding path and the actual visible representation.
  const version = digest([
    ctx.actor.memberId,
    ctx.actor.role,
    path,
    [...ids],
    role,
    post.createdAt,
    post.editedAt,
    post.publishedAt,
    post.syncRevision,
    text,
  ]);
  return { text, version, role, ids, links } as const;
}
