import type { APIRequestContext } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  grantCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import type { GithubActor } from "../../../tests/e2e/project-flow/github";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";

export async function connectGithub(
  request: APIRequestContext,
  github: { code(actor: GithubActor, challenge: string): string },
  actor: GithubActor,
) {
  const { url } = await invoke(request, githubCommands.authorize, {});
  const oauth = new URL(url).searchParams;
  const challenge = oauth.get("code_challenge");
  if (!challenge) throw new Error("Missing OAuth challenge");
  const state = oauth.get("state");
  if (!state) throw new Error("Missing OAuth state");
  await invoke(request, githubCommands.connect, {
    state,
    code: github.code(actor, challenge),
  });
}

export async function setupProjectPair(
  owner: APIRequestContext,
  peer: APIRequestContext,
  workspaceURL: string,
  modelProvider: { url: string; key: string },
  github: {
    config: Record<string, unknown>;
    code(actor: GithubActor, challenge: string): string;
  },
) {
  await setupAccounts(owner, peer, modelProvider);
  const ownerSession = await invoke(owner, accountCommands.getSession, {});
  const peerSession = await invoke(peer, accountCommands.getSession, {});
  await invoke(owner, githubCommands.setup, {
    ...github.config,
    callback: new URL("/github/callback", workspaceURL).href,
  });
  await connectGithub(owner, github, "author");
  await connectGithub(peer, github, "reviewer");
  const project = await invoke(owner, managementCommands.create, {
    repository: repositoryName,
    identifier: "PRJA",
    name: "Project A",
    visibility: "private",
    memberIds: [peerSession.member.id],
  });
  await invoke(peer, grantCommands.accept, { projectId: project.id });
  return { ownerSession, peerSession, project };
}
