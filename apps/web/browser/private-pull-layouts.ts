import { expect, type Page, type TestInfo } from "@playwright/test";
import { postId } from "../../local/src/post-id";
import { chooseOpenPlacement } from "./open-placement-menu";

export async function inspectPrivatePullLayouts(
  A: Page,
  info: TestInfo,
  origin: string,
  issueId: string,
  pullId: string,
  createNote: (input: {
    id: string;
    parentThreadId: string;
    visibility: "private";
    body: string;
  }) => Promise<{ id: string }>,
) {
  const diff = A.locator('[data-slot="data-diff"]');
  for (const width of [1424, 1014, 784]) {
    await A.setViewportSize({ width, height: 900 });
    await expect(diff).toBeVisible();
    await A.screenshot({
      path: info.outputPath("private-diff-" + width + ".png"),
    });
  }
  await A.setViewportSize({ width: 1424, height: 900 });
  await A.locator(".ws-top [data-slot=tab]").last().click({ button: "right" });
  await A.getByRole("menuitem", { name: "Move to floating tab" }).click();
  const floating = A.locator('[data-slot="floating-tab-dialog"]');
  await expect(floating.locator('[data-slot="data-diff"]')).toContainText(
    "Selected device row",
  );
  await A.screenshot({ path: info.outputPath("private-floating.png") });
  await floating.getByRole("button", { name: "Close", exact: true }).click();
  const note = await createNote({
    id: postId(),
    parentThreadId: issueId,
    visibility: "private",
    body:
      "[Review the private selection](" + origin + "/#/thread/" + pullId + ")",
  });
  await A.goto(origin + "/#/thread/" + note.id);
  await A.locator('a[data-thread-link="' + pullId + '"]')
    .first()
    .click({ button: "right" });
  await chooseOpenPlacement(A, "Drawer");
  const drawer = A.locator('[data-slot="drawer-tab"]');
  await expect(drawer.locator('[data-slot="data-diff"]')).toContainText(
    "Selected device row",
  );
  await A.screenshot({ path: info.outputPath("private-drawer.png") });
  await A.goto(origin + "/#/thread/" + pullId);
}
