import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function point(item: Locator, horizontal = 0.5, vertical = 0.5) {
  const box = await item.boundingBox();
  if (!box) throw Error("Expected a visible pointer target");
  return [
    box.x + box.width * horizontal,
    box.y + box.height * vertical,
  ] as const;
}

async function startDrag(
  page: Page,
  from: Locator,
  to: Locator,
  x: number,
  y: number,
  header = false,
) {
  // The header's padding remains a drag target even when a title button
  // covers its center. Tabs themselves can be grabbed by their button.
  const position = header ? { x: 6, y: 6 } : undefined;
  await from.click({ trial: true, position });
  const start = position
    ? await from.evaluate((el, offset) => {
        const box = el.getBoundingClientRect();
        return [box.x + offset.x, box.y + offset.y] as const;
      }, position)
    : await point(from);
  expect(
    await from.evaluate(
      (el, { start: [x, y], header }) => {
        const hit = document.elementFromPoint(x, y);
        return (
          el.contains(hit) &&
          (!header ||
            !hit?.closest("button,a,input,textarea,select,[role=button]"))
        );
      },
      { start, header },
    ),
  ).toBe(true);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...(await point(to, x, y)), { steps: 18 });
}

test("tab list and frame headers move through main, split, drawer and floating areas", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const author = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(author.request, peer.request, modelProvider);
    const workspaceName = "QA";
    await invoke(author.request, settingsCommands.rename, {
      name: workspaceName,
    });
    const peerIdentity = await invoke(
      peer.request,
      accountCommands.getSession,
      {},
    );
    const channel = await invoke(
      author.request,
      conversationCommands.createChannel,
      { name: "drag-check" },
    );
    const direct = await invoke(
      author.request,
      conversationCommands.openDirect,
      {
        memberId: peerIdentity.member.id,
      },
    );
    const session = await author.storageState();
    for (const width of [1424, 710, 480])
      await test.step(String(width), async () => {
        const context = await browser.newContext({
          baseURL: workspaceURL,
          storageState: session,
          viewport: { width, height: 900 },
          colorScheme: "light",
        });
        try {
          const page = await context.newPage();
          await page.goto("/#/sent");
          const top = page.locator(".ws-top");
          const tabs = top.locator(".ws-tab");
          await expect(tabs.first()).toContainText("Sent");
          await top
            .getByRole("button", { name: "New tab", exact: true })
            .last()
            .click();
          await page.evaluate(() => location.assign("#/later"));
          await expect(tabs.nth(1)).toContainText("Later");
          const floats = page.getByRole("toolbar", { name: "Floating tabs" });
          await page.screenshot({
            path: info.outputPath("tab-list-" + width + ".png"),
          });
          await startDrag(
            page,
            tabs.first().getByRole("button").first(),
            tabs.nth(1),
            0.85,
            0.5,
          );
          await page.mouse.up();
          await expect(tabs.first()).toContainText("Later");
          const panes = page.locator(".ws-pane:visible");
          await startDrag(
            page,
            tabs.nth(1).getByRole("button").first(),
            panes.first(),
            0.8,
            0.7,
          );
          await expect(
            page.getByText("Open in split view", { exact: true }).last(),
          ).toBeVisible();
          await page.screenshot({
            path: info.outputPath("split-preview-" + width + ".png"),
          });
          await page.mouse.up();
          await expect(panes).toHaveCount(2);
          {
            const left = await tabs.first().boundingBox(),
              right = await tabs.nth(1).boundingBox();
            expect(
              Math.abs((left?.width ?? -1) - (right?.width ?? 1)),
            ).toBeLessThan(2);
            await page.screenshot({
              path: info.outputPath("split-" + width + ".png"),
            });
          }
          const header = panes
            .locator('[data-slot="tab-header"]')
            .filter({ hasText: "Sent" })
            .first();
          await startDrag(page, header, floats, 0.9, 0.5, true);
          await page.mouse.up();
          await expect(panes).toHaveCount(1);
          await expect(floats.locator(".ws-tab")).toContainText("Sent");
          const floatingTab = floats
            .locator(".ws-tab")
            .getByRole("button")
            .first();
          await floatingTab.click();
          await startDrag(page, floatingTab, panes.first(), 0.995, 0.5);
          await page.mouse.up();
          const drawer = page.locator('[data-slot="drawer-tab"]:visible');
          await expect(drawer).toContainText("Sent");
          await drawer.screenshot({
            path: info.outputPath(`sent-drawer-${width}.png`),
            animations: "disabled",
          });
          await startDrag(
            page,
            drawer.locator("[data-window-drag]"),
            top,
            0.8,
            0.5,
            true,
          );
          await page.mouse.up();
          await expect(drawer).toHaveCount(0);
          await expect(tabs).toHaveCount(2);

          if (width === 480) {
            for (const [name, room, title] of [
              ["channel", channel, channel.name],
              ["dm", direct, "Invited Member"],
            ] as const) {
              await test.step(`Drag the narrow ${name} Drawer by its header`, async () => {
                await page.evaluate(
                  (id) => location.assign(`#/channel/${id}`),
                  room.id,
                );
                const tab = tabs.filter({ hasText: title });
                await expect(tab).toBeVisible();
                await tab
                  .getByRole("button")
                  .first()
                  .click({ button: "right" });
                await page
                  .getByRole("menuitem", { name: "Move to floating tab" })
                  .click();
                const floating = floats
                  .locator(".ws-tab")
                  .getByRole("button")
                  .first();
                await expect(floating).toContainText(title);
                const dialog = page.locator(
                  '[data-slot="floating-tab-dialog"]',
                );
                await expect(dialog).toBeVisible();
                await dialog.getByRole("button", { name: "Minimize" }).click();
                await expect(dialog).toHaveCount(0);
                await startDrag(page, floating, panes.first(), 0.995, 0.5);
                await page.mouse.up();
                const overlay = drawer.locator("[data-window-drag]");
                await expect(overlay.locator("header")).toBeVisible();
                await drawer.screenshot({
                  path: info.outputPath(`${name}-drawer-480.png`),
                  animations: "disabled",
                });
                await startDrag(page, overlay, top, 0.8, 0.5, true);
                await page.mouse.up();
                await expect(drawer).toHaveCount(0);
                await expect(floats.locator(".ws-tab")).toHaveCount(0);
                await expect(tab).toBeVisible();
                await expect(tabs).toHaveCount(2);
              });
            }
          }
          if (width === 480) {
            await test.step("Keep the active title and New tab reachable when the strip overflows", async () => {
              const longTitle = await invoke(
                author.request,
                conversationCommands.createChannel,
                { name: "schema-review" },
              );
              const add = top.locator("[data-tab-end]");
              await expect(tabs).toHaveCount(2);
              await expect(add).toBeInViewport({ ratio: 1 });
              await add.click();
              await expect(tabs).toHaveCount(3);
              await page.evaluate(
                (id) => location.assign(`#/channel/${id}`),
                longTitle.id,
              );

              const title = tabs
                .last()
                .getByText(`${workspaceName} | ${longTitle.name}`, {
                  exact: true,
                });
              await expect(title).toBeInViewport({ ratio: 1 });
              await expect
                .poll(() =>
                  title.evaluate((el) => el.clientWidth >= el.scrollWidth),
                )
                .toBe(true);
              await expect(add).toBeInViewport({ ratio: 1 });
              await page.screenshot({
                path: info.outputPath("active-title-and-new-tab-480.png"),
              });

              const strip = top.locator("[data-tab-scroll]");
              await strip.evaluate((el) => {
                el.scrollLeft = 0;
              });
              await expect(tabs.first()).toBeInViewport({ ratio: 1 });
              await expect(add).toBeInViewport({ ratio: 1 });
              await add.click();
              await expect(tabs).toHaveCount(4);
              await expect(
                tabs
                  .last()
                  .getByRole("button", { name: "New tab", exact: true }),
              ).toBeInViewport({ ratio: 1 });
            });
          }
          await floats
            .getByRole("button", { name: "New floating tab" })
            .click();
          await expect(floats.locator(".ws-tab")).toContainText("New tab");
        } finally {
          await context.close();
        }
      });
  } finally {
    await peer.close();
    await author.close();
  }
});
