/// <reference types="node" />
import { createHash, createSign, randomBytes } from "node:crypto";
import type { Transaction } from "@work-system/db";
import {
  githubAccounts,
  githubApps,
  githubChallenges,
  githubInstallations,
  githubReturns,
  projectAccessJobs,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { githubCommands as c } from "@work-system/protocol/projects";
import { and, eq, gt, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { installManifestWebhookKey } from "../../github-webhook-secret.ts";
import { callbackAddressKey } from "../../github-webhook-state.ts";
import { integratedPublicAddress } from "../../integrated-network.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
  requireRole,
} from "../../registry.ts";
import {
  checkedCallbackReceipt,
  githubCallbackURL,
  registerGithubCallback,
} from "./callback.ts";
import {
  openSecret,
  sealOptionalSecret,
  sealSecret,
} from "./github-secrets.ts";
import { loadGithubStatus } from "./github-status.ts";
export const installationAccount = z.object({
  login: z.string().min(1),
  type: z.enum(["User", "Organization"]),
});
export const installationDetails = z.object({
  id: z.int().positive().optional(),
  account: installationAccount,
  app_id: z.int().positive(),
  suspended_at: z.string().nullish(),
});
export function githubSettingsRoot(
  account: z.infer<typeof installationAccount>,
) {
  return account.type === "User"
    ? "https://github.com/settings"
    : `https://github.com/organizations/${encodeURIComponent(account.login)}/settings`;
}

const githubValidationError = z.object({
  resource: z.string(),
  code: z.string(),
  message: z.string().optional(),
});
export class GithubError extends CommandError {
  readonly upstreamStatus: number;
  constructor(
    upstreamStatus: number,
    reason?: string,
    readonly validationErrors: z.output<typeof githubValidationError>[] = [],
  ) {
    super(
      "github_error",
      reason ?? `GitHub returned HTTP ${upstreamStatus}.`,
      upstreamStatus === 403 ? 403 : 502,
    );
    this.upstreamStatus = upstreamStatus;
  }
}

export type GitHubCredential = string | { memberToken: string };
export async function request(
  path: string,
  token: GitHubCredential | null,
  method = "GET",
  body?: unknown,
): Promise<unknown> {
  const base = path.startsWith("/login/oauth/")
    ? "https://github.com"
    : "https://api.github.com";
  const bearer = typeof token === "string" ? token : token?.memberToken;
  const response = await fetch(base + path, {
    method,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new CommandError("github_unreachable", "Couldn't reach GitHub", 502);
  });
  if ([502, 503, 504].includes(response.status))
    throw new CommandError("github_unreachable", "Couldn't reach GitHub", 502);
  // A revoked installation token must not be served from the cache again.
  if (response.status === 401 && typeof token === "string")
    for (const [key, cached] of installationTokens)
      if (cached.token === token) installationTokens.delete(key);
  if (response.status === 401 && token && typeof token !== "string")
    throw new CommandError(
      "github_account_expired",
      "Reconnect your GitHub account and try again.",
      403,
    );
  if (!response.ok) {
    const problem = z
      .object({
        message: z.string().max(600).optional(),
        errors: z.array(z.unknown()).optional(),
      })
      .safeParse(await response.json().catch(() => null));
    const errors =
      response.status === 422 && problem.success
        ? (problem.data.errors ?? []).flatMap((error) => {
            const parsed = githubValidationError.safeParse(error);
            return parsed.success ? [parsed.data] : [];
          })
        : [];
    throw new GithubError(
      response.status,
      problem.success ? problem.data.message : undefined,
      errors,
    );
  }
  if (response.status === 204) return null;
  return response.json();
}

const repository = z.object({
  id: z.number().int(),
  default_branch: z.string(),
});
export async function readLinkedRepository(
  project: Pick<typeof projects.$inferSelect, "repository" | "repositoryId">,
  token: string,
) {
  const remote = repository.parse(
    await request(`/repos/${project.repository}`, token),
  );
  if (String(remote.id) !== project.repositoryId)
    throw new CommandError(
      "repository_changed",
      "The linked repository has changed.",
      409,
    );
  return remote;
}

type App = typeof githubApps.$inferSelect;
const tokens = z.object({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  refresh_token_expires_in: z.number().optional(),
  expires_in: z.number().optional(),
});
function tokenFields(value: unknown) {
  const result = tokens.safeParse(value);
  if (!result.success)
    throw new CommandError(
      "github_authorization_failed",
      "Connect your GitHub account again.",
      403,
    );
  return {
    token: result.data.access_token,
    refreshToken: result.data.refresh_token ?? null,
    refreshExpiresAt: result.data.refresh_token_expires_in
      ? new Date(Date.now() + result.data.refresh_token_expires_in * 1000)
      : null,
    expiresAt: result.data.expires_in
      ? new Date(Date.now() + result.data.expires_in * 1000)
      : null,
  };
}
async function sealTokens(fields: ReturnType<typeof tokenFields>) {
  return {
    ...fields,
    token: await sealSecret(fields.token),
    refreshToken: await sealOptionalSecret(fields.refreshToken),
  };
}
/**
 * The workspace App. With a repository (`{owner}/{name}`) or an owner, the
 * result carries the installation on that owner (03 GH-04), so installationToken reads it with the
 * right installation. An owner without an installation keeps the first one and
 * GitHub refuses the repository as before (GH-09).
 */
export async function githubApp(ctx: CommandContext, repository?: string) {
  const [app] = await ctx.db
    .select()
    .from(githubApps)
    .where(eq(githubApps.workspaceId, ctx.actor.workspaceId));
  if (!app)
    throw new CommandError(
      "github_app_missing",
      "Configure the workspace GitHub App.",
      409,
    );
  const owner = repository?.split("/")[0];
  const [installation] = owner
    ? await ctx.db
        .select({
          installationId: githubInstallations.installationId,
          accountLogin: githubInstallations.accountLogin,
        })
        .from(githubInstallations)
        .where(
          and(
            eq(githubInstallations.workspaceId, ctx.actor.workspaceId),
            sql`lower(${githubInstallations.accountLogin}) = ${owner.toLowerCase()}`,
          ),
        )
    : [];
  return {
    ...app,
    ...(installation && {
      installationId: installation.installationId,
      organization: installation.accountLogin,
    }),
    clientSecret: await openSecret(app.clientSecret),
    privateKey: await openSecret(app.privateKey),
  };
}

/** An installation token that can read the repository (03 GH-04). */
export async function repositoryToken(ctx: CommandContext, repository: string) {
  return installationToken(await githubApp(ctx, repository));
}

type Installation = typeof githubInstallations.$inferSelect;
/**
 * Installations of the workspace App, the first one first (03 GH-04). The App's
 * first installation is included even before its own row is saved.
 */
export async function githubInstallationList(
  ctx: Pick<CommandContext, "db" | "actor">,
): Promise<Installation[]> {
  const workspaceId = ctx.actor.workspaceId;
  const [app] = await ctx.db
    .select({
      installationId: githubApps.installationId,
      organization: githubApps.organization,
    })
    .from(githubApps)
    .where(eq(githubApps.workspaceId, workspaceId));
  if (!app) return [];
  const rows = await ctx.db
    .select()
    .from(githubInstallations)
    .where(eq(githubInstallations.workspaceId, workspaceId))
    .orderBy(githubInstallations.installedAt, githubInstallations.accountLogin);
  const first = rows.find(
    (row) => row.installationId === app.installationId,
  ) ?? {
    workspaceId,
    installationId: app.installationId,
    accountLogin: app.organization,
    accountType: null,
    repositorySelection: null,
    suspended: false,
    installedAt: new Date(0),
  };
  return [first, ...rows.filter((row) => row !== first)];
}
export const installationState = z.object({
  account: installationAccount,
  repository_selection: z.enum(["all", "selected"]).optional(),
  suspended_at: z.string().nullish(),
});
export const installationDetail = installationState.extend({
  account: installationAccount.extend({ avatar_url: z.url().optional() }),
  repository_selection: z.enum(["all", "selected"]),
});

/** Records an installation of the workspace App (03 GH-04). */
export async function saveInstallation(
  ctx: CommandContext,
  installationId: string,
  installation: z.infer<typeof installationState>,
) {
  const workspaceId = ctx.actor.workspaceId;
  const values = {
    accountLogin: installation.account.login,
    accountType:
      installation.account.type === "User"
        ? ("user" as const)
        : ("organization" as const),
    repositorySelection: installation.repository_selection ?? null,
    suspended: !!installation.suspended_at,
  };
  // Installing again on an account replaces its deleted installation.
  const replaced = await ctx.db
    .delete(githubInstallations)
    .where(
      and(
        eq(githubInstallations.workspaceId, workspaceId),
        sql`lower(${githubInstallations.accountLogin}) = ${values.accountLogin.toLowerCase()}`,
        ne(githubInstallations.installationId, installationId),
      ),
    )
    .returning({ id: githubInstallations.installationId });
  for (const { id } of replaced)
    await ctx.db
      .update(githubApps)
      .set({ installationId, organization: values.accountLogin })
      .where(
        and(
          eq(githubApps.workspaceId, workspaceId),
          eq(githubApps.installationId, id),
        ),
      );
  await ctx.db
    .insert(githubInstallations)
    .values({ workspaceId, installationId, ...values })
    .onConflictDoUpdate({
      target: [
        githubInstallations.workspaceId,
        githubInstallations.installationId,
      ],
      set: values,
    });
  return values;
}

/** Reads an installation from GitHub and saves its account and scope. Null once it is gone. */
export async function refreshInstallation(
  ctx: CommandContext,
  app: Pick<App, "appId" | "privateKey">,
  row: Installation,
): Promise<Installation | null> {
  try {
    const installation = installationState.parse(
      await request(
        `/app/installations/${row.installationId}`,
        await appJwt(app),
      ),
    );
    return {
      ...row,
      ...(await saveInstallation(ctx, row.installationId, installation)),
    };
  } catch (error) {
    if (error instanceof GithubError && error.upstreamStatus === 404)
      return null;
    throw error;
  }
}
export async function appJwt(app: Pick<App, "appId" | "privateKey">) {
  const privateKey = await openSecret(app.privateKey);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const data =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 540, iss: app.appId });
  return (
    data +
    "." +
    createSign("RSA-SHA256").update(data).sign(privateKey, "base64url")
  );
}
// Installation tokens last an hour, so one is reused until shortly before it expires.
const installationTokens = new Map<
  string,
  { token: string; expiresAt: number }
