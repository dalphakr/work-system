import { members, user } from "@work-system/db/schema/account";
import { githubWebhookKeys } from "@work-system/db/schema/github-webhooks";
import {
  githubAccounts,
  githubApps,
  githubRegistrations,
} from "@work-system/db/schema/projects";
import type { githubStatus } from "@work-system/protocol/projects";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  githubAddressSnapshot,
  listVerifiedWebhookWorkspaces,
} from "../../github-webhook-state.ts";

import type { CommandContext } from "../../registry.ts";
import {
  accountWhere,
  appJwt,
  GithubError,
  githubInstallationList,
  githubSettingsRoot,
  installationAccount,
  installationDetail,
  installationToken,
  memberToken,
  request,
  saveInstallation,
} from "./github.ts";

type Status = z.output<typeof githubStatus>;

// GitHub's setup_action=request callback does not identify the organization.
// Only ask for the App's outstanding requests in its management screen. Never
// infer an installation, grant access, or return requester details from them.
async function installationRequests(jwt: string) {
  const pageSchema = z.array(z.object({ account: installationAccount }));
  const pending = new Set<string>();
  for (let page = 1; page <= 10; page++) {
    const rows = pageSchema.parse(
      await request(
        `/app/installation-requests?per_page=100&page=${page}`,
        jwt,
      ),
    );
    for (const { account } of rows) {
      if (account.type === "Organization") pending.add(account.login);
    }
    if (rows.length < 100) break;
  }
  return Array.from(pending, (login) => ({ login }));
}
export async function loadGithubStatus(
  ctx: CommandContext,
  includeAddressStatus = false,
): Promise<Status> {
  const address = githubAddressSnapshot();
  const workspaceId = ctx.actor.workspaceId;
  const [app] = await ctx.db
    .select()
    .from(githubApps)
    .where(eq(githubApps.workspaceId, workspaceId));
  const [account] = await ctx.db
    .select()
    .from(githubAccounts)
    .where(accountWhere(ctx));
  const result: Status = {
    configured: !!app,
    organization: null,
    login: account?.login ?? null,
    account: account
      ? { login: account.login, avatarSrc: account.avatarSrc ?? undefined }
      : null,
    needsReconnect: false,
    management: null,
  };
  if (account) {
    result.needsReconnect =
      !!account.expiresAt &&
      account.expiresAt.getTime() <= Date.now() &&
      (!account.refreshToken ||
        (!!account.refreshExpiresAt &&
          account.refreshExpiresAt.getTime() <= Date.now()));
    if (!result.needsReconnect)
      try {
        const profile = z
          .object({
            id: z.number(),
            login: z.string(),
            avatar_url: z.url().optional(),
          })
          .parse(await request("/user", await memberToken(ctx)));
        if (String(profile.id) !== account.githubId)
          result.needsReconnect = true;
        else {
          result.login = profile.login;
          result.account = {
            login: profile.login,
            avatarSrc: profile.avatar_url ?? account.avatarSrc ?? undefined,
          };
        }
      } catch (error) {
        if (
          (error instanceof GithubError && error.upstreamStatus === 401) ||
          (error instanceof Error &&
            "code" in error &&
            ["github_account_expired", "github_authorization_failed"].includes(
              String(error.code),
            ))
        )
          result.needsReconnect = true;
      }
  }
  // Every member sees the status (03 github.getStatus). Links and controls
  // that change the App, the installation or webhooks stay with Owner and
  // Admin (03 Workspace settings의 GitHub, 권한 없음).
  const canManage = ctx.actor.role !== "member";
  const [registration] = await ctx.db
    .select()
    .from(githubRegistrations)
    .where(eq(githubRegistrations.workspaceId, workspaceId));
  const roster = await ctx.db
    .select({
      id: members.id,
      name: user.name,
      avatar: user.image,
      login: githubAccounts.login,
    })
    .from(members)
    .innerJoin(user, eq(members.id, user.id))
    .leftJoin(
      githubAccounts,
      and(
        eq(githubAccounts.memberId, members.id),
        eq(githubAccounts.workspaceId, workspaceId),
      ),
    )
    .where(and(eq(members.workspaceId, workspaceId), eq(members.active, true)))
    .orderBy(user.name, members.id);
  const missing = roster.filter((m) => m.login === null);
  const [key] = app
    ? await ctx.db
        .select({ id: githubWebhookKeys.workspaceId })
        .from(githubWebhookKeys)
        .where(
          and(
            eq(githubWebhookKeys.workspaceId, workspaceId),
            eq(githubWebhookKeys.appId, app.appId),
          ),
        )
    : [];
  const verified =
    !!key &&
    (await listVerifiedWebhookWorkspaces(ctx.db, address)).has(workspaceId);
  if (includeAddressStatus && canManage) {
    const key = address.callbackKey;
    const callbackVerified =
      !!key &&
      (app?.verifiedCallbackKey === key ||
        (registration?.verifiedCallbackKey === key &&
          (!app || registration.appId === app.appId)));
    result.addressStatus = {
      callback: {
        url: address.callbackUrl,
        verified: callbackVerified,
      },
      webhook: { url: address.webhookUrl, verified },
    };
  }
  const management: NonNullable<Status["management"]> = {
    app: null,
    installations: [],
    delivery: verified ? "webhooks" : "polling",
    webhook: canManage
      ? { url: address.webhookUrl, secretConfigured: !!key, verified }
      : undefined,
    members: {
      total: roster.length,
      connected: roster.length - missing.length,
      notConnected: missing.map((m) => ({
        id: m.id,
        name: m.name,
        avatarSrc: m.avatar ?? undefined,
      })),
    },
    error: null,
  };
  result.management = management;
  result.organization = app?.organization ?? null;
  if (registration) management.app = { name: registration.name };
  const credentials = app ?? registration;
  if (!credentials || (!app && !canManage)) return result;
  try {
    const jwt = await appJwt(credentials);
    const metadata = z
      .object({
        name: z.string(),
        slug: z.string(),
        owner: installationAccount.optional(),
      })
      .parse(await request("/app", jwt));
    const editUrl = (owner: z.infer<typeof installationAccount> | undefined) =>
      canManage && owner
        ? `${githubSettingsRoot(owner)}/apps/${encodeURIComponent(metadata.slug)}`
        : undefined;
    management.app = { name: metadata.name, editUrl: editUrl(metadata.owner) };
    if (canManage && includeAddressStatus) {
      // A failed request lookup must not invalidate a working installation.
      management.installationRequests = await installationRequests(jwt).catch(
        () => undefined,
      );
    }
    if (!app) return result;
    // 03 GH-04: every account the App is installed on, first installation first.
    for (const row of await githubInstallationList(ctx)) {
      let installation: z.infer<typeof installationDetail>;
      try {
        installation = installationDetail.parse(
          await request(`/app/installations/${row.installationId}`, jwt),
        );
      } catch (error) {
        // An installation removed on GitHub leaves the list (GH-09 covers its projects).
        if (error instanceof GithubError && error.upstreamStatus === 404)
          continue;
        throw error;
      }
      await saveInstallation(ctx, row.installationId, installation);
      if (row.installationId === app.installationId)
        management.app.editUrl = editUrl(
          metadata.owner ?? installation.account,
        );
      const repositories =
        installation.repository_selection === "all"
          ? "all"
          : z.object({ total_count: z.number().int().nonnegative() }).parse(
              await request(
                "/installation/repositories?per_page=1",
                await installationToken({
                  ...app,
                  installationId: row.installationId,
                }),
              ),
            ).total_count;
      management.installations.push({
        id: row.installationId,
        account: {
          login: installation.account.login,
          avatarSrc: installation.account.avatar_url,
        },
        repositories,
        configureUrl: canManage
          ? `${githubSettingsRoot(installation.account)}/installations/${row.installationId}`
          : undefined,
      });
    }
  } catch {
    management.error =
      "Couldn't load the GitHub installation. Check the installation and try again.";
  }
  return result;
}
