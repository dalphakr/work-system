import { repositoryName } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { GithubError, request } from "./github.ts";

const githubUser = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
});

export function unverifiedGithubAccount() {
  return new CommandError(
    "github_identity_unverified",
    "Couldn't verify the current GitHub account.",
    502,
  );
}

export async function currentGithubLogin(githubId: string, token: string) {
  const profile = githubUser.safeParse(
    await request(`/user/${encodeURIComponent(githubId)}`, token).catch(
      () => null,
    ),
  );
  if (!profile.success || String(profile.data.id) !== githubId)
    throw unverifiedGithubAccount();
  return profile.data.login;
}

// Use the member's credential for both reads. An installation token describes
// the app's access, and a previous grant may already have been revoked.
export async function verifyRepositoryWrite(
  project: { repository: string; repositoryId: string },
  token: { memberToken: string },
) {
  const user = githubUser.safeParse(await request("/user", token));
  if (!user.success) throw unverifiedGithubAccount();
  const denied = () =>
    new CommandError(
      "repository_write_required",
      "You need write access to this repository on GitHub to join.",
      403,
    );
  const repo = z
    .object({
      id: z.int().positive(),
      full_name: repositoryName,
      permissions: z.object({ push: z.boolean().optional() }).optional(),
    })
    .safeParse(
      await request(`/repos/${project.repository}`, token).catch((error) => {
        if (error instanceof GithubError && error.upstreamStatus === 404)
          throw denied();
        throw error;
      }),
    );
  if (
    !repo.success ||
    String(repo.data.id) !== project.repositoryId ||
    repo.data.full_name.toLowerCase() !== project.repository.toLowerCase()
  )
    throw new CommandError(
      "invalid_repository",
      "Couldn't verify the linked GitHub repository.",
      409,
    );
  if (!repo.data.permissions?.push) throw denied();
  return user.data;
}

const installationPage = z.object({
  repositories: z.array(z.object({ id: z.number(), full_name: z.string() })),
  total_count: z.number().int().nonnegative(),
});

export async function installedRepositoryName(
  repositoryId: string,
  token: string,
) {
  const seen = new Set<number>();
  let expectedCount: number | undefined;
  for (let page = 1; ; page++) {
    const { repositories, total_count } = installationPage.parse(
      await request(
        `/installation/repositories?per_page=100&page=${page}`,
        token,
      ),
    );
    const match = repositories.find((repo) => String(repo.id) === repositoryId);
    if (match) return repositoryName.parse(match.full_name);
    const previousSize = seen.size;
    for (const repo of repositories) seen.add(repo.id);
    // An incomplete or overlapping page is not evidence that the repository was removed.
    if (
      (expectedCount !== undefined && total_count !== expectedCount) ||
      seen.size !== previousSize + repositories.length ||
      seen.size > total_count ||
      (seen.size < total_count && repositories.length !== 100)
    )
      throw new CommandError(
        "github_unreachable",
        "GitHub returned an incomplete installation repository list.",
        502,
      );
    if (seen.size === total_count) return null;
    expectedCount = total_count;
  }
}

export async function installationIncludesRepository(
  project: { repository: string; repositoryId: string },
  token: string,
) {
  const name = await installedRepositoryName(project.repositoryId, token);
  return name?.toLowerCase() === project.repository.toLowerCase();
}

export interface AccessSources {
  direct: string | null;
  organization: boolean;
}
const schema = z.object({
  data: z.object({
    repository: z.object({
      collaborators: z.object({
        edges: z.array(
          z.object({
            node: z.object({ login: z.string() }),
            permissionSources: z
              .array(
                z.object({
                  permission: z.string(),
                  roleName: z.string().nullable().optional(),
                  source: z.object({
                    __typename: z.enum([
                      "Repository",
                      "Organization",
                      "Team",
                      "Enterprise",
                    ]),
                  }),
                }),
              )
              .nullable(),
          }),
        ),
        pageInfo: z.object({
          hasNextPage: z.boolean(),
          endCursor: z.string().nullable(),
        }),
      }),
    }),
  }),
  errors: z.array(z.unknown()).optional(),
});
function restRole(role: string) {
  const v = role.toLowerCase();
  return v === "read" ? "pull" : v === "write" ? "push" : role;
}

