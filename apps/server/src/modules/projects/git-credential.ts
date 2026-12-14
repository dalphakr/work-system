import { githubAccounts } from "@work-system/db/schema/projects";
import { getGitCredential } from "@work-system/protocol/git-credential";
import { z } from "zod";
import { CommandError, type Registry } from "../../registry.ts";
import { assertRuntimeCaller } from "../plugins/device-runtime.ts";
import { requireGithubRepository, requireProject } from "./access.ts";
import { accountWhere, memberGitToken, request } from "./github.ts";

const githubUser = z.object({ name: z.string().nullish() });

// 03 GH-10: the member's own desktop local runtime receives the connected
// account's token for one Git clone, fetch, or push. Agents and browser pages
// can't call it, and the server keeps no copy of the issued value.
export function registerGitCredential(registry: Registry) {
  registry.register(getGitCredential, async (input, ctx) => {
    assertRuntimeCaller(ctx, input);
    const project = await requireProject(ctx, input.projectId);
    requireGithubRepository(project);
    // Without an account the member connects GitHub first (GH-07).
    const token = await memberGitToken(ctx);
    if (project.access !== "granted")
      throw new CommandError(
        "repository_access_pending",
        `You can use Git after you get access to ${project.repository}.`,
        403,
      );
    const credential = {
      repository: project.repository,
      username: "x-access-token" as const,
      password: token.memberToken,
    };
    if (!input.author) return credential;
    const [account] = await ctx.db
      .select({
        githubId: githubAccounts.githubId,
        login: githubAccounts.login,
      })
      .from(githubAccounts)
      .where(accountWhere(ctx));
    if (!account)
      throw new CommandError(
        "github_account_missing",
        "Connect your GitHub account.",
        409,
      );
    const user = githubUser.safeParse(await request("/user", token));
    return {
      ...credential,
      author: {
        name: user.data?.name?.trim() || account.login,
        email: `${account.githubId}+${account.login}@users.noreply.github.com`,
      },
    };
  });
}
