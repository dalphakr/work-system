import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("04 12-16: a broken endpoint can be repaired in place only by a permitted member", async ({
  browser,
}, info) => {
  await withInsertFixture(async ({ a, b, db, origin, invoke }) => {
    const [saved] = (await invoke(a, "aiModel.list", {})).models;
    expect(saved.status).toBe("ready");
    await db.$client`update work_system_internal.ws_member set role='member' where id=${b.id}`;
    await db.$client`update work_system_internal.ws_model set secret='' where id=${saved.id}`;
    const provider = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: saved.defaultModelId }] }));
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    const owner = await browser.newContext(),
      member = await browser.newContext();
    try {
      const address = provider.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test endpoint");
      const editor = await openSession(owner, origin, a.state.headers);
      const viewer = await openSession(member, origin, b.state.headers);
      for (const page of [editor, viewer]) {
        const canEdit = page === editor;
        await page.goto(`${origin}/#/workspace-models`);
        const card = page.locator('[data-slot="ai-model-card"]');
        const recovery = card.getByText(/can't read credentials/i);
        await expect(recovery).toBeVisible();
        await expect(recovery).toContainText(canEdit ? "Edit" : "Ask");
        if (!canEdit) await expect(recovery).not.toContainText("Edit");
        await expect(
          page.getByRole("button", { name: "Open models" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Add personal model", exact: true }),
        ).toHaveAttribute("data-variant", "ghost");
        await expect(
          page.getByRole("button", { name: "Add model", exact: true }),
        ).toBeVisible();
        const editButton = card.getByRole("button", { name: /^Edit .+/ });
        await expect(editButton).toHaveCount(canEdit ? 1 : 0);
        if (canEdit) {
          await page.setViewportSize({ width: 480, height: 900 });
          await page.screenshot({
            animations: "disabled",
            path: info.outputPath("editor-before-focus-480.png"),
          });
          await editButton.focus();
          await editButton.press("Enter");
          const repair = page.getByRole("dialog", { name: "Edit model" });
          await expect(repair).toBeVisible();
          await expect(
            repair.getByText("Choose another workspace default first."),
          ).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(repair).toBeHidden();
        }
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(recovery).toBeVisible();
          await page.screenshot({
            path: info.outputPath(
              `${canEdit ? "editor" : "member"}-${width}.png`,
            ),
          });
          expect(
            await recovery.evaluate(
              (el) => el.scrollHeight <= el.clientHeight + 1,
            ),
          ).toBe(true);
        }
        await page.setViewportSize({ width: 1424, height: 900 });
        await recovery.click({ button: "right" });
        const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
        if (canEdit) await edit.click();
        else await expect(edit).toHaveCount(0);
      }
      const dialog = editor.getByRole("dialog", { name: "Edit model" });
      await dialog
        .getByLabel("Base URL")
        .fill(`http://127.0.0.1:${address.port}/v1`);
      const update = editor.waitForResponse((r) =>
        r.url().endsWith("/api/commands/aiModel.update"),
      );
      await dialog.getByRole("button", { name: "Save model" }).click();
      expect(await (await update).json()).toMatchObject({
        id: saved.id,
        status: "ready",
        models: saved.models,
      });
      await expect(dialog).toBeHidden();
      await viewer.reload();
      for (const page of [editor, viewer]) {
        await expect(page.locator('[data-slot="ai-model-card"]')).toBeVisible();
        await expect(page.getByText(/can't read credentials/i)).toHaveCount(0);
      }
    } finally {
      await Promise.all([owner.close(), member.close()]);
      await new Promise((resolve) => provider.close(resolve));
    }
  });
});
