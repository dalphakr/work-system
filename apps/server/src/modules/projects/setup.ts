import { randomBytes } from "node:crypto";
import {
  githubApps,
  githubRegistrations,
  githubReturns,
  githubSetups,
} from "@work-system/db/schema/projects";
import {
  appCreation as c,
  githubCommands,
} from "@work-system/protocol/projects";
import { and, eq, gt, lt } from "drizzle-orm";
import { z } from "zod";
import {
  callbackAddressKey,
  githubWebhookUrl,
} from "../../github-webhook-state.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "../../registry.ts";
import { encrypt } from "../../sealed-value.ts";
import { currentRequest } from "../account/request.ts";
import {
  appJwt,
  GithubError,
  githubSettingsRoot,
  installationAccount,
  installationDetails,
  request,
} from "./github.ts";
import { sealSecret } from "./github-secrets.ts";

function setupWhere(ctx: CommandContext, state: string) {
  requireRole(ctx.actor, "owner", "admin");
  return and(
    eq(githubSetups.state, state),
    eq(githubSetups.memberId, ctx.actor.memberId),
    eq(githubSetups.workspaceId, ctx.actor.workspaceId),
    gt(githubSetups.expiresAt, new Date()),
  );
}

import { integratedPublicAddress } from "../../integrated-network.ts";
import { checkedCallbackReceipt, githubCallbackURL } from "./callback.ts";

async function recoverInstallationId(
  registration: Pick<
    typeof githubRegistrations.$inferSelect,
    "appId" | "organization"
  >,
  jwt: string,
  owner: z.infer<typeof installationAccount> | undefined,
) {
  if (
    !owner ||
    owner.login.toLowerCase() !== registration.organization.toLowerCase()
  )
    throw new CommandError(
      "invalid_app",
      "The registered GitHub App owner changed.",
    );
  const collection = owner.type === "User" ? "users" : "orgs";
  try {
    const installation = installationDetails
      .extend({ id: z.int().positive() })
      .parse(
        await request(
          `/${collection}/${encodeURIComponent(owner.login)}/installation`,
          jwt,
        ),
      );
    if (
      String(installation.app_id) !== registration.appId ||
      installation.account.type !== owner.type ||
      installation.account.login.toLowerCase() !== owner.login.toLowerCase() ||
      installation.suspended_at
    )
      throw new CommandError(
        "invalid_installation",
        "Choose an active installation for this account.",
      );
    return String(installation.id);
  } catch (error) {
    if (!(error instanceof GithubError && error.upstreamStatus === 404))
      throw error;
    return undefined;
  }
}

