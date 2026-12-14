import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { serverCodexCommands } from "@work-system/protocol/server-codex";
import { test } from "./workspace";

test.use({
  serverCodexPath: fileURLToPath(
    new URL("../../apps/server/test/server-codex.fixture.mjs", import.meta.url),
  ),
});

test("the owner can finish first-model setup after the server's ChatGPT device login", async ({
  page,
  workspaceURL,
  workspaceDataDir,
}) => {
  const owner = await page.request.post(
    `${workspaceURL}/api/commands/setup.createOwner`,
    {
      data: {
        workspaceName: "Subscription workspace",
        email: "owner@example.test",
        name: "Owner",
        password: randomUUID(),
      },
    },
  );
  expect(owner.status()).toBe(200);
  await page.goto(workspaceURL);
  await expect(
    page.getByRole("heading", { name: "Add a workspace model" }),
  ).toBeVisible();
  const consent = page.getByRole("checkbox", {
    name: "I understand and accept this responsibility.",
  });
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await expect(consent).not.toBeChecked();
  await expect(connect).toBeDisabled();
  await consent.click();
  const [login] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith("/api/commands/aiModel.startServerLogin"),
    ),
    connect.click(),
  ]);
  expect(login.status()).toBe(200);
  expect(login.request().postDataJSON()).toEqual({ acceptedRisk: true });
  const { loginId } = serverCodexCommands.startServerLogin.output.parse(
    await login.json(),
  );
  if (!loginId) throw Error("Expected a pending device login.");
  await expect(
    page.getByRole("link", { name: "Open ChatGPT sign-in" }),
  ).toHaveAttribute("href", "https://auth.openai.com/device");
  await expect(page.getByText("TEST-ONLY", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toHaveCount(0);

  // The controlled provider reads this file when its test user confirms the device.
  await writeFile(
    join(
      workspaceDataDir,
      "server-codex",
      "subscriptions",
      loginId,
      "credentials",
      "fixture-login",
    ),
    "confirmed",
  );
  const model = page.getByRole("checkbox", { name: /Server test/ });
  await expect(model).toBeChecked();
  const [created] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().endsWith("/api/commands/aiModel.create"),
    ),
    page.getByRole("button", { name: "Add", exact: true }).click(),
  ]);
  expect(created.status()).toBe(200);
  expect(created.request().postDataJSON()).toMatchObject({
    acceptedRisk: true,
    loginId,
    scope: "workspace",
    method: "subscription",
  });
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toBeVisible();
  const server = await page.request.post(
    `${workspaceURL}/api/commands/server.getInfo`,
    { data: {} },
  );
  expect(await server.json()).toMatchObject({ workspaceModelRequired: false });
});
