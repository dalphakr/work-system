import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { modelCommands } from "@work-system/protocol/workspace-model";
import { test as base } from "../../../tests/e2e/project-flow/fixture";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";

export const test = base.extend<{
  project: { id: string; channelId: string; ownerPassword: string };
}>({
  project: async (
    { page, workspaceURL, modelProvider, projectFlow: { github } },
    use,
  ) => {
    async function command<T>(
      { name, output }: { name: string; output: { parse(value: unknown): T } },
      data: Record<string, unknown>,
    ) {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/${name}`,
        { data },
      );
      expect(response.status(), name).toBe(200);
      return output.parse(await response.json());
    }
    const ownerPassword = randomUUID();
    await command(accountCommands.createOwner, {
      workspaceName: "Project flow workspace",
      name: "Project owner",
      email: "owner@example.test",
      password: ownerPassword,
    });
    await command(modelCommands.set, {
      baseUrl: modelProvider.url,
      modelId: "fixture",
      alias: "Fixture",
      apiKey: modelProvider.key,
    });
    await command(githubCommands.setup, {
      ...github.config,
      callback: new URL("/github/callback", workspaceURL).href,
    });
    const { url } = await command(githubCommands.authorize, {});
    const oauth = new URL(url).searchParams;
    const challenge = oauth.get("code_challenge");
    if (!challenge) throw new Error("Missing OAuth challenge");
    await command(githubCommands.connect, {
      state: oauth.get("state"),
      code: github.code("author", challenge),
    });
    const project = await command(
      {
        ...managementCommands.create,
        output: managementCommands.create.output.pick({
          id: true,
          channelId: true,
        }),
      },
      {
        repository: repositoryName,
        identifier: "FLOW",
        name: "Project flow",
        visibility: "private",
        memberIds: [],
      },
    );
    await use({ ...project, ownerPassword });
  },
});