async function confirmOrganizationAccess(
  repository: string,
  owner: string,
  login: string,
  token: string,
): Promise<AccessSources> {
  const root = `/repos/${repository}/collaborators`;
  const account = encodeURIComponent(login);
  const unavailable = () =>
    new GithubError(403, "Repository permission sources are unavailable.");
  const [membership, effective, metadata] = await Promise.all([
    request(
      `/orgs/${encodeURIComponent(owner)}/members/${account}`,
      token,
    ).catch(() => undefined),
    request(`${root}/${account}/permission`, token).catch(() => undefined),
    request(`/repos/${repository}`, token).catch(() => undefined),
  ]);
  const access = z
    .object({
      permission: z.enum(["read", "triage", "write", "maintain", "admin"]),
      user: githubUser,
    })
    .safeParse(effective);
  const visibility = z
    .object({
      private: z.literal(true),
      owner: z.object({ type: z.literal("Organization"), login: z.string() }),
    })
    .safeParse(metadata);
  if (
    membership !== null ||
    !visibility.success ||
    visibility.data.owner.login.toLowerCase() !== owner.toLowerCase() ||
    !access.success ||
    access.data.user.login.toLowerCase() !== login.toLowerCase()
  )
    throw unavailable();

  // Effective permissions do not say what a direct grant was. Only infer
  // organization access when the complete direct list excludes this member.
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    const direct = z
      .array(githubUser)
      .max(100)
      .safeParse(
        await request(
          `${root}?affiliation=direct&per_page=100&page=${page}`,
          token,
        ).catch(() => undefined),
      );
    if (!direct.success) throw unavailable();
    for (const entry of direct.data) {
      if (
        seen.has(entry.id) ||
        entry.id === access.data.user.id ||
        entry.login.toLowerCase() === login.toLowerCase()
      )
        throw unavailable();
      seen.add(entry.id);
    }
    if (direct.data.length < 100) return { direct: null, organization: true };
  }
}

export async function accessSources(
  repository: string,
  login: string,
  token: string,
): Promise<AccessSources> {
  const [owner, name] = repository.split("/");
  if (!owner || !name)
    throw new GithubError(
      403,
      "Repository permission sources are unavailable.",
    );
  let after: string | null = null;
  for (;;) {
    const response = schema.safeParse(
      await request("/graphql", token, "POST", {
        query: `query ProjectRepositoryAccess($owner:String!,$name:String!,$login:String!,$after:String){repository(owner:$owner,name:$name){collaborators(query:$login,first:100,after:$after){edges{node{login} permissionSources{source{__typename} permission roleName}} pageInfo{hasNextPage endCursor}}}}`,
        variables: { owner, name, login, after },
      }),
    );
    if (!response.success || response.data.errors?.length)
      throw new GithubError(
        403,
        "GitHub could not verify the source of this repository permission.",
      );
    const result = response.data.data.repository.collaborators;
    const match = result.edges.find(
      (row) => row.node.login.toLowerCase() === login.toLowerCase(),
    );
    if (match) {
      if (!match.permissionSources)
        throw new GithubError(
          403,
          "Repository permission sources are unavailable.",
        );
      if (!match.permissionSources.length)
        return confirmOrganizationAccess(repository, owner, login, token);
      const direct = match.permissionSources.find(
        (p) => p.source.__typename === "Repository",
      );
      return {
        direct: direct
          ? restRole(direct.roleName ?? direct.permission.toLowerCase())
          : null,
        organization: match.permissionSources.some(
          (s) =>
            s.source.__typename !== "Repository" && s.permission !== "NONE",
        ),
      };
    }
    if (!result.pageInfo.hasNextPage)
      return { direct: null, organization: false };
    if (!result.pageInfo.endCursor || after === result.pageInfo.endCursor)
      throw new GithubError(
        502,
        "GitHub returned an incomplete collaborator list.",
      );
    after = result.pageInfo.endCursor;
  }
}

// GitHub may omit html_url. The repository's invitations page also serves older invitations.
export function repositoryInvitationUrl(
  repository: string,
  htmlUrl?: string | null,
) {
  const fallback = `https://github.com/${repository}/invitations`;
  if (!htmlUrl || !URL.canParse(htmlUrl)) return fallback;
  const url = new URL(htmlUrl);
  return url.origin === "https://github.com" &&
    !url.username &&
    !url.password &&
    (url.pathname.toLowerCase() ===
      `/${repository}/invitations`.toLowerCase() ||
      url.pathname
        .toLowerCase()
        .startsWith(`/${repository}/invitations/`.toLowerCase()))
    ? url.href
    : fallback;
}

export async function pendingInvitation(
  repository: string,
  login: string,
  token: string,
) {
  for (let page = 1; ; page++) {
    const rows = z
      .array(
        z.object({
          id: z.number(),
          html_url: z.string().nullish(),
          invitee: z.object({ login: z.string() }).nullable(),
        }),
      )
      .parse(
        await request(
          `/repos/${repository}/invitations?per_page=100&page=${page}`,
          token,
        ),
      );
    const match = rows.find(
      (r) => r.invitee?.login.toLowerCase() === login.toLowerCase(),
    );
    if (match) return match;
    if (rows.length < 100) return null;
  }
}
