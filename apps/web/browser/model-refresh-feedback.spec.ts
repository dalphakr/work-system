import { expect } from "@playwright/test";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { test } from "./home-project-fixture";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

test.use({ colorScheme: "light" });

test("refreshing models reports progress and recovers after a failed request", async ({
  page,
  project,
  workspaceURL,
}, info) => {
  expect(project.id).toBeTruthy();
  const reply = await page.request.post(
    new URL(`/api/commands/${aiModelCommands.list.name}`, workspaceURL).href,
    { data: {} },
  );
  expect(reply.ok()).toBe(true);
  const { models } = aiModelCommands.list.output.parse(await reply.json());
  const [model] = models;
  if (!model) throw Error("The setup must have a workspace model");

  const fail = gate();
  const succeed = gate();
  let attempts = 0;
  await page.route(
    `**/api/commands/${aiModelCommands.refresh.name}`,
    async (route) => {
      expect(route.request().postDataJSON()).toEqual({ aiModelId: model.id });
      attempts++;
      if (attempts === 1) {
        await fail.wait;
        await route.fulfill(failRead);
        return;
      }
      await succeed.wait;
      await route.fulfill({ json: model });
    },
  );
  const menu = page.getByRole("menuitem", {
    name: "Refresh models",
    exact: true,
  });
  const action = async () => {
    await page
      .locator('[data-slot="ai-model-card"]')
      .click({ button: "right" });
    await clickClock(menu);
  };

  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(new URL("/#/workspace-models", workspaceURL).href);
  const progress = page.getByText("Refreshing models…", { exact: true });
  try {
    await action();
    const first = await expectVisibleAt(progress);
    await captureWidths(page, info, "models-refresh-loading");
    fail.release();
    const failed = await expectVisibleAt(
      page.getByText("Couldn't refresh models.", { exact: true }),
    );
    await action();
    const retryFirst = await expectVisibleAt(progress);
    succeed.release();
    const complete = await expectVisibleAt(
      page.getByText("Models refreshed.", { exact: true }),
    );
    expect(attempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "refresh-models",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    succeed.release();
  }
});
