import {
  githubWebhookKeys,
  githubWebhookState,
} from "@work-system/db/schema/github-webhooks";
import {
  githubApps,
  githubRegistrations,
} from "@work-system/db/schema/projects";
import {
  disableWebhook,
  setWebhookSecret,
} from "@work-system/protocol/github-webhooks";
import { and, eq, isNotNull } from "drizzle-orm";
import { currentRequest } from "./modules/account/request.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "./registry.ts";
import { encrypt } from "./sealed-value.ts";

export function registerWebhookSecret(registry: Registry) {
  registry.register(setWebhookSecret, async ({ secret }, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    const workspaceId = ctx.actor.workspaceId;
    const [app] = await ctx.db
      .select({ appId: githubApps.appId })
      .from(githubApps)
      .where(eq(githubApps.workspaceId, workspaceId))
      .for("share");
    if (!app)
      throw new CommandError(
        "app_missing",
        "Install the GitHub App first.",
        409,
      );
    const key = {
      appId: app.appId,
      ciphertext: encrypt(
        secret,
        currentRequest().secret,
        "github-webhook-secret",
      ),
    };
    await ctx.db
      .insert(githubWebhookKeys)
      .values({ workspaceId, ...key })
      .onConflictDoUpdate({ target: githubWebhookKeys.workspaceId, set: key });
    await ctx.db
      .delete(githubWebhookState)
      .where(eq(githubWebhookState.workspaceId, workspaceId));
    return setWebhookSecret.output.parse({ configured: true });
  });
  registry.register(disableWebhook, async (_, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    await ctx.db
      .delete(githubWebhookKeys)
      .where(eq(githubWebhookKeys.workspaceId, ctx.actor.workspaceId));
    return disableWebhook.output.parse({ configured: false });
  });
}

// Conversion precedes installation. Promote the matching App's encrypted key
// only after GitHub has confirmed the installation, without undoing a rotation.
export async function installManifestWebhookKey(
  ctx: CommandContext,
  appId: string,
) {
  const workspaceId = ctx.actor.workspaceId;
  const matching = and(
    eq(githubRegistrations.workspaceId, workspaceId),
    eq(githubRegistrations.appId, appId),
    isNotNull(githubRegistrations.pendingWebhookKey),
  );
  const [registration] = await ctx.db
    .select({ ciphertext: githubRegistrations.pendingWebhookKey })
    .from(githubRegistrations)
    .where(matching)
    .for("update");
  if (!registration?.ciphertext) return;
  await ctx.db
    .insert(githubWebhookKeys)
    .values({ workspaceId, appId, ciphertext: registration.ciphertext })
    .onConflictDoNothing();
  await ctx.db
    .update(githubRegistrations)
    .set({ pendingWebhookKey: null })
    .where(matching);
}
