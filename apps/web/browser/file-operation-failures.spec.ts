import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import {
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { resizeSidebarDialog } from "./sidebar-dialog.fixture";

test("file creation and deletion keep their dialogs open when the device reports a failure (06 FL-16)", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, author, origin, worktree }) => {
      const folder = join(worktree, "locked");
      await mkdir(folder);
      await writeFile(join(folder, "existing.md"), "Keep me");
      const context = await browser.newContext({
        colorScheme: "light",
        viewport: { width: 1424, height: 900 },
      });
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        await page.goto(origin);
        await page
          .getByRole("button", { name: "Project Files", exact: true })
          .click();
        const tree = page.getByRole("tree");
        const locked = tree.getByRole("treeitem", {
          name: "locked",
          exact: true,
        });
        await locked.click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "New file…", exact: true })
          .click();
        const create = page.getByRole("dialog", {
          name: "New file",
          exact: true,
        });
        const path = create.getByRole("textbox", { name: "Path" });
        await path.fill("locked/new.md");
        await chmod(folder, 0o555);
        const createReply = page.waitForResponse((r) =>
          r.url().endsWith("/local.files.create"),
        );
        await create
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const denied = await createReply;
        expect(denied.status()).toBe(403);
        await expect(
          create.getByText("You don't have permission to change this file."),
        ).toBeVisible();
        await expect(path).toHaveValue("locked/new.md");
        await page.screenshot({
          path: info.outputPath("permission-denied-1424.png"),
        });
        await path.focus();
        for (const width of [710, 480, 1424]) {
          await resizeSidebarDialog(page, create, width);
          await expect(path).toBeFocused();
          await expect(path).toHaveValue("locked/new.md");
          await expect(
            create.getByText("You don't have permission to change this file."),
          ).toBeVisible();
          if (width !== 1424)
            await page.screenshot({
              path: info.outputPath(`new-file-resized-${width}.png`),
            });
        }
        await page.keyboard.press("Control+Alt+Backslash");
        await expect(page.locator(".ws-side")).toHaveClass(/is-collapsed/);
        await expect(path).toBeFocused();
        await expect(path).toHaveValue("locked/new.md");
        await chmod(folder, 0o755);
        await create
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(create).toBeHidden();
        expect(await readFile(join(folder, "new.md"), "utf8")).toBe("");

        const expand = page.getByRole("button", {
          name: "Expand sidebar",
          exact: true,
        });
        await expect(expand).toBeFocused();
        // Keyboard expansion keeps the pointer from opening the hover sidebar.
        await expand.press("Enter");
        if ((await locked.getAttribute("aria-expanded")) !== "true")
          await locked.click();
        const existing = tree.locator('[data-tree-path="locked/existing.md"]');
        await existing.click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Delete…", exact: true })
          .click();
        const deletion = page.getByRole("alertdialog", {
          name: "Delete existing.md?",
        });
        await expect(deletion).toBeVisible();
        await rename(join(folder, "existing.md"), join(folder, "moved.md"));
        const trashReply = page.waitForResponse((r) =>
          r.url().endsWith("/local.files.trash"),
        );
        await deletion
          .getByRole("button", { name: "Delete", exact: true })
          .click();
        expect((await trashReply).status()).toBe(404);
        await expect(
          deletion.getByText("This item was moved or deleted."),
        ).toBeVisible();
        await expect(
          deletion.getByRole("button", { name: "Delete", exact: true }),
        ).toBeDisabled();
        await page.screenshot({
          path: info.outputPath("moved-file-1424.png"),
        });
        await deletion
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(existing).toHaveCount(0);
        await expect(
          tree.locator('[data-tree-path="locked/moved.md"]'),
        ).toBeVisible();
        expect(await readFile(join(folder, "moved.md"), "utf8")).toBe(
          "Keep me",
        );
      } finally {
        await chmod(folder, 0o755);
        await context.close();
      }
    },
    { seedDeviceRows: false },
  );
});

function folderDelete(page: Page) {
  const item = page.getByRole("treeitem", {
    name: "check-folder",
    exact: true,
  });
  const dialog = page.getByRole("alertdialog", {
    name: "Delete check-folder?",
  });
  return {
    item,
    dialog,
    progress: dialog.getByText("Checking folder contents…"),
    confirm: dialog.getByRole("button", { name: "Delete", exact: true }),
    cancel: dialog.getByRole("button", { name: "Cancel", exact: true }),
    open: async () => {
      await item.click({ button: "right" });
      await clickClock(
        page.getByRole("menuitem", { name: "Delete…", exact: true }),
      );
    },
  };
}

