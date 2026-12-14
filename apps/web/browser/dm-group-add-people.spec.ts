import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function inviteMember(
  owner: APIRequestContext,
  recipient: APIRequestContext,
  email: string,
  name: string,
) {
  const invite = await invoke(owner, account.createInvite, { email });
  if (!invite.link) throw new Error("Expected an invitation link.");
  return invoke(recipient, account.acceptInvite, {
    token: new URL(invite.link).pathname.split("/").pop(),
    name,
    password: randomUUID(),
  });
}

test("adding a group DM member shares prior public messages without a history choice (05 DM-16, P-216)", async ({
  playwright,
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const guest = await browser.newContext({ baseURL: workspaceURL });
  const third = await playwright.request.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const peerIdentity = await invoke(peer.request, account.getSession, {});
    const thirdIdentity = await inviteMember(
      owner.request,
      third,
      "sam@example.test",
      "Sam Lee",
    );
    const group = await invoke(owner.request, c.createGroup, {
      channelId: randomUUID(),
      memberIds: [peerIdentity.member.id, thirdIdentity.member.id],
      name: "Venue team",
    });
    await invoke(owner.request, c.createThread, {
      channelId: group.id,
      body: "Agenda from before the invitation.",
      visibility: "public",
    });
    await invoke(owner.request, c.createThread, {
      channelId: group.id,
      body: "Private notes from before the invitation.",
      visibility: "private",
    });
    await inviteMember(
      owner.request,
      guest.request,
      "jay@example.test",
      "Jay Lee",
    );

    const page = await owner.newPage();
    await page.goto(`/#/channel/${group.id}`);
    await page.getByRole("button", { name: "3 members", exact: true }).click();
    await page.getByRole("button", { name: "Add people", exact: true }).click();
    const dialog = page.getByRole("dialog", {
      name: "Add people to Venue team",
    });
    await expect(
      dialog.getByText(
        "People you add can see the whole conversation history.",
      ),
    ).toBeVisible();
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    const add = dialog.getByRole("button", { name: "Add", exact: true });
    await expect(add).toBeDisabled();
    await dialog.getByRole("option", { name: /Jay Lee/ }).click();
    await expect(add).toBeEnabled();
    const added = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/commands/channel.addMembers",
    );
    await add.click();
    expect((await added).ok()).toBe(true);
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("button", { name: "4 members", exact: true }),
    ).toBeVisible();

    const sentence = "Owner added Jay Lee";
    await expect(page.getByText(sentence, { exact: true })).toBeVisible();

    const guestPage = await guest.newPage();
    await guestPage.goto(`/#/channel/${group.id}`);
    await expect(
      guestPage.getByText("Agenda from before the invitation.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      guestPage.getByText("Private notes from before the invitation.", {
        exact: true,
      }),
    ).toHaveCount(0);
    // Older servers persisted the sender's explicit history choice on added rows.
    // Keep one route active across both reloads and clean up with ignoreErrors so
    // a background ws.onopen refetch never races page.unroute() (Route is already handled).
    let expectedHistory: "conversation-so-far" | "new-messages-only" =
      "conversation-so-far";
    await guestPage.route(
      "**/api/commands/thread.listInChannel",
      async (route) => {
        const history = expectedHistory;
        const response = await route.fetch();
        const timeline = c.listThreads.output.parse(await response.json());
        for (const row of timeline.threads) {
          if (row.activity?.type === "added") {
            delete row.activity.sharedByDefault;
            row.activity.history = history;
          }
        }
        await route.fulfill({ response, json: timeline });
      },
    );
    try {
      for (const history of [
        "conversation-so-far",
        "new-messages-only",
      ] as const) {
        expectedHistory = history;
        await guestPage.reload();
        const suffix =
          history === "conversation-so-far"
            ? "and shared the conversation so far"
            : "and shared only new messages";
        await expect(
          guestPage.getByText(`${sentence} ${suffix}`, { exact: true }),
        ).toBeVisible();
      }
    } finally {
      await guestPage.unrouteAll({ behavior: "ignoreErrors" });
    }
  } finally {
    await Promise.all([
      owner.close(),
      peer.close(),
      guest.close(),
      third.dispose(),
    ]);
  }
});
