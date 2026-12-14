import { threadTeamMentions } from "@work-system/db/schema/conversations";
import { githubAccounts } from "@work-system/db/schema/projects";
import type { TeamMention } from "@work-system/protocol/conversations";
import { githubCommands as c } from "@work-system/protocol/projects";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext, Registry } from "../../registry.ts";
import {
  GithubError,
  githubApp,
  githubInstallationList,
  installationToken,
  request,
} from "./github.ts";

// GitHub returns at most 100 items per page. Ten pages bound one read.
const pageSize = 100;
const maxPages = 10;
// Each new team in a saved post costs one GitHub request inside the command.
const maxLookupsPerSave = 20;
const githubTeam = z.object({ slug: z.string(), name: z.string() });

/** Organizations where the workspace App is installed (03 GH-04). */
async function installedOrganizations(ctx: CommandContext) {
  // The App's first installation counts even before its own row is saved.
  return (await githubInstallationList(ctx))
    .filter(
      (installation) =>
        !installation.suspended &&
        (installation.accountType === null ||
          installation.accountType === "organization"),
    )
    .map((installation) => installation.accountLogin);
}

async function readPages<T>(path: string, token: string, item: z.ZodType<T>) {
  const items: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = z
      .array(item)
      .parse(await request(`${path}?per_page=${pageSize}&page=${page}`, token));
    items.push(...batch);
    if (batch.length < pageSize) break;
  }
  return items;
}

/**
 * 403 means the App lacks the approved Members (read) permission (03 GH-03).
 * 404 means the account has no teams, such as a personal account install.
 */
function teamAccess(error: unknown) {
  if (error instanceof GithubError && error.upstreamStatus === 403)
    return "unavailable";
  if (error instanceof GithubError && error.upstreamStatus === 404)
    return "none";
  throw error;
}

function teamPath(organization: string, slug?: string) {
  const base = `/orgs/${encodeURIComponent(organization)}/teams`;
  return slug === undefined ? base : `${base}/${encodeURIComponent(slug)}`;
}

export function teamKey(team: TeamMention) {
  return `${team.organization}/${team.slug}`.toLowerCase();
}

/**
 * Records the team mentions of a post (01 M-06). A mention counts only when
 * its organization has the App installed and GitHub confirms the team exists.
 * Mentions already recorded for the post are kept without asking GitHub again.
 * Returns the current mentions and the ones this save added.
 */
export async function saveTeamMentions(
  ctx: CommandContext,
  threadId: string,
  candidates: TeamMention[],
) {
  const previous = await ctx.db
    .select({
      organization: threadTeamMentions.organization,
      slug: threadTeamMentions.slug,
    })
    .from(threadTeamMentions)
    .where(eq(threadTeamMentions.threadId, threadId));
  if (!candidates.length && !previous.length) return { current: [], added: [] };
  const organizations = candidates.length
    ? await installedOrganizations(ctx)
    : [];
  const recorded = new Map(previous.map((team) => [teamKey(team), team]));
  const current: TeamMention[] = [];
  let lookups = 0;
  for (const candidate of candidates) {
    const organization = organizations.find(
      (login) => login.toLowerCase() === candidate.organization.toLowerCase(),
    );
    if (!organization) continue;
    const kept = recorded.get(teamKey(candidate));
    if (kept) {
      current.push(kept);
      continue;
    }
    lookups++;
    if (lookups > maxLookupsPerSave) continue;
    try {
      const token = await installationToken(await githubApp(ctx, organization));
      const team = githubTeam.parse(
        await request(teamPath(organization, candidate.slug), token),
      );
      current.push({ organization, slug: team.slug });
    } catch (error) {
      // GitHub can't confirm the team, so the text stays literal (01 M-06).
      if (!(error instanceof Error)) throw error;
    }
  }
  await ctx.db
    .delete(threadTeamMentions)
    .where(eq(threadTeamMentions.threadId, threadId));
  if (current.length)
    await ctx.db
      .insert(threadTeamMentions)
      .values(current.map((team) => ({ threadId, ...team })))
      .onConflictDoNothing();
  return {
    current,
    added: current.filter((team) => !recorded.has(teamKey(team))),
  };
}

/**
 * Members of the workspace whose connected GitHub account belongs to the team
 * now. Returns an empty list when GitHub can't list the members (01 I-09).
 */
export async function teamMemberIds(ctx: CommandContext, team: TeamMention) {
  let githubIds: string[];
  try {
    const token = await installationToken(
      await githubApp(ctx, team.organization),
    );
    githubIds = (
      await readPages(
        `${teamPath(team.organization, team.slug)}/members`,
        token,
        z.object({ id: z.number().int() }),
      )
    ).map((user) => String(user.id));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return [];
  }
  if (!githubIds.length) return [];
  const rows = await ctx.db
    .select({ memberId: githubAccounts.memberId })
    .from(githubAccounts)
    .where(
      and(
        eq(githubAccounts.workspaceId, ctx.actor.workspaceId),
        inArray(githubAccounts.githubId, githubIds),
      ),
    );
  return rows.map((row) => row.memberId);
}

export function registerGithubTeams(registry: Registry) {
  registry.register(c.teams, async ({ query }, ctx) => {
    const needle = query.toLowerCase();
    const result = {
      teams: [] as { organization: string; slug: string; name: string }[],
      unavailable: [] as string[],
    };
    // 03 github.listTeams: teams of every organization with the App.
    for (const organization of await installedOrganizations(ctx)) {
      let teams: z.infer<typeof githubTeam>[];
      try {
        teams = await readPages(
          teamPath(organization),
          await installationToken(await githubApp(ctx, organization)),
          githubTeam,
        );
      } catch (error) {
        if (teamAccess(error) === "unavailable")
          result.unavailable.push(organization);
        continue;
      }
      result.teams.push(
        ...teams
          .filter((team) =>
            [`${organization}/${team.slug}`, team.name].some((value) =>
              value.toLowerCase().includes(needle),
            ),
          )
          .map((team) => ({ organization, slug: team.slug, name: team.name })),
      );
    }
    return result;
  });
}
