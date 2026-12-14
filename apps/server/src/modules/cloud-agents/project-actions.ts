import { dataPullCommands } from "@work-system/protocol/data-pulls";
import {
  issueCommands,
  pullCommands,
  reviewDetails,
} from "@work-system/protocol/projects";
import type { CommandContext } from "../../registry.ts";
import {
  denied,
  findThread,
  missing,
  requireChannel,
} from "../conversations/access.ts";
import {
  type CloudAgent,
  requireCloudAgentChannel,
  requireCloudAgentRead,
} from "../conversations/cloud-agent-access.ts";
import { issueThreadId } from "../projects/issue-reference.ts";

// The project commands a cloud Agent runs itself (P-249 phase 2, 03). Each
// names the post it works on; the Agent may act only where it can read that
// post and, for a write, where it can be called (04 9-17). The command then
// checks the connector's own project access as usual.
const threadOf: Record<string, (input: Record<string, unknown>) => unknown> = {
  [issueCommands.get.name]: (input) => input.threadId,
  [issueCommands.attach.name]: (input) => input.threadId,
  [pullCommands.create.name]: (input) => input.issueId,
  [pullCommands.get.name]: (input) => input.pullId,
  [pullCommands.files.name]: (input) => input.pullId,
  [pullCommands.review.name]: (input) => input.pullId,
  [reviewDetails.timeline.name]: (input) => input.pullId,
  [dataPullCommands.get.name]: (input) => input.pullRequestId,
};
const reads = new Set<string>([
  issueCommands.get.name,
  pullCommands.get.name,
  pullCommands.files.name,
  reviewDetails.timeline.name,
  dataPullCommands.get.name,
]);

export const cloudAgentProjectCommands = new Set<string>([
  ...Object.keys(threadOf),
  issueCommands.create.name,
]);

export async function checkCloudAgentProjectCommand(
  ctx: CommandContext,
  agent: CloudAgent,
  name: string,
  input: unknown,
) {
  if (!cloudAgentProjectCommands.has(name)) return;
  const fields =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  // Private posts, posts to the channel and file mentions stay with members.
  if (fields.visibility === "private")
    denied("Cloud agents can create only public issues.");
  if (fields.sendToChannel === true)
    denied("Cloud agents can't send a pull request to the channel.");
  if (Array.isArray(fields.file_mentions) && fields.file_mentions.length)
    denied("Cloud agents can't mention files.");
  if (name === issueCommands.create.name) {
    if (typeof fields.channelId !== "string") return;
    await requireCloudAgentChannel(
      ctx,
      agent,
      await requireChannel(ctx, fields.channelId, true),
    );
    if (typeof fields.parentThreadId === "string")
      await requireCloudAgentRead(
        ctx,
        agent,
        (await findThread(ctx, fields.parentThreadId)) ?? missing(),
      );
    return;
  }
  const lookup =
    name === issueCommands.get.name
      ? issueCommands.get.input.safeParse(input)
      : undefined;
  const threadId = lookup?.success
    ? await issueThreadId(ctx, lookup.data)
    : threadOf[name]?.(fields);
  if (typeof threadId !== "string") return;
  const thread = (await findThread(ctx, threadId)) ?? missing();
  await requireCloudAgentRead(ctx, agent, thread);
  if (!reads.has(name))
    await requireCloudAgentChannel(
      ctx,
      agent,
      await requireChannel(ctx, thread.channelId, true),
    );
}
