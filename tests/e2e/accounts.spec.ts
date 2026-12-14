import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "./workspace";

test("a member joins the owner’s workspace from a separate browser session", async ({
  browser,
  page,
  workspaceURL,
  modelProvider,
}) => {
  const email = "member@example.test";
  const password = randomUUID();
  const guest = await browser.newContext();
  try {
    const member = await guest.newPage();
    await page.goto(workspaceURL);
    await page
      .getByLabel("Workspace name", { exact: true })
      .fill("Integration workspace");
    await page.getByLabel("Your name", { exact: true }).fill("Workspace Owner");
    await page.getByLabel("Email", { exact: true }).fill("owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill(password);
    const creation = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/commands/setup.createOwner" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: /create workspace/i }).click();
    expect((await creation).status()).toBe(200);

    await page.getByRole("tab", { name: "API key" }).click();
    await page.getByRole("combobox", { name: "Provider" }).click();
    await page.getByRole("option", { name: "OpenAI compatible" }).click();
    await page.getByLabel("Base URL", { exact: true }).fill(modelProvider.url);
    await page.getByLabel("API key", { exact: true }).fill(modelProvider.key);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const choice = page.getByRole("checkbox", { name: /integration-model/ });
    await expect(choice).toBeVisible();
    if (!(await choice.isChecked())) await choice.click();
    await expect(choice).toBeChecked();
    await page
      .getByLabel("Alias for integration-model")
      .fill("Integration model");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("button", { name: "Workspace menu" }).click();
    await page.getByRole("menuitem", { name: "Members", exact: true }).click();
    await page
      .getByRole("button", { name: "Invite people", exact: true })
      .click();
    const inviteDialog = page.getByRole("dialog", { name: "Invite people" });
    await inviteDialog.getByLabel("Email", { exact: true }).fill(email);
    await inviteDialog
      .getByRole("button", { name: "Create invite", exact: true })
      .click();
    const invitation = await inviteDialog
      .getByLabel("Invite link", { exact: true })
      .inputValue();
    await inviteDialog
      .getByRole("button", { name: "Done", exact: true })
      .click();
    expect(new URL(invitation).origin).toBe(workspaceURL);
    await member.goto(invitation);
    await member
      .getByLabel("Your name", { exact: true })
      .fill("Invited Member");
    await member.getByLabel("Password", { exact: true }).fill(randomUUID());
    await member.getByRole("button", { name: /join workspace/i }).click();

    await expect(
      page.getByText("Invited Member", { exact: true }),
    ).toBeVisible();
    await member.getByRole("button", { name: "Workspace menu" }).click();
    await member
      .getByRole("menuitem", { name: "Members", exact: true })
      .click();
    await expect(
      member.getByText("Workspace Owner", { exact: true }),
    ).toBeVisible();
    await expect(
      member.getByRole("button", { name: "Invite people", exact: true }),
    ).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath("members-owner.png"),
      mask: [page.getByLabel("Invite link")],
    });
    await member.screenshot({
      path: test.info().outputPath("members-member.png"),
    });
  } finally {
    await guest.close();
  }
});