>();
export async function installationToken(app: App) {
  const key = `${app.appId}:${app.installationId}`;
  const cached = installationTokens.get(key);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached.token;
  const issued = z
    .object({ token: z.string(), expires_at: z.string().optional() })
    .parse(
      await request(
        `/app/installations/${app.installationId}/access_tokens`,
        await appJwt(app),
        "POST",
      ),
    );
  const expiresAt = issued.expires_at ? Date.parse(issued.expires_at) : NaN;
  if (Number.isFinite(expiresAt))
    installationTokens.set(key, { token: issued.token, expiresAt });
  return issued.token;
}
export function accountWhere(
  ctx: CommandContext,
  memberId = ctx.actor.memberId,
) {
  return and(
    eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
    eq(githubAccounts.memberId, memberId),
  );
}
export async function memberToken(ctx: CommandContext) {
  const { memberToken } = await currentGitHubCredential(ctx);
  return { memberToken };
}
export async function memberGitToken(ctx: CommandContext) {
  const { memberToken, expiresAt } = await currentGitHubCredential(ctx);
  if (!expiresAt || !(expiresAt.getTime() > Date.now()))
    throw new CommandError(
      "github_git_token_expiry_required",
      "Ask the GitHub App owner to enable expiring user access tokens, then reconnect your GitHub account in Account settings.",
      403,
    );
  return { memberToken };
}
// For a collaborator invitation only, resolve the intended recipient's linked account.
export async function acceptRepositoryInvitation(
  ctx: CommandContext,
  account: { memberId: string; githubId: string },
  invitation: number,
) {
  const { memberToken } = await currentGitHubCredential(ctx, account);
  await request(
    `/user/repository_invitations/${invitation}`,
    { memberToken },
    "PATCH",
  );
}

