import type { CommandContext } from "../../registry.ts";
import {
  missing,
  requireThread,
  type Thread,
} from "../conversations/access.ts";
import { nearestAiRootId } from "./side-history.ts";
export async function postingParent(
  ctx: CommandContext,
  root: Thread,
  parentId?: string,
) {
  if (!parentId || parentId === root.id) return root;
  const parent = await requireThread(ctx, parentId, "write");
  if (
    root.agentPostKind !== "thread" ||
    root.authorId !== ctx.actor.memberId ||
    parent.authorId !== ctx.actor.memberId ||
    parent.channelId !== root.channelId ||
    (await nearestAiRootId(ctx, parent.id)) !== root.id
  )
    missing();
  return parent;
}
