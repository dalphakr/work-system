import { CommandError } from "../../registry.ts";
import { type GitHubCredential, GithubError, request } from "./github.ts";

export function noPullChanges() {
  return new CommandError("no_commits", "No changes to include", 409);
}

export async function openGithubPull(
  path: string,
  token: GitHubCredential,
  input: {
    head: string;
    base: string;
    title: string;
    body: string;
    draft: boolean;
  },
) {
  try {
    return await request(path, token, "POST", input);
  } catch (error) {
    if (
      error instanceof GithubError &&
      error.upstreamStatus === 422 &&
      error.validationErrors.some(
        ({ resource, code, message }) =>
          resource === "PullRequest" &&
          code === "custom" &&
          message === `No commits between ${input.base} and ${input.head}`,
      )
    )
      throw noPullChanges();
    throw error;
  }
}
