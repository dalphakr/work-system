import { members } from "@work-system/db/schema/account";
import { accountCommands } from "@work-system/protocol";
import { and, eq } from "drizzle-orm";
import {
  integratedSettings,
  setIntegratedAddress,
  setLanAccess,
} from "../../integrated-network.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "../../registry.ts";
import { isLocal } from "./auth.ts";
import { readServerInfo } from "./public.ts";
import { currentRequest } from "./request.ts";

function hostSettings(ctx: CommandContext) {
  requireRole(ctx.actor, "owner");
  const settings = integratedSettings();
  if (!settings)
    throw new CommandError(
      "not_found",
      "Integrated server settings are unavailable.",
      404,
    );
  const state = currentRequest();
  if (!isLocal(state)) {
    throw new CommandError(
      "forbidden",
      "Open Server settings on the host Mac.",
      403,
    );
  }
  return settings;
}
async function requireSettingsOwner(ctx: CommandContext) {
  hostSettings(ctx);
  // Keep ownership current until the check and atomic file replacement finish.
  const [owner] = await ctx.db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        eq(members.role, "owner"),
      ),
    )
    .for("share");
  if (!owner)
    throw new CommandError(
      "forbidden",
      "Only the workspace owner may change this address.",
      403,
    );
}
export function registerNetworkSettings(registry: Registry) {
  registry.register(
    accountCommands.getInfo,
    async ({ includeShareOrigin }, ctx) =>
      readServerInfo(ctx.db, includeShareOrigin, false),
  );
  registry.register(accountCommands.getNetworkSettings, async (_, ctx) =>
    hostSettings(ctx),
  );
  registry.onAgentAction(
    accountCommands.setPublicAddress.name,
    async (input, ctx) => {
      await requireSettingsOwner(ctx);
      return {
        requiresApproval: true,
        effect: { command: accountCommands.setPublicAddress.name, input },
      };
    },
  );
  registry.register(
    accountCommands.setPublicAddress,
    async ({ address, mode }, ctx) => {
      await requireSettingsOwner(ctx);
      return setIntegratedAddress(address, mode === "apply");
    },
  );
  registry.onAgentAction(
    accountCommands.setLanAccess.name,
    async (input, ctx) => {
      await requireSettingsOwner(ctx);
      return {
        requiresApproval: true,
        effect: { command: accountCommands.setLanAccess.name, input },
      };
    },
  );
  registry.register(accountCommands.setLanAccess, async ({ enabled }, ctx) => {
    await requireSettingsOwner(ctx);
    return setLanAccess(enabled);
  });
}
