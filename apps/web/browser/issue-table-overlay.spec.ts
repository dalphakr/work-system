import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("Issue Table distinguishes published, device and original values and hides revoked rows", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      origin,
      author,
      reader,
      branch,
      rdb,
      replaceOriginalLabel,
      revokeReader,
      invoke,
    }) => {
      await author.updateLabel("Published proposal");
      const { hash, changes } = await author.list();
      const response = await fetch(
        author.discovery.baseUrl + "/api/commands/local.data.upload",
        {
          method: "POST",
          headers: {
            Origin: origin,
            Authorization: "Bearer " + author.discovery.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            rdb,
            branch,
            expectedWorkspaceId: rdb,
            expectedMemberId: a.id,
            baseHash: hash,
            targetIds: [...new Set(changes.map((c) => c.targetId))],
            destination: "create_pull_request",
            draft: false,
            body: "Branch values",
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(dataUploadReceipt.parse(await response.json()).dataVersion).toBe(
        1,
      );
      await author.updateLabel("Only on A");
      const local = await author.list();
      expect(local.changes).toHaveLength(1);
      expect((await reader.list()).changes).toHaveLength(0);
      const ac = await browser.newContext(),
        bc = await browser.newContext();
      const cells = (page: Page) =>
        page.locator('[data-slot="data-row"] [data-column="label"]');
      async function chooseIssue(page: Page) {
        await page
          .getByRole("button", { name: "Choose issue", exact: true })
          .click();
        await page.getByPlaceholder("Search issues").fill("FLOW-001");
        await page
          .getByRole("option", { name: /FLOW-001.*Preview/ })
          .last()
          .click();
      }
      try {
        const A = await openSession(
          ac,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          bc,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const address =
          origin + "/data/workspace/schemas/public/tables/web_input";
        for (const [page, value] of [
          [A, "Only on A"],
          [B, "Published proposal"],
        ] as const) {
          await page.goto(address);
          await expect(cells(page)).toHaveText(["Existing"]);
          await chooseIssue(page);
          await expect(cells(page)).toHaveText([value]);
          await cells(page).locator("div").first().hover();
          await expect(
            page.getByRole("tooltip").filter({ hasText: "Original: Existing" }),
          ).toBeVisible();
          await page.screenshot({
            path: info.outputPath(
              page === A ? "device-value.png" : "published-value.png",
            ),
          });
        }
        await expect(B.getByText("Only on A", { exact: true })).toHaveCount(0);
        expect(
          (
            await invoke(a, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows[0]?.values.label,
        ).toBe("Existing");
        await replaceOriginalLabel("Changed outside this PR");
        await B.reload();
        await expect(cells(B)).toHaveText(["Changed outside this PR"]);
        await expect(B.getByText("1 conflict", { exact: true })).toBeVisible();
        await B.screenshot({ path: info.outputPath("conflict.png") });
        await revokeReader();
        await B.reload();
        await expect(B.locator('[data-slot="data-row"]')).toHaveCount(0);
        await expect(
          B.getByText(
            /doesn.t exist|don.t have access|no longer have access/i,
          ).first(),
        ).toBeVisible();
        await expect(
          B.getByText("Published proposal", { exact: true }),
        ).toHaveCount(0);
        await expect(
          B.getByText("Changed outside this PR", { exact: true }),
        ).toHaveCount(0);
        expect((await author.list()).hash).toBe(local.hash);
      } finally {
        await bc.close();
        await ac.close();
      }
    },
    { readerIsMember: true, gitAccess: false },
  );
});
