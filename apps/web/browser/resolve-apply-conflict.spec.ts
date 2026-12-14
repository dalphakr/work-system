import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("review the latest original before resolving a device conflict", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, invoke, replaceOriginalLabel }) => {
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const original = async () =>
        (
          await invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          })
        ).rows[0]?.values.label;
      const changes = origin + "/data/workspace/local-changes/original";
      const ac = await browser.newContext();
      try {
        const page = await openSession(
          ac,
          origin,
          a.state.headers,
          author.discovery,
        );
        const button = (name: string) =>
          page.getByRole("button", { name, exact: true });
        const apply = async () => {
          await button("Apply changes").click();
          const reply = page.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              r.url().endsWith("/local.data.apply"),
          );
          await page
            .getByRole("dialog")
            .getByRole("button", { name: "Apply", exact: true })
            .click();
          return (await reply).json();
        };
        await author.updateLabel("Mine");
        const snapshot = await author.list();
        await replaceOriginalLabel("Original B");
        await page.goto(changes);
        expect((await apply()).state).toBe("conflicts");
        await button("Conflict").click();
        const comparison = page.getByRole("table", { name: "Conflict values" });
        for (const value of ["Original B", "Existing", "Mine"])
          await expect(
            comparison.getByRole("cell", { name: value, exact: true }),
          ).toBeVisible();
        await replaceOriginalLabel("Original C");
        await button("Keep mine").click();
        await expect(
          comparison.getByRole("cell", { name: "Original C", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText(
            "The original changed. Review the current values and choose again.",
          ),
        ).toBeVisible();
        expect((await author.list()).changes).toEqual(snapshot.changes);
        expect(await original()).toBe("Original C");
        await page.screenshot({
          path: info.outputPath("updated-conflict.png"),
        });
        await button("Keep mine").click();
        await expect(button("Conflict")).toHaveCount(0);
        const revised = await author.list();
        expect(revised.changes[0]?.version).toBe(
          (snapshot.changes[0]?.version ?? 0) + 1,
        );
        expect(await original()).toBe("Original C");
        expect((await apply()).state).toBe("applied");
        expect(await original()).toBe("Mine");
        await author.updateLabel(null);
        await replaceOriginalLabel("Retained");
        await page.reload();
        expect((await apply()).state).toBe("conflicts");
        await button("Conflict").click();
        await expect(
          comparison.getByRole("cell", { name: "Deleted", exact: true }),
        ).toBeVisible();
        await button("Keep original").click();
        await expect(button("Conflict")).toHaveCount(0);
        expect((await author.list()).changes).toEqual([]);
        expect(await original()).toBe("Retained");
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            initialVersion: snapshot.changes[0]?.version,
            rebasedVersion: revised.changes[0]?.version,
            staleOriginal: "Original C",
            afterExplicitApply: "Mine",
            afterKeepOriginal: "Retained",
          }),
        );
      } finally {
        await ac.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});