export function registerSetup(registry: Registry) {
  registry.register(c.begin, async ({ organization, workspaceName }, ctx) => {
    const callback = githubCallbackURL();
    requireRole(ctx.actor, "owner", "admin");
    const [prior] = await ctx.db
      .select({ id: githubRegistrations.appId })
      .from(githubRegistrations)
      .where(eq(githubRegistrations.workspaceId, ctx.actor.workspaceId));
    const [installed] = await ctx.db
      .select({ id: githubApps.appId })
      .from(githubApps)
      .where(eq(githubApps.workspaceId, ctx.actor.workspaceId));
    if (prior || installed)
      throw new CommandError(
        "app_exists",
        "The workspace already has a GitHub App.",
        409,
      );
    const state = randomBytes(32).toString("base64url");
    await ctx.db
      .delete(githubSetups)
      .where(lt(githubSetups.expiresAt, new Date()));
    await ctx.db.insert(githubSetups).values({
      state,
      memberId: ctx.actor.memberId,
      workspaceId: ctx.actor.workspaceId,
      organization,
      callback,
      addressKey: callbackAddressKey(),
      expiresAt: new Date(Date.now() + 3600000),
    });
    const homepage = new URL(callback).origin;
    const hookUrl = githubWebhookUrl();
    const manifest = JSON.stringify({
      name: workspaceName.startsWith("Work System")
        ? workspaceName
        : `Work System ${workspaceName}`,
      url: homepage,
      redirect_url: callback,
      callback_urls: [callback],
      setup_url: callback,
      // 03 GH-04: other organizations and personal accounts can install it.
      public: true,
      hook_attributes: hookUrl ? { url: hookUrl, active: true } : undefined,
      // GitHub delivers installation events automatically.
      // issue_comment requires Issues permission. PR discussion polling also reads those comments.
      default_events: hookUrl
        ? [
            "pull_request",
            "pull_request_review",
            "pull_request_review_comment",
            "push",
            "check_suite",
            "status",
            "member",
            "repository",
          ]
        : undefined,
      default_permissions: {
        administration: "write",
        contents: "write",
        pull_requests: "write",
        checks: "read",
        statuses: "read",
        members: "read",
        metadata: "read",
      },
    });
    const root = githubSettingsRoot({
      type: organization ? "Organization" : "User",
      login: organization,
    });
    return {
      url: `${root}/apps/new?state=${state}`,
      manifest,
    };
  });
  registry.register(c.created, async ({ state, code }, ctx) => {
    const where = setupWhere(ctx, state);
    const [setup] = await ctx.db
      .select()
      .from(githubSetups)
      .where(where)
      .for("update");
    if (!setup)
      throw new CommandError("invalid_state", "Restart GitHub App setup.", 403);
    let slug = setup.slug;
    if (!slug) {
      const app = z
        .object({
          id: z.number(),
          slug: z.string(),
          name: z.string().optional(),
          pem: z.string(),
          client_id: z.string(),
          client_secret: z.string(),
          webhook_secret: z.string().nullish(),
          owner: installationAccount.partial({ type: true }),
        })
        .parse(
          await request(
            `/app-manifests/${encodeURIComponent(code)}/conversions`,
            null,
            "POST",
          ),
        );
      if (
        setup.organization
          ? app.owner.type === "User" ||
            app.owner.login.toLowerCase() !== setup.organization.toLowerCase()
          : app.owner.type !== "User"
      )
        throw new CommandError(
          "invalid_app",
          "Choose the configured GitHub account.",
        );
      const record = {
        workspaceId: ctx.actor.workspaceId,
        name: app.name ?? app.slug,
        slug: app.slug,
        organization: app.owner.login,
        appId: String(app.id),
        privateKey: await sealSecret(app.pem),
        clientId: app.client_id,
        clientSecret: await sealSecret(app.client_secret),
        callback: setup.callback,
        verifiedCallbackKey: await checkedCallbackReceipt(ctx, state, code),
        pendingWebhookKey: app.webhook_secret
          ? encrypt(
              app.webhook_secret,
              currentRequest().secret,
              "github-webhook-secret",
            )
          : null,
      };
      const [installed] = await ctx.db
        .select()
        .from(githubApps)
        .where(eq(githubApps.workspaceId, ctx.actor.workspaceId));
      if (installed && installed.appId !== record.appId)
        throw new CommandError(
          "installation_conflict",
          "This workspace already has a GitHub App.",
          409,
        );
      const [registered] = await ctx.db
        .insert(githubRegistrations)
        .values(record)
        .onConflictDoUpdate({
          target: githubRegistrations.workspaceId,
          set: record,
          setWhere: eq(githubRegistrations.appId, record.appId),
        })
        .returning({ id: githubRegistrations.appId });
      if (!registered)
        throw new CommandError(
          "app_exists",
          "The workspace already has a GitHub App.",
          409,
        );
      await ctx.db
        .update(githubSetups)
        .set({
          appId: String(app.id),
          slug: app.slug,
          organization: app.owner.login,
          privateKey: record.privateKey,
          clientId: app.client_id,
          clientSecret: record.clientSecret,
        })
        .where(where);
      slug = app.slug;
    }
    await ctx.db.delete(githubReturns).where(eq(githubReturns.state, state));
    await ctx.emit("projects.github.configured", {}, { type: "workspace" });
    return {
      url: `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${state}`,
      state,
    };
  });
  registry.register(c.install, async ({ recoverExisting }, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    const workspaceId = ctx.actor.workspaceId;
    const [created] = await ctx.db
      .select({
        workspaceId: githubRegistrations.workspaceId,
        organization: githubRegistrations.organization,
        name: githubRegistrations.name,
        slug: githubRegistrations.slug,
        appId: githubRegistrations.appId,
        privateKey: githubRegistrations.privateKey,
        clientId: githubRegistrations.clientId,
        clientSecret: githubRegistrations.clientSecret,
        callback: githubRegistrations.callback,
      })
      .from(githubRegistrations)
      .where(eq(githubRegistrations.workspaceId, workspaceId));
    const registration =
      created ??
      (
        await ctx.db
          .select()
          .from(githubApps)
          .where(eq(githubApps.workspaceId, workspaceId))
      )[0];
    if (!registration)
      throw new CommandError(
        "app_missing",
        "Create the GitHub App first.",
        409,
      );
    // GitHub changes the slug on rename, including before the first install.
    // Resolve it at click time and reuse the same authenticated lookup for recovery.
    const jwt = await appJwt(registration);
    const metadata = z
      .object({
        id: z.int().positive(),
        name: z.string().min(1),
        slug: z.string().min(1),
        owner: installationAccount.optional(),
      })
      .parse(await request("/app", jwt));
    if (String(metadata.id) !== registration.appId)
      throw new CommandError(
        "invalid_app",
        "The registered GitHub App changed.",
      );
    if (
      created &&
      (created.slug !== metadata.slug || created.name !== metadata.name)
    )
      await ctx.db
        .update(githubRegistrations)
        .set({ name: metadata.name, slug: metadata.slug })
        .where(
          and(
            eq(githubRegistrations.workspaceId, workspaceId),
            eq(githubRegistrations.appId, registration.appId),
          ),
        );
    let installationId: string | undefined;
    if (recoverExisting && created) {
      const [configured] = await ctx.db
        .select({ id: githubApps.installationId })
        .from(githubApps)
        .where(eq(githubApps.workspaceId, workspaceId));
      if (!configured) {
        installationId = await recoverInstallationId(
          created,
          jwt,
          metadata.owner,
        );
      }
    }
    const state = randomBytes(32).toString("base64url");
    await ctx.db.insert(githubSetups).values({
      ...registration,
      slug: metadata.slug,
      callback: integratedPublicAddress()
        ? githubCallbackURL()
        : registration.callback,
      addressKey: callbackAddressKey(),
      state,
      memberId: ctx.actor.memberId,
      expiresAt: new Date(Date.now() + 3600000),
    });
    return {
      state,
      ...(installationId ? { installationId } : {}),
      url: `https://github.com/apps/${encodeURIComponent(metadata.slug)}/installations/new?state=${state}`,
    };
  });
  registry.register(c.installed, async ({ state, installationId }, ctx) => {
    const [setup] = await ctx.db
      .delete(githubSetups)
      .where(setupWhere(ctx, state))
      .returning();
    if (
      !setup?.appId ||
      !setup.clientId ||
      !setup.clientSecret ||
      !setup.privateKey
    )
      throw new CommandError("invalid_state", "Restart GitHub App setup.", 403);
    const [returned] = await ctx.db
      .delete(githubReturns)
      .where(eq(githubReturns.state, state))
      .returning({ installationId: githubReturns.installationId });
    // 03 GH-04: a public App can be installed by any GitHub account. After the
    // first installation the workspace records only the installation GitHub
    // returned to this Owner or Admin's Install on GitHub.
    const [configured] = await ctx.db
      .select({ installationId: githubApps.installationId })
      .from(githubApps)
      .where(eq(githubApps.workspaceId, ctx.actor.workspaceId));
    if (
      (returned && !returned.installationId) ||
      (configured &&
        configured.installationId !== installationId &&
        returned?.installationId !== installationId)
    )
      throw new CommandError(
        "invalid_installation",
        "Install the App again from Work System.",
      );
    const handler = registry.commands.get(githubCommands.setup.name);
    if (!handler) throw new Error("GitHub configuration command is missing.");
    return c.installed.output.parse(
      await handler.run({ ...setup, installationId }, ctx),
    );
  });
}
