import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

// The same gesture, data and initial tab count can be measured on an earlier
// web bundle via WORK_SYSTEM_INSERT_WEB_DIST. Placement assertions run separately.
test("measures Schema row navigation through first screen and first data", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ b, origin, reader }) => {
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const page = await openSession(
          context,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await page.goto(`${origin}/data/workspace/schemas/public`);
        const row = page
          .locator('[data-slot="schema-screen"]:visible')
          .getByText("web_input", { exact: true });
        await expect(row).toBeVisible();
        const tabs = page.locator(".ws-top [data-tab-item]");
        const initialTabs = await tabs.count();
        await row.evaluate((el) => {
          el.addEventListener(
            "click",
            () => {
              performance.mark("row-click");
              const observer = new MutationObserver(() => {
                const table = Array.from(
                  document.querySelectorAll('[data-slot="table-screen"]'),
                ).find((node) => node.getClientRects().length);
                if (!table) return;
                if (!performance.getEntriesByName("first-table").length)
                  performance.mark("first-table");
                if (table.textContent?.includes("Existing")) {
                  performance.mark("first-data");
                  observer.disconnect();
                }
              });
              observer.observe(document.body, {
                childList: true,
                subtree: true,
                characterData: true,
              });
            },
            { capture: true, once: true },
          );
        });
        await row.click();
        await expect(
          page
            .locator('[data-slot="table-screen"]:visible')
            .getByText("Existing", { exact: true }),
        ).toBeVisible();
        const sample = await page.evaluate(() => {
          const mark = (name: string) =>
            performance.getEntriesByName(name)[0].startTime;
          const start = mark("row-click"),
            data = mark("first-data");
          const requests = performance
            .getEntriesByType("resource")
            .filter(
              (r) =>
                r.startTime >= start &&
                r.startTime <= data &&
                r.name.includes("/api/commands/"),
            )
            .map((r) => ({
              name: new URL(r.name).pathname.split("/").pop(),
              duration: r.duration,
            }));
          return {
            firstScreenMs: mark("first-table") - start,
            firstDataMs: data - start,
            requests,
          };
        });
        const outcome = {
          initialTabs,
          finalTabs: await tabs.count(),
          ...sample,
        };
        await info.attach("navigation-sample", {
          body: JSON.stringify(outcome),
          contentType: "application/json",
        });
        console.log("schema-row-sample", JSON.stringify(outcome));
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true, original: true },
  );
});

test("Schema uses one right pane and History inside a Drawer returns to its Table", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ b, origin, reader, invoke, channelId, db }) => {
      await db.$client`update work_system_internal.channels set is_default=true where id=${channelId}`;
      for (const nested of [false, true]) {
        if (nested)
          await invoke(b, "me.updatePreferences", {
            navigation: { "main.button": "drawer" },
          });
        const context = await browser.newContext({
          viewport: { width: 1728, height: 1084 },
        });
        try {
          const page = await openSession(
            context,
            origin,
            b.state.headers,
            reader.discovery,
          );
          await page.goto(`${origin}/data/workspace/schemas/public`);
          const schema = page.locator('[data-slot="schema-screen"]:visible');
          const table = page.locator('[data-slot="table-screen"]:visible');
          const tabs = page.locator(".ws-top [data-tab-item]");
          const row = schema.getByText("web_input", { exact: true });
          await expect(row).toBeVisible();
          const initialTabs = await tabs.count();
          await row.click();
          await expect(
            table.getByText("Existing", { exact: true }),
          ).toBeVisible();
          await expect(tabs).toHaveCount(initialTabs);
          if (nested) {
            const drawer = page.locator('[data-slot="drawer-tab"]:visible');
            await expect(drawer.locator(table)).toBeVisible();
            await drawer
              .getByRole("button", { name: "History", exact: true })
              .click();
            await expect(
              drawer.locator('[data-slot="table-history"]'),
            ).toBeVisible();
            await expect(drawer).toHaveCount(1);
            await page.screenshot({
              path: info.outputPath("drawer-table-history.png"),
            });
            await page
              .getByRole("button", { name: "Back", exact: true })
              .click();
            await expect(
              drawer.locator(table).getByText("Existing", { exact: true }),
            ).toBeVisible();
            await expect(tabs).toHaveCount(initialTabs);
          } else {
            const panes = page.locator(".ws-pane:visible");
            await expect(panes).toHaveCount(2);
            await expect(panes.first().locator(schema)).toBeVisible();
            await expect(panes.last().locator(table)).toBeVisible();
            await schema.getByText("people", { exact: true }).click();
            await expect(
              panes
                .last()
                .locator(table)
                .getByText("people", { exact: true })
                .first(),
            ).toBeVisible();
            await expect(tabs).toHaveCount(initialTabs);
            await page.screenshot({
              path: info.outputPath("schema-reuses-right.png"),
            });
            await page
              .locator(".ws-top")
              .getByRole("button", { name: "New tab", exact: true })
              .last()
              .click();
            const fresh = page.locator('[data-slot="new-tab-screen"]:visible');
            await fresh.getByPlaceholder("Search or jump to…").fill("Flow");
            await fresh
              .getByRole("group", { name: "Projects" })
              .getByRole("option", { name: "Flow" })
              .click();
            await expect(page).toHaveURL(new RegExp(channelId));
            await expect(
              page.getByText("Preview", { exact: true }).first(),
            ).toBeVisible();
            await expect(tabs).toHaveCount(initialTabs + 1);
          }
        } finally {
          await context.close();
        }
      }
    },
    { readerIsMember: true, original: true },
  );
});
