import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("database Review policy reaches open member settings and the original changes on this device", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, seedReaderAdmin }) => {
      const ac = await browser.newContext(),
        bc = await browser.newContext();
      const policy = (page: Page) =>
        page.getByRole("switch", { name: "Require review" });
      const url = `${origin}/data/workspace/settings`;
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
        const saveCalls: boolean[] = [];
        for (const page of [A, B])
          page.on("request", (req) => {
            if (req.method() === "POST" && req.url().endsWith("/rdb.update"))
              saveCalls.push(req.postDataJSON().require_review);
          });
        await B.goto(url);
        await expect(
          B.getByText("Review is on", { exact: true }),
        ).toBeVisible();
        await expect(policy(B)).toHaveCount(0);
        await A.goto(`${origin}/data/workspace`);
        await A.getByRole("region", { name: "Database details" })
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Settings",
          exact: true,
        }).click();
        await expect(policy(A)).toBeChecked();
        await policy(A).click();
        const warning = A.getByRole("alertdialog", {
          name: "Turn off review for Workspace?",
        });
        await expect(warning).toBeVisible();
        await A.screenshot({ path: info.outputPath("turn-off-warning.png") });
        await warning.getByRole("button", { name: "Cancel" }).click();
        await expect(policy(A)).toBeChecked();
        expect(saveCalls).toEqual([]);
        await policy(A).click();
        await warning
          .getByRole("button", { name: "Turn off review", exact: true })
          .click();
        await expect(policy(A)).not.toBeChecked();
        await expect(
          B.getByText("Review is off", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByText(
            "Review is off. Members can apply changes to this database without a pull request.",
          ),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-review-off.png") });
        await author.updateLabel("Ready for direct apply");
        const table = await ac.newPage();
        await table.goto(
          `${origin}/data/workspace/schemas/public/tables/web_input`,
        );
        const apply = table.getByRole("button", {
          name: "Apply changes",
          exact: true,
        });
        await expect(apply).toBeEnabled();
        await apply.click();
        await expect(
          table.getByRole("dialog").getByText("public.web_input"),
        ).toBeVisible();
        const detail = await bc.newPage();
        await detail.goto(`${origin}/data/workspace`);
        await expect(
          detail
            .getByRole("region", { name: "Database details" })
            .getByText("Review off", { exact: true }),
        ).toBeVisible();
        await policy(A).click();
        await expect(policy(A)).toBeChecked();
        await expect(warning).toHaveCount(0);
        await expect(
          B.getByText("Review is on", { exact: true }),
        ).toBeVisible();
        await expect(table.getByRole("dialog")).toHaveCount(0);
        await expect(apply).toBeDisabled();
        await expect(
          detail
            .getByRole("region", { name: "Database details" })
            .getByText("Review off", { exact: true }),
        ).toHaveCount(0);
        await seedReaderAdmin();
        await B.reload();
        await expect(policy(B)).toBeChecked();
        await policy(B).click();
        await B.getByRole("alertdialog")
          .getByRole("button", { name: "Turn off review", exact: true })
          .click();
        await expect(apply).toBeEnabled();
        await expect(policy(A)).not.toBeChecked();
        await expect(table.getByRole("dialog")).toHaveCount(0);
        await policy(B).click();
        await expect(apply).toBeDisabled();
        expect(saveCalls).toEqual([false, true, false, true]);
        expect((await author.list()).changes).toHaveLength(1);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              rdb,
              policyUpdates: saveCalls,
              localChanges: 1,
              reviewPolicySeeded: false,
              adminRoleSeeded: true,
            },
            null,
            2,
          ),
        );
      } finally {
        await bc.close();
        await ac.close();
      }
    },
    { readerIsMember: true, original: true, liveEvents: true },
  );
});
