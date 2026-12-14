import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as conversation } from "@work-system/protocol/conversations";
import { githubCommands } from "@work-system/protocol/projects";
import { test as base } from "./project-flow/fixture.ts";
import { invoke, setupAccounts } from "./setup-accounts.ts";

const test = base.extend<{ teamFixture: undefined }>({
  teamFixture: [
    async ({ projectFlow }, use) => {
      expect(projectFlow.github.config.organization).toBe("project-flow");
      const previous = process.env.NODE_OPTIONS;
      const preload = new URL(
        "./project-flow/team-mention-github.mjs",
        import.meta.url,
      );
      process.env.NODE_OPTIONS =
        `${previous ?? ""} --import=${preload.href}`.trim();
      try {
        await use(undefined);
      } finally {
        if (previous === undefined) delete process.env.NODE_OPTIONS;
        else process.env.NODE_OPTIONS = previous;
      }
    },
    { auto: true },
  ],
});

test("team mentions from the composer notify only eligible recipients for each post", async ({
  browser,
  workspaceURL,
  projectFlow: { github },
  modelProvider,
}) => {
  const options = { baseURL: workspaceURL };
  const owner = await browser.newContext(options);
  const b = await browser.newContext(options);
  const c = await browser.newContext(options);
  const guest = await browser.newContext(options);
  try {
    await setupAccounts(owner.request, b.request, modelProvider);
    async function join(client: APIRequestContext, name: string) {
      const invite = await invoke(owner.request, account.createInvite, {
        email: `${name}@example.test`,
      });
      if (!invite.link) throw new Error("Expected invite link");
      return invoke(client, account.acceptInvite, {
        token: new URL(invite.link).pathname.split("/").pop(),
        name,
        password: randomUUID(),
      });
    }
    await join(c.request, "Outside");
    const d = await join(guest.request, "Participant");
    await invoke(owner.request, githubCommands.setup, {
      ...github.config,
      callback: `${workspaceURL}/github/callback`,
    });
    for (const [client, actor] of [
      [b.request, "author"],
      [c.request, "reviewer"],
    ] as const) {
      const { url } = await invoke(client, githubCommands.authorize, {});
      const params = new URL(url).searchParams;
      const challenge = params.get("code_challenge");
      if (!challenge) throw new Error("Expected OAuth challenge");
      await invoke(client, githubCommands.connect, {
        state: params.get("state"),
        code: github.code(actor, challenge),
      });
    }
    const selfId = (await invoke(owner.request, account.getSession, {})).member
      .id;
    const bId = (await invoke(b.request, account.getSession, {})).member.id;
    const channel = await invoke(owner.request, conversation.createChannel, {
      name: "Discussion",
    });
    const dm = await invoke(owner.request, conversation.openDirect, {
      memberId: bId,
    });
    const group = await invoke(owner.request, conversation.createGroup, {
      memberIds: [bId, d.member.id],
    });
    const self = await invoke(owner.request, conversation.openDirect, {
      memberId: selfId,
    });
    const page = await owner.newPage();
    for (const room of [channel, dm, group, self]) {
      await test.step(room.type, async () => {
        await page.goto(`/#/channel/${room.id}`);
        const editor = page.getByRole("textbox", {
          name: room.type === "self" ? "Jot something down" : /^Message /,
        });
        await editor.fill("@");
        const menu = page.getByRole("listbox", { name: "Mention someone" });
        const options = menu.getByRole("option");
        const team = menu.getByRole("option", { name: /@project-flow\/ops/ });
        await expect(
          menu.getByRole("option", { name: /owner@example.test/ }),
        ).toBeVisible();
        await expect(options.first()).toHaveAttribute("aria-selected", "true");
        await expect(options.last()).toHaveText(/@project-flow\/ops/);
        await editor.press("ArrowUp");
        await expect(team).toHaveAttribute("aria-selected", "true");
        await editor.press("ArrowDown");
        await expect(options.first()).toHaveAttribute("aria-selected", "true");
        if (room.id !== channel.id) {
          await expect(team).toHaveAccessibleDescription(
            room.id === self.id
              ? "No one gets notified here."
              : "Only team members in this conversation get notified.",
          );
        }
        await editor.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(editor).toHaveText("@");
        await editor.pressSequentially("ops");
        await expect(menu.getByRole("option")).toHaveCount(1);
        await editor.press("ArrowDown");
        if (room.id === group.id) await team.click();
        else await editor.press(room.id === dm.id ? "Tab" : "Enter");
        await expect(menu).toHaveCount(0);
        await expect(editor).toContainText("@project-flow/ops");
        const posted = page.waitForResponse(
          (res) =>
            res.url().endsWith("/api/commands/thread.create") &&
            res.request().method() === "POST",
        );
        await page.getByRole("button", { name: "Send", exact: true }).click();
        const response = await posted;
        expect(response.status()).toBe(200);
        const post = conversation.createThread.output.parse(
          await response.json(),
        );
        expect(post.channelId).toBe(room.id);
        expect(post.body.trim()).toBe("@project-flow/ops");
        for (const [client, receives] of [
          [b.request, room.id !== self.id],
          [c.request, room.id === channel.id],
          [owner.request, false],
        ] as const) {
          const notices = (
            await invoke(client, conversation.notifications, {})
          ).filter((n) => n.thread.id === post.id);
          expect(notices.map((n) => n.event)).toEqual(
            receives
              ? [
                  expect.objectContaining({
                    type: "mention",
                    team: { organization: "project-flow", slug: "ops" },
                  }),
                ]
              : [],
          );
        }
      });
    }
  } finally {
    await Promise.all([owner.close(), b.close(), c.close(), guest.close()]);
  }
});
