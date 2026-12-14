import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const longChannelName =
  "release-coordination-for-quarterly-launch-readiness-checklist";

async function saveShot(page: Page, dirs: string[], name: string) {
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({
      path: join(dir, name),
      animations: "disabled",
      mask: [page.getByText(/\w@\w+\.\w|^\/(Users|Applications|private)\//)],
    });
  }
}

async function assertDialogFitsViewport(page: Page, dialog: Locator) {
  const vp = page.viewportSize();
  expect(vp).not.toBeNull();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  if (!vp || !box) return;
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.y).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 1);
}

// 04 13-11 Choose channels Dialog: lists visible channels, locks automatic
// ones, saves chosen channels on this device, and fits 1424 / 710 / 480 /
// Floating / Drawer in light mode (P-246).
test("Choose channels dialog saves chosen channels and renders cleanly across 1424, 710, 480, Floating, and Drawer", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, origin, author, invoke, projectId }) => {
      // Member B creates an unjoined workspace channel (long name) and an
      // unjoined project channel so Member A sees both selectable and automatic rows.
      const longCh = await invoke(b, "channel.create", {
        name: longChannelName,
      });
      const projCh = await invoke(b, "channel.create", {
        name: "design-review",
        projectId,
      });
      await invoke(b, "thread.create", {
        channelId: projCh.id,
        body: "Design review notes for session cache QA",
      });
      await invoke(b, "thread.create", {
        channelId: longCh.id,
        body: "Checklist item for quarterly launch",
      });

      const evidenceDirs = [
        info.outputPath("screenshots"),
        ...(process.env.SESSION_CACHE_EVIDENCE_DIR
          ? [process.env.SESSION_CACHE_EVIDENCE_DIR]
          : []),
      ];

      const ctx = await browser.newContext({
        viewport: { width: 1424, height: 900 },
        colorScheme: "light",
      });
      try {
        const page = await openSession(
          ctx,
          origin,
          a.state.headers,
          author.discovery,
        );

        await page.goto(`${origin}/#/agents`);
        const chooseBtn = page.getByRole("button", {
          name: "Choose channels",
        });
        await expect(chooseBtn).toBeVisible();
        await expect(
          page.getByText("Joined channels are cached automatically"),
        ).toBeVisible();

        // 1. 1424px: open Choose channels dialog, verify automatic/selectable rows,
        //    search empty state, select a channel, save, and verify real local runtime state.
        await chooseBtn.click();
        const dialog = page.locator('[data-slot="choose-channels-dialog"]');
        await expect(dialog).toBeVisible();
        await expect(
          dialog.getByText("Channels for agents", { exact: true }),
        ).toBeVisible();
        await expect(dialog.getByText("design-review")).toBeVisible();
        await expect(dialog.getByText(longChannelName)).toBeVisible();

        const options = dialog.locator('[role="option"]');
        const designRow = options.filter({ hasText: "design-review" }).first();
        await expect(designRow).not.toHaveAttribute("aria-disabled", "true");

        // Automatic channel (joined by A) is checked and disabled.
        const autoRow = dialog
          .locator('[role="option"][aria-disabled="true"]')
          .first();
        await expect(autoRow).toBeVisible();

        await assertDialogFitsViewport(page, dialog);
        await saveShot(page, evidenceDirs, "1424-choose-channels.png");

        // Search empty state
        const search = dialog.getByPlaceholder("Search channels");
        await search.fill("no-such-channel-xyz");
        await expect(dialog.getByText("No channels found")).toBeVisible();
        await saveShot(page, evidenceDirs, "1424-choose-channels-empty.png");
        await search.fill("");
        await expect(designRow).toBeVisible();

        // Select design-review and Save
        await designRow.click();
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText("1 more channel added")).toBeVisible();
        await saveShot(page, evidenceDirs, "1424-after-save.png");

        // Verify the real local runtime recorded design-review in chosenChannelIds and synced it.
        await expect
          .poll(async () => {
            const res = await fetch(
              `${author.discovery.baseUrl}/api/commands/local.agent.cacheStatus`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Origin: origin,
                  Authorization: `Bearer ${author.discovery.token}`,
                },
                body: JSON.stringify({}),
              },
            );
            if (!res.ok) return false;
            const status = (await res.json()) as {
              chosenChannelIds?: string[];
              channels?: string[];
            };
            return Boolean(
              status.chosenChannelIds?.includes(projCh.id) &&
                status.channels?.includes(projCh.id),
            );
          })
          .toBe(true);

        // 2. 710px & 480px layouts (light mode only per P-246)
        for (const width of [710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await chooseBtn.click();
          await expect(dialog).toBeVisible();
          await expect(dialog.getByText("design-review")).toBeVisible();
          await assertDialogFitsViewport(page, dialog);
          await saveShot(page, evidenceDirs, `${width}-choose-channels.png`);
          await dialog
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await expect(dialog).toBeHidden();
        }

        // 3. Floating tab (1424x900)
        await page.setViewportSize({ width: 1424, height: 900 });
        await page.goto(`${origin}/#/sent`);
        await page
          .getByRole("toolbar", { name: "Floating tabs" })
          .getByRole("button", { name: "New floating tab" })
          .click();
        await page.evaluate(() => location.assign("#/agents"));
        const floatingWin = page.locator(
          '[data-slot="floating-tab-dialog"]:visible',
        );
        await expect(floatingWin).toHaveCount(1);
        const floatingChoose = floatingWin.getByRole("button", {
          name: "Choose channels",
        });
        await expect(floatingChoose).toBeVisible();
        await floatingChoose.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText("design-review")).toBeVisible();
        await assertDialogFitsViewport(page, dialog);
        await saveShot(page, evidenceDirs, "floating-choose-channels.png");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(dialog).toBeHidden();
        await floatingWin
          .getByRole("button", { name: "Close", exact: true })
          .first()
          .click();

        // 4. Drawer tab (1424x900): open Agents in a main tab and drag it to the right edge
        await page.goto(`${origin}/#/agents`);
        await expect(chooseBtn).toBeVisible();
        const tab = page
          .locator(".ws-top .ws-tab")
          .filter({ hasText: "Agents" })
          .first();
        const pane = page.locator(".ws-pane").first();
        const tabBox = await tab.boundingBox();
        const paneBox = await pane.boundingBox();
        expect(tabBox).not.toBeNull();
        expect(paneBox).not.toBeNull();
        if (tabBox && paneBox) {
          await page.mouse.move(
            tabBox.x + tabBox.width / 2,
            tabBox.y + tabBox.height / 2,
          );
          await page.mouse.down();
          await page.mouse.move(
            paneBox.x + paneBox.width * 0.995,
            paneBox.y + paneBox.height / 2,
            { steps: 18 },
          );
          await page.mouse.up();
        }
        const drawer = page.locator('[data-slot="drawer-tab"]:visible');
        await expect(drawer).toHaveCount(1);
        const drawerChoose = drawer.getByRole("button", {
          name: "Choose channels",
        });
        await expect(drawerChoose).toBeVisible();
        await drawerChoose.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText("design-review")).toBeVisible();
        await assertDialogFitsViewport(page, dialog);
        await saveShot(page, evidenceDirs, "drawer-choose-channels.png");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(dialog).toBeHidden();
      } finally {
        await ctx.close();
      }
    },
    { liveEvents: true },
  );
});