test("folder deletion counts contents after showing its dialog and can cancel or retry", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, author, origin, worktree }) => {
      const folder = join(worktree, "check-folder");
      await mkdir(folder);
      await writeFile(join(folder, "keep.md"), "Keep me");
      const context = await browser.newContext({
        colorScheme: "light",
        viewport: { width: 1424, height: 900 },
      });
      const canceled = gate();
      const fail = gate();
      const retry = gate();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const endpoint = "/api/commands/local.files.itemCount";
        let attempts = 0;
        await page.route(`**${endpoint}`, async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          if (++attempts === 1) {
            await canceled.wait;
            await route.continue().catch(() => {});
          } else if (attempts === 2) {
            await fail.wait;
            await route.fulfill({
              ...failRead,
              headers: {
                "access-control-allow-origin": new URL(origin).origin,
              },
            });
          } else {
            await retry.wait;
            await route.continue();
          }
        });
        await page.goto(origin);
        await page
          .getByRole("button", { name: "Project Files", exact: true })
          .click();
        const { open, dialog, progress, confirm, cancel } = folderDelete(page);
        const sent = page.waitForRequest(
          (req) => req.url().endsWith(endpoint) && req.method() === "POST",
        );
        await open();
        const first = await expectVisibleAt(progress);
        await sent;
        await expect(confirm).toBeDisabled();
        await cancel.click();
        await expect(dialog).toBeHidden();
        canceled.release();
        await open();
        await expect(progress).toBeVisible();
        fail.release();
        const failed = await expectVisibleAt(
          dialog.getByText("QA request failed.", { exact: true }),
        );
        await expect(confirm).toBeDisabled();
        await clickClock(dialog.getByRole("button", { name: "Try again" }));
        const retryFirst = await expectVisibleAt(progress);
        await page.screenshot({
          path: info.outputPath("file-checking-folder-1424.png"),
          animations: "disabled",
        });
        for (const width of [710, 480, 1424]) {
          await resizeSidebarDialog(page, dialog, width);
          await expect(progress).toBeVisible();
          await expect(confirm).toBeDisabled();
          expect(attempts).toBe(3);
          if (width !== 1424)
            await page.screenshot({
              path: info.outputPath(`delete-folder-resized-${width}.png`),
            });
        }
        retry.release();
        const complete = await expectVisibleAt(
          dialog.getByText(
            "It and the 1 item inside will be moved to the Trash.",
          ),
        );
        await expect(confirm).toBeEnabled();
        const deletion = gate();
        let deletes = 0;
        await page.route("**/api/commands/local.files.trash", async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          deletes++;
          await deletion.wait;
          return route.fulfill({
            ...failRead,
            headers: { "access-control-allow-origin": new URL(origin).origin },
          });
        });
        try {
          await confirm.click();
          await expect(
            dialog.getByRole("button", { name: "Deleting…" }),
          ).toBeDisabled();
          await page.keyboard.press("Enter");
          await resizeSidebarDialog(page, dialog, 710);
          await page.keyboard.press("Enter");
          expect(deletes).toBe(1);
        } finally {
          deletion.release();
        }
        await expect(
          dialog.getByText("QA request failed.", { exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(
          page.getByRole("button", { name: "Expand sidebar", exact: true }),
        ).toBeFocused();
        await page.setViewportSize({ width: 1424, height: 900 });
        for (const width of [710, 480]) {
          const narrow = await context.newPage();
          const pending = gate();
          try {
            await narrow.setViewportSize({ width, height: 900 });
            await narrow.route(`**${endpoint}`, async (route) => {
              if (route.request().method() === "POST") await pending.wait;
              await route.continue();
            });
            await narrow.goto(origin);
            const sidebar = narrow.locator(".ws-side");
            const expand = sidebar.getByRole("button", {
              name: "Expand sidebar",
              exact: true,
            });
            await expect(
              narrow.locator('[data-sidebar-overlay="true"]'),
            ).toBeVisible();
            const target = folderDelete(narrow);
            const app = sidebar.getByRole("button", {
              name: "Project Files",
              exact: true,
            });
            if (await expand.isVisible()) await expand.press("Enter");
            await expect(app).toBeVisible();
            if (!(await target.item.isVisible())) await app.click();
            await target.open();
            await expect(target.progress).toBeVisible();
            await expect(target.confirm).toBeDisabled();
            await narrow.screenshot({
              path: info.outputPath(`file-checking-folder-${width}.png`),
              animations: "disabled",
            });
            pending.release();
            await expect(target.confirm).toBeEnabled();
            await target.cancel.click();
            await expect(target.dialog).toBeHidden();
          } finally {
            pending.release();
            await narrow.close();
          }
        }
        expect(await readFile(join(folder, "keep.md"), "utf8")).toBe("Keep me");
        expect(attempts).toBe(3);
        console.log(
          JSON.stringify({
            flow: "file-delete-folder-preflight",
            first,
            failed,
            retryFirst,
            complete,
          }),
        );
      } finally {
        canceled.release();
        fail.release();
        retry.release();
        await context.close();
      }
    },
    { seedDeviceRows: false },
  );
});

