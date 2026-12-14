import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function postId() {
  const hex = Date.now().toString(16).padStart(12, "0");
  const random = crypto.randomUUID().replaceAll("-", "");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7${random.slice(13, 16)}-8${random.slice(17, 20)}-${random.slice(20, 32)}`;
}

async function openSelector(page: Page) {
  const menu = page.getByRole("navigation", { name: "Structured Data" });
  if (!(await menu.isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
  await expect(menu).toBeVisible();
  await page
    .locator('[data-slot="data-branch-selector"] button')
    .first()
    .click();
  return page.locator("[cmdk-group-heading]", {
    hasText: "Open pull requests",
  });
}

test("DV-10 a reader without the runtime picks an issue from Open pull requests", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { b, origin, author, invoke } = fixture;
      await author.insert("people", { name: "From the pull request" });
      const { requestId: pullId, dataVersion } =
        await author.uploadNewPull("Add a person");
      const context = await browser.newContext();
      try {
        const B = await openSession(context, origin, b.state.headers);
        await B.setViewportSize({ width: 1424, height: 820 });
        await B.goto(`${origin}/data/workspace/schemas/public/tables/people`);
        const heading = await openSelector(B);
        await expect(heading).toBeVisible();
        await expect(
          B.getByRole("option", { name: /FLOW-001.*Preview/ }),
        ).toBeVisible();
        await expect(
          B.locator("[cmdk-group-heading]", {
            hasText: "Local changes on this device",
          }),
        ).toHaveCount(0);
        for (const width of [1424, 784, 710]) {
          await B.setViewportSize({ width, height: 820 });
          await B.waitForTimeout(250);
          await B.screenshot({
            path: info.outputPath(`open-pulls-${width}.png`),
          });
        }
        await B.setViewportSize({ width: 1424, height: 820 });
        await B.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        await expect(
          B.locator('[data-slot="data-branch-selector"] button').first(),
        ).toContainText("FLOW-001");
        await expect(B.getByText("From the pull request")).toBeVisible();
        await B.screenshot({ path: info.outputPath("picked-1424.png") });

        await invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: pullId,
          body: "Reviewed",
          review: { data_version: dataVersion, verdict: "approve" },
        });
        await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: dataVersion,
        });
        await B.reload();
        await openSelector(B);
        await expect(
          B.getByRole("option", { name: "Original", exact: true }),
        ).toBeVisible();
        await expect(
          B.locator("[cmdk-group-heading]", { hasText: "Open pull requests" }),
        ).toHaveCount(0);
        await B.screenshot({ path: info.outputPath("merged-1424.png") });
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true },
  );
});

test("DV-10 an issue with changes on this device is listed only under Local changes", async ({
  browser,
}, info) => {
  await withInsertFixture(async (fixture) => {
    const { a, origin, author } = fixture;
    await author.insert("people", { name: "In the pull request" });
    await author.uploadNewPull("Add a person");
    await author.insert("people", { name: "Still on this device" });
    const context = await browser.newContext();
    try {
      const A = await openSession(
        context,
        origin,
        a.state.headers,
        author.discovery,
      );
      await A.setViewportSize({ width: 1424, height: 820 });
      await A.goto(`${origin}/data/workspace/schemas/public/tables/people`);
      await openSelector(A);
      const local = A.locator("[cmdk-group]", {
        has: A.locator("[cmdk-group-heading]", {
          hasText: "Local changes on this device",
        }),
      });
      await expect(
        local.getByRole("option", { name: /FLOW-001/ }),
      ).toBeVisible();
      await expect(
        A.locator("[cmdk-group-heading]", { hasText: "Open pull requests" }),
      ).toHaveCount(0);
      await expect(A.getByRole("option", { name: /FLOW-001/ })).toHaveCount(1);
      await A.screenshot({ path: info.outputPath("local-only-1424.png") });
    } finally {
      await context.close();
    }
  });
});
