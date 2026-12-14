import { expect, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("upload only selected Issue targets and read their recorded values as another member", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      origin,
      author,
      reader,
      invoke,
      rdb,
      branch,
      revokeReader,
      setDatabasePrivate,
    }) => {
      await author.insert("web_input", { label: "For review", note: null });
      await author.insert("people", { name: "Kept on this device" });
      const AContext = await browser.newContext(),
        BContext = await browser.newContext();
      try {
        const A = await openSession(
          AContext,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          BContext,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await A.goto(origin + "/data/workspace/local-changes/FLOW-001");
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        await A.getByRole("button", {
          name: "Open data PR composer",
          exact: true,
        }).click();
        const selected = A.getByRole("checkbox", { name: "Include web_input" });
        const retained = A.getByRole("checkbox", { name: "Include people" });
        await expect(selected).toBeChecked();
        await expect(retained).toBeChecked();
        await retained.click();
        const editor = A.getByRole("textbox", { name: "Reply..." });
        await editor.fill("Review the selected device row");
        for (const width of [480, 710, 1424]) {
          await A.setViewportSize({ width, height: 820 });
          await expect(selected).toBeVisible();
          await A.screenshot({
            path: info.outputPath("selection-" + width + ".png"),
          });
        }
        const response = A.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/local.data.upload"),
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const receipt = await response;
        expect(receipt.ok()).toBe(true);
        await expect
          .poll(async () =>
            (await author.list()).changes.map((c) =>
              c.op === "insert" ? c.tableName : c.op,
            ),
          )
          .toEqual(["people"]);
        await author.restart();
        expect(
          (await author.list()).changes.map((c) =>
            c.op === "insert" ? c.tableName : c.op,
          ),
        ).toEqual(["people"]);
        await expect(
          A.getByText("No file changes", { exact: true }),
        ).toBeVisible();
        const { requestId } = dataUploadReceipt.parse(await receipt.json());
        const address = new URL("/#/pull-request/" + requestId, origin).href;
        await B.goto(origin + "/#/thread/" + branch);
        await B.getByRole("link", {
          name: "Open pull request",
          exact: true,
        }).click();
        await expect(
          B.getByRole("button", { name: "web_input", exact: true }),
        ).toBeVisible();
        await B.goto(address);
        await B.reload();
        await B.getByRole("button", { name: /web_input/ }).click();
        await expect(B.locator('[data-slot="data-diff"]')).toContainText(
          "For review",
        );
        await expect(B.getByText("Kept on this device")).toHaveCount(0);
        await B.screenshot({ path: info.outputPath("reader.png") });
        await B.keyboard.press("Meta+y");
        const history = B.getByRole("dialog", { name: "History" });
        await history
          .getByRole("button", {
            name: "Review the selected device row",
            exact: true,
          })
          .click();
        await expect(
          B.getByRole("button", { name: "web_input", exact: true }),
        ).toBeVisible();
        await A.goto(origin + "/data/workspace/local-changes/FLOW-001");
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        await A.getByRole("button", {
          name: "Open data PR composer",
          exact: true,
        }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include people" }),
        ).toBeChecked();
        const addition = A.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/local.data.upload"),
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const updated = await addition;
        expect(updated.request().postDataJSON()).toMatchObject({
          destination: "add_to_pull_request",
          pullRequestId: requestId,
          expectedDataVersion: 1,
        });
        expect(dataUploadReceipt.parse(await updated.json()).dataVersion).toBe(
          2,
        );
        expect((await author.list()).changes).toHaveLength(0);
        await B.goto(address);
        await B.reload();
        await B.getByRole("button", { name: "people", exact: true }).click();
        await expect(B.locator('[data-slot="data-diff"]')).toContainText(
          "Kept on this device",
        );
        const original = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(original.rows.map((row) => row.values.label)).toEqual([
          "Existing",
        ]);
        await setDatabasePrivate(true);
        await B.reload();
        await expect(
          B.getByText("Changes in a database you can't access", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          B.getByRole("button", { name: "people", exact: true }),
        ).toHaveCount(0);
        await expect(B.getByText("Kept on this device")).toHaveCount(0);
        await revokeReader();
        await B.goto(address);
        await B.reload();
        await expect(
          B.getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await expect(B.getByText("For review", { exact: true })).toHaveCount(0);
        await B.keyboard.press("Meta+y");
        await expect(history).toBeVisible();
        await expect(
          history.getByRole("button", {
            name: "Review the selected device row",
            exact: true,
          }),
        ).toHaveCount(0);
        expect((await reader.list()).changes).toHaveLength(0);
        await setDatabasePrivate(false);
      } finally {
        await BContext.close();
        await AContext.close();
      }
    },
    { gitAccess: false },
  );
});

test("data PR target names stay visible beside their checkboxes at 480px", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, origin, author }) => {
      await author.insert("web_input", { label: "For review", note: null });
      await author.insert("people", { name: "Kept on this device" });
      const context = await browser.newContext({
        viewport: { width: 480, height: 820 },
      });
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        await page.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await page
          .getByRole("button", { name: "Open issue", exact: true })
          .click();
        await expect(
          page.getByText(
            "Get access to test/flow on GitHub to post regular messages or send file pull requests.",
          ),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Open data PR composer" })
          .click();
        const picker = page.getByRole("region", { name: "Data changes" });
        const include = picker.getByRole("checkbox", {
          name: "Include web_input",
        });
        const exclude = picker.getByRole("checkbox", {
          name: "Include people",
        });
        await expect(include).toBeChecked();
        await expect(exclude).toBeChecked();
        await exclude.click();
        await expect(include).toBeChecked();
        await expect(exclude).not.toBeChecked();
        for (const name of ["web_input", "people"]) {
          const title = picker
            .locator('[data-slot="item-title"]')
            .getByText(name, { exact: true });
          await expect(title).toBeInViewport();
          await expect
            .poll(() =>
              title.evaluate((element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                const field = element.closest('[data-slot="composer-field"]');
                if (!field) return false;
                const title = element.getBoundingClientRect();
                const visible = field.getBoundingClientRect();
                return (
                  [...range.getClientRects()].every(
                    (rect) =>
                      rect.width > 0 &&
                      rect.left >= Math.max(title.left, visible.left) - 1 &&
                      rect.right <=
                        Math.min(
                          title.right,
                          visible.right,
                          window.innerWidth,
                        ) +
                          1,
                  ) && range.getClientRects().length > 0
                );
              }),
            )
            .toBe(true);
        }
        await page.screenshot({ path: info.outputPath("selection-480.png") });
      } finally {
        await context.close();
      }
    },
    { gitAccess: false },
  );
});