async function currentGitHubCredential(
  ctx: CommandContext,
  recipient?: { memberId: string; githubId: string },
) {
  const where = and(
    accountWhere(ctx, recipient?.memberId),
    recipient && eq(githubAccounts.githubId, recipient.githubId),
  );
  const [account] = await ctx.db.select().from(githubAccounts).where(where);
  if (account && usable(account))
    return {
      memberToken: await openSecret(account.token),
      expiresAt: account.expiresAt,
    };
  // GitHub retires the old refresh token as soon as it's used, so the new pair
  // is committed on its own and survives a later failure of this command.
  return ctx.commitNow
    ? ctx.commitNow((db) => currentMemberToken(ctx, db, where, !!recipient))
    : currentMemberToken(ctx, ctx.db, where, !!recipient);
}
function usable(account: { expiresAt: Date | null }) {
  return !account.expiresAt || account.expiresAt.getTime() > Date.now() + 60000;
}
async function currentMemberToken(
  ctx: CommandContext,
  db: Transaction,
  where: ReturnType<typeof and>,
  skipLocked: boolean,
) {
  const [account] = await db
    .select()
    .from(githubAccounts)
    .where(where)
    .for("update", skipLocked ? { skipLocked: true } : {});
  if (!account)
    throw new CommandError(
      "github_account_missing",
      "Connect your GitHub account.",
      409,
    );
  // Another request may have refreshed it while this one waited for the lock.
  if (usable(account))
    return {
      memberToken: await openSecret(account.token),
      expiresAt: account.expiresAt,
    };
  if (!account.refreshToken)
    throw new CommandError(
      "github_account_expired",
      "Reconnect your GitHub account.",
      403,
    );
  const app = await githubApp(ctx);
  const next = tokenFields(
    await request("/login/oauth/access_token", null, "POST", {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: "refresh_token",
      refresh_token: await openSecret(account.refreshToken),
    }),
  );
  await db
    .update(githubAccounts)
    .set(await sealTokens(next))
    .where(where);
  return { memberToken: next.token, expiresAt: next.expiresAt };
}
export function registerGithub(registry: Registry) {
  registerGithubCallback(registry);
  registry.register(c.setup, async (input, ctx) => {
    requireRole(ctx.actor, "owner", "admin");
    const callback = githubCallbackURL();
    if (input.callback !== callback)
      throw new CommandError(
        "github_callback_mismatch",
        `Register ${callback} as the GitHub App callback and use the same URL here.`,
        409,
      );
    const installation = installationDetails
      .extend(installationState.shape)
      .parse(
        await request(
          `/app/installations/${input.installationId}`,
          await appJwt(input),
        ),
      );
    const workspaceId = ctx.actor.workspaceId;
    const [current] = await ctx.db
      .select({
        appId: githubApps.appId,
        installationId: githubApps.installationId,
      })
      .from(githubApps)
      .where(eq(githubApps.workspaceId, workspaceId))
      .for("update");
    // 03 GH-04: the first installation is on the App's account, and the App
    // can then be installed on more accounts.
    const another =
      current?.appId === input.appId &&
      current.installationId !== input.installationId;
    if (
      (!another &&
        installation.account.login.toLowerCase() !==
          input.organization.toLowerCase()) ||
      String(installation.app_id) !== input.appId ||
      (installation.id !== undefined &&
        String(installation.id) !== input.installationId) ||
      installation.suspended_at
    )
      throw new CommandError(
        "invalid_installation",
        "Choose an active installation for this account.",
      );
    if (!another) {
      const secrets = {
        clientSecret: await sealSecret(input.clientSecret),
        privateKey: await sealSecret(input.privateKey),
      };
      const values = {
        ...input,
        ...secrets,
        callback,
      };
      const [configured] = await ctx.db
        .insert(githubApps)
        .values({ ...values, workspaceId })
        .onConflictDoUpdate({
          target: githubApps.workspaceId,
          set: values,
          setWhere: and(
            eq(githubApps.appId, input.appId),
            eq(githubApps.installationId, input.installationId),
          ),
        })
        .returning({ id: githubApps.appId });
      if (!configured)
        throw new CommandError(
          "installation_conflict",
          "The workspace is already connected to another GitHub App.",
          409,
        );
    }
    await saveInstallation(ctx, input.installationId, installation);
    await installManifestWebhookKey(ctx, input.appId);
    await ctx.emit("projects.github.configured", {}, { type: "workspace" });
    return c.setup.output.parse({ ok: true });
  });
  registry.register(c.status, ({ includeAddressStatus }, ctx) =>
    loadGithubStatus(ctx, includeAddressStatus),
  );
  registry.register(c.owner, async (_, ctx) => {
    await memberToken(ctx);
    const app = await githubApp(ctx);
    const [account] = await ctx.db
      .select({ login: githubAccounts.login })
      .from(githubAccounts)
      .where(accountWhere(ctx));
    const login = account?.login ?? "";
    // 03 github.listOwners: accounts with the App. A personal account only
    // takes new repositories from its own member (PJ-03).
    const owners = [];
    for (const row of await githubInstallationList(ctx)) {
      const current = row.accountType
        ? row
        : // An unreachable GitHub keeps the saved account in the list.
          await refreshInstallation(ctx, app, row).catch(() => row);
      if (!current || current.suspended) continue;
      if (
        current.accountType === "user" &&
        current.accountLogin.toLowerCase() !== login.toLowerCase()
      )
        continue;
      owners.push({ login: current.accountLogin });
    }
    return { owner: owners[0]?.login ?? app.organization, owners };
  });
  registry.register(c.authorize, async (_, ctx) => {
    const callback = githubCallbackURL();
    const app = await githubApp(ctx),
      state = randomBytes(32).toString("base64url"),
      verifier = randomBytes(32).toString("base64url");
    if (app.callback !== callback && !integratedPublicAddress())
      throw new CommandError(
        "github_callback_mismatch",
        `The stored GitHub App callback does not match ${callback}. Ask a workspace administrator to update the registered URL.`,
        409,
      );
    await ctx.db
      .delete(githubChallenges)
      .where(sql`${githubChallenges.expiresAt} < now()`);
    await ctx.db.insert(githubChallenges).values({
      state,
      callback,
      addressKey: callbackAddressKey(),
      verifier,
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
      expiresAt: new Date(Date.now() + 600000),
    });
    const query = new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: callback,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    return { url: `https://github.com/login/oauth/authorize?${query}` };
  });
  registry.register(c.connect, async ({ state, code }, ctx) => {
    const [challenge] = await ctx.db
      .delete(githubChallenges)
      .where(
        and(
          eq(githubChallenges.state, state),
          eq(githubChallenges.workspaceId, ctx.actor.workspaceId),
          eq(githubChallenges.memberId, ctx.actor.memberId),
          gt(githubChallenges.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!challenge)
      throw new CommandError(
        "invalid_state",
        "Restart the GitHub account connection.",
        403,
      );
    const app = await githubApp(ctx);
    const fields = tokenFields(
      await request("/login/oauth/access_token", null, "POST", {
        client_id: app.clientId,
        client_secret: app.clientSecret,
        code,
        redirect_uri: challenge.callback ?? githubCallbackURL(),
        code_verifier: challenge.verifier,
      }),
    );
    const { id, login, avatar_url } = z
      .object({
        id: z.number(),
        login: z.string(),
        avatar_url: z.url().optional(),
      })
      .parse(await request("/user", fields.token));
    const [other] = await ctx.db
      .select({ id: githubAccounts.memberId })
      .from(githubAccounts)
      .where(
        and(
          eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
          eq(githubAccounts.githubId, String(id)),
        ),
      );
    if (other && other.id !== ctx.actor.memberId)
      throw new CommandError(
        "account_conflict",
        "This GitHub account is connected to another member",
        409,
      );
    const [existing] = await ctx.db
      .select()
      .from(githubAccounts)
      .where(accountWhere(ctx));
    if (existing && existing.githubId !== String(id))
      throw new CommandError(
        "account_conflict",
        "Reconnect the same GitHub account.",
        409,
      );
    const stored = await sealTokens(fields);
    const values = {
      ...stored,
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
      githubId: String(id),
      login,
      avatarSrc: avatar_url,
    };
    await ctx.db
      .insert(githubAccounts)
      .values(values)
      .onConflictDoUpdate({
        target: [githubAccounts.workspaceId, githubAccounts.memberId],
        set: { ...stored, login, avatarSrc: avatar_url },
      });
    const key = await checkedCallbackReceipt(ctx, state, code);
    if (key && key === challenge.addressKey) {
      await ctx.db
        .update(githubApps)
        .set({ verifiedCallbackKey: key })
        .where(
          and(
            eq(githubApps.workspaceId, ctx.actor.workspaceId),
            eq(githubApps.appId, app.appId),
            eq(githubApps.clientId, app.clientId),
            eq(githubApps.installationId, app.installationId),
          ),
        );
    }
    await ctx.db.delete(githubReturns).where(eq(githubReturns.state, state));
    // 03 PJ-10.3: lock every affected active project before the first event,
    // then reconcile repository access for the newly linked GitHub account.
    const affected = await ctx.db
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.workspaceId, ctx.actor.workspaceId),
          eq(projects.archived, false),
          sql`(
            (${projects.visibility} = 'public' and ${ctx.actor.role} <> 'owner')
            or exists(select 1 from ${projectMembers} m where m.project_id = ${projects.id} and m.user_id = ${ctx.actor.memberId})
          )`,
        ),
      )
      .orderBy(projects.id)
      .for("no key update");
    if (affected.length) {
      const { syncAccess } = await import("./membership.ts");
      for (const project of affected) {
        let token: string | undefined;
        try {
          token = await installationToken(
            await githubApp(ctx, project.repository),
          );
        } catch {
          token = undefined;
        }
        if (token) {
          try {
            await syncAccess(ctx, project, token, false, ctx.actor.memberId);
            continue;
          } catch {
            // Fall through to queue retry without failing account connection.
          }
        }
        await ctx.db
          .insert(projectAccessJobs)
          .values({ projectId: project.id, memberId: ctx.actor.memberId })
          .onConflictDoUpdate({
            target: [projectAccessJobs.projectId, projectAccessJobs.memberId],
            set: { nextAttempt: new Date() },
          });
      }
    }
    await ctx.emit(
      "projects.github.connected",
      {},
      { type: "member", id: ctx.actor.memberId },
    );
    await ctx.emit(
      "member.updated",
      { memberId: ctx.actor.memberId },
      { type: "workspace" },
    );
    return { login };
  });
  registry.register(c.repositories, async ({ page }, ctx) => {
    await githubApp(ctx);
    const token = await memberToken(ctx);
    const listed = z.object({
      repositories: z.array(
        z.object({
          id: z.number().int().positive().optional(),
          full_name: z.string(),
          permissions: z.object({ admin: z.boolean() }),
        }),
      ),
      total_count: z.number(),
    });
    // 03 GH-04: every installation's repositories that this member can see.
    const adminRepos: z.infer<typeof listed>["repositories"] = [];
    let hasMore = false;
    for (const installation of await githubInstallationList(ctx)) {
      if (installation.suspended) continue;
      let result: z.infer<typeof listed>;
      try {
        result = listed.parse(
          await request(
            `/user/installations/${installation.installationId}/repositories?per_page=100&page=${page}`,
            token,
          ),
        );
      } catch (error) {
        // The member's account has no access to this installation.
        if (error instanceof GithubError && error.upstreamStatus === 404)
          continue;
        throw error;
      }
      adminRepos.push(
        ...result.repositories.filter((r) => r.permissions.admin),
      );
      hasMore ||= page * 100 < result.total_count;
    }
    const repoIds = adminRepos
      .map((r) => (r.id !== undefined ? String(r.id) : null))
      .filter((v): v is string => v !== null);
    const names = adminRepos.map((r) => r.full_name);
    const matchCondition =
      repoIds.length && names.length
        ? or(
            inArray(projects.repositoryId, repoIds),
            sql`lower(${projects.repository}) in (${sql.join(
              names.map((name) => sql`${name.toLowerCase()}`),
              sql`, `,
            )})`,
          )
        : names.length
          ? sql`lower(${projects.repository}) in (${sql.join(
              names.map((name) => sql`${name.toLowerCase()}`),
              sql`, `,
            )})`
          : undefined;
    const connectedRows = matchCondition
      ? await ctx.db
          .select({
            repository: projects.repository,
            repositoryId: projects.repositoryId,
          })
          .from(projects)
          .where(
            and(
              eq(projects.workspaceId, ctx.actor.workspaceId),
              matchCondition,
            ),
          )
      : [];
    const connectedIds = new Set(connectedRows.map((r) => r.repositoryId));
    const connectedNames = new Set(
      connectedRows.map((r) => r.repository.toLowerCase()),
    );
    const matched = adminRepos.filter(
      (r) =>
        (r.id !== undefined && connectedIds.has(String(r.id))) ||
        connectedNames.has(r.full_name.toLowerCase()),
    );
    return {
      connections: matched.map((r) => ({
        repository: r.full_name,
        projectName: null,
      })),
      repositories: names,
      hasMore,
    };
  });
}