test("project file rename shows progress, keeps a failed draft, and accepts one retry", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, author, origin, worktree }) => {
      const endpoint = "/api/commands/local.files.move";
      const context = await browser.newContext({ colorScheme: "light" });
      try {
        for (const width of [1424, 710, 480]) {
          const from = `rename-${width}.md`;
          const to = `changed-${width}.md`;
          await writeFile(join(worktree, from), "Keep my contents");
          const page =
            width === 1424
              ? await openSession(
                  context,
                  origin,
                  a.state.headers,
                  author.discovery,
                )
              : await context.newPage();
          const fail = gate();
          const finish = gate();
          let attempts = 0;
          try {
            await page.setViewportSize({ width, height: 900 });
            await page.route(`**${endpoint}`, async (route) => {
              if (route.request().method() !== "POST") return route.continue();
              expect(route.request().postDataJSON()).toMatchObject({
                path: from,
                to,
              });
              if (++attempts === 1) {
                await fail.wait;
                await route.fulfill({
                  ...failRead,
                  headers: {
                    "access-control-allow-origin": new URL(origin).origin,
                  },
                });
              } else {
                await finish.wait;
                await route.continue();
              }
            });
            await page.goto(origin);
            const sidebar = page.locator(".ws-side");
            const expand = sidebar.getByRole("button", {
              name: "Expand sidebar",
              exact: true,
            });
            const files = sidebar.getByRole("button", {
              name: "Project Files",
              exact: true,
            });
            if (width < 1024) {
              await expect(
                page.locator('[data-sidebar-overlay="true"]'),
              ).toBeVisible();
              if (await expand.isVisible()) await expand.press("Enter");
            }
            await expect(files).toBeVisible();
            const row = sidebar.locator(`[data-tree-path="${from}"]`);
            if (!(await row.isVisible())) await files.click();
            await row.click({ button: "right" });
            await page
              .getByRole("menuitem", { name: "Rename", exact: true })
              .click();
            const field = row.getByRole("textbox", { name: `Rename ${from}` });
            const progress = row
              .getByRole("status")
              .filter({ hasText: "Renaming…" });
            await expect(field).toBeFocused();
            await field.fill(to);
            await field.press("Escape");
            await expect(field).toHaveCount(0);
            expect(attempts).toBe(0);
            await row.press("F2");
            await expect(field).toBeFocused();
            await field.fill(to);
            const enter = async () => {
              await field.evaluate((input) => {
                input.addEventListener(
                  "keydown",
                  () => performance.mark("qa-interaction"),
                  {
                    capture: true,
                    once: true,
                  },
                );
              });
              await field.press("Enter");
            };
            const sent = page.waitForRequest(
              (req) => req.url().endsWith(endpoint) && req.method() === "POST",
            );
            await enter();
            const first = await expectVisibleAt(progress);
            await sent;
            await expect(field).toHaveJSProperty("readOnly", true);
            await field.press("Enter");
            await field.press("Escape");
            expect(attempts).toBe(1);
            await expect(field).toHaveValue(to);
            await expect(
              sidebar.locator(`[data-tree-path="${to}"]`),
            ).toHaveCount(0);
            await page.screenshot({
              path: info.outputPath(`file-renaming-${width}.png`),
              animations: "disabled",
            });

            fail.release();
            const failed = await expectVisibleAt(
              row.getByRole("alert").filter({ hasText: "QA request failed." }),
            );
            await expect(field).toHaveValue(to);
            await expect(field).toHaveJSProperty("readOnly", false);
            await enter();
            const retryFirst = await expectVisibleAt(progress);
            finish.release();
            const complete = await expectVisibleAt(
              sidebar.locator(`[data-tree-path="${to}"]`),
            );
            await expect(row).toHaveCount(0);
            expect(attempts).toBe(2);
            expect(await readFile(join(worktree, to), "utf8")).toBe(
              "Keep my contents",
            );
            console.log(
              JSON.stringify({
                flow: "file-rename",
                width,
                first,
                failed,
                retryFirst,
                complete,
              }),
            );
          } finally {
            fail.release();
            finish.release();
            await page.close();
          }
        }
      } finally {
        await context.close();
      }
    },
    { seedDeviceRows: false },
  );
});
