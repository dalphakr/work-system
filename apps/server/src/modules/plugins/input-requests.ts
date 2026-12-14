import { MemberInputs } from "@work-system/plugin-runtime";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";

// Input plugin tools ask members for while they run on this server (07 PB-09).
export const memberInputs = new MemberInputs();
const member = (ctx: CommandContext) =>
  `${ctx.actor.workspaceId}:${ctx.actor.memberId}`;

/** The request handler of one tool call, shown over a view or in the Agent's reply. */
export function askMember(
  ctx: CommandContext,
  target: { viewId: string } | { callId: string },
  plugin: { pluginId: string; displayName: string },
) {
  return memberInputs.ask(member(ctx), target, plugin);
}
export function cancelViewInputs(viewId: string) {
  memberInputs.cancel(
    ({ target }) => "viewId" in target && target.viewId === viewId,
  );
}
export function registerInputRequests(registry: Registry) {
  const list = pluginCommands.inputRequests;
  registry.register(list, async (target, ctx) =>
    list.output.parse({ requests: memberInputs.list(member(ctx), target) }),
  );
  registry.register(
    pluginCommands.answerInput,
    async ({ requestId, action, content }, ctx) => {
      const outcome = memberInputs.answer(
        member(ctx),
        requestId,
        action,
        content,
      );
      if (outcome === "missing")
        throw new CommandError(
          "not_found",
          "This request is no longer waiting for an answer.",
          404,
        );
      if (outcome !== "answered")
        throw new CommandError("invalid_input", outcome.message, 400, {
          inputIssues: [
            { path: `content.${outcome.field}`, message: outcome.message },
          ],
        });
      return { ok: true as const };
    },
  );
}
