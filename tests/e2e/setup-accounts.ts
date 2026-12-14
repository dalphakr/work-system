import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";

export async function invoke<Result>(
  client: APIRequestContext,
  command: { name: string; output: { parse(value: unknown): Result } },
  data: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  const response = await client.post(`/api/commands/${command.name}`, {
    data,
    headers,
  });
  expect(response.status(), command.name).toBe(200);
  return command.output.parse(await response.json());
}

export async function setupAccounts(
  owner: APIRequestContext,
  member: APIRequestContext,
  modelProvider: { url: string; key: string },
  createOwnerHeaders?: Record<string, string>,
) {
  const ownerPassword = randomUUID();
  await invoke(
    owner,
    account.createOwner,
    {
      name: "Owner",
      workspaceName: "Private conversations",
      email: "owner@example.test",
      password: ownerPassword,
    },
    createOwnerHeaders,
  );
  const model = await owner.post("/api/commands/workspace_model.set", {
    data: {
      baseUrl: modelProvider.url,
      modelId: "integration-model",
      alias: "Integration model",
      apiKey: modelProvider.key,
    },
  });
  expect(model.status()).toBe(200);
  const invite = await invoke(owner, account.createInvite, {
    email: "member@example.test",
  });
  if (!invite.link)
    throw new Error("The invitation did not include a join link.");
  const token = new URL(invite.link).pathname.split("/").pop();
  const identity = await invoke(member, account.acceptInvite, {
    token,
    name: "Invited Member",
    password: randomUUID(),
  });
  expect(identity.member.role).toBe("member");
  return { ownerPassword };
}
