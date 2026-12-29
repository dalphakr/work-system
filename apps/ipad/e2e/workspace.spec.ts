import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST,
  "Build test/host on macOS before running.",
);
test("a standalone workspace receives live changes, restores a session and isolates private replies", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message.slice(0, 160)));
  page.on("response", (r) => {
    if (r.status() >= 400) console.log(new URL(r.url()).pathname, r.status());
  });
  try {
    await connect(page, scenario);
    await page.getByText("discussion", { exact: true }).first().click();
    await expect(
      page.getByText("Redesign the client dashboard", { exact: false }).first(),
    ).toBeVisible();
    const update = "The chart was reviewed this morning.";
    await scenario.guest("thread.create", {
      channelId: scenario.channelId,
      id: crypto.randomUUID(),
      body: update,
    });
    await expect(page.getByText(update, { exact: true }).first()).toBeVisible({
      timeout: 16000,
    });
    await page.goto(host.origin + "/#/thread/" + scenario.threadId);
    const composer = page
      .locator('[data-conversation-thread]:visible [data-slot="composer"]')
      .last();
    const editor = composer.locator(".ProseMirror[contenteditable=true]");
    await editor.fill("표는 나중에 확인합니다.");
    await composer
      .getByRole("checkbox", { name: "Private", exact: true })
      .click();
    await expect(
      composer.getByRole("checkbox", { name: "Private", exact: true }),
    ).toBeChecked();
    await composer.getByRole("button", { name: "Send", exact: true }).click();
    const replies = async (who: typeof scenario.owner) => {
      const response = await who("thread.listReplies", {
        threadId: scenario.threadId,
      });
      return (
        response.threads as { body: string; isPrivate: boolean }[]
      ).filter((row) => row.body.includes("나중에 확인"));
    };
    await expect
      .poll(() => replies(scenario.owner))
      .toMatchObject([{ isPrivate: true }]);
    expect(await replies(scenario.guest)).toEqual([]);
    await page.reload();
    await expect(
      page.getByText("discussion", { exact: true }).first(),
    ).toBeVisible();
    expect(problems).toEqual([]);
  } catch (error) {
    console.log(problems.join("\n"));
    console.log((await page.locator("body").textContent())?.slice(0, 450));
    throw error;
  } finally {
    await host.close();
  }
});
