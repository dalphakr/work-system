import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

const execute = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  return (await execute("git", args, { cwd, maxBuffer: 4 * 1024 * 1024 }))
    .stdout;
}

test("a linked project code file keeps its position and selection when switching tabs", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, author, origin, worktree }) => {
      const codeName = "code.ts";
      const otherName = "other.txt";
      const codePath = join(worktree, codeName);
      const opening = "export const origin = 'original physical file';\n";
      const branchOpening = "export const origin = 'other Git branch';\n";
      const editing = "export const origin = 'edited physical file';\n";
      const outside = "export const origin = 'external disk change';\n";
      const rest = Array.from(
        { length: 160 },
        (_, i) => `export const line${i} = "${`position${i} `.repeat(85)}";\n`,
      ).join("");
      await writeFile(codePath, opening + rest);
      await writeFile(
        join(worktree, otherName),
        "Second physical file\n".repeat(110) + "notes ".repeat(160),
      );
      await git(worktree, "add", "--", codeName, otherName);
      await git(worktree, "commit", "-m", "Add code viewer samples");
      const startBranch = (
        await git(worktree, "branch", "--show-current")
      ).trim();
      await git(worktree, "switch", "-c", "qa-viewer-other");
      await writeFile(codePath, branchOpening + rest);
      await git(worktree, "add", "--", codeName);
      await git(
        worktree,
        "commit",
        "-m",
        "Give the other branch its own content",
      );
      await git(worktree, "switch", startBranch);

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
        const tabs = page.locator(".ws-top .ws-tab");
        const otherTab = tabs.getByRole("button", {
          name: otherName,
          exact: true,
        });
        const tabButton = async (name: string) => {
          const horizontal = tabs.getByRole("button", { name, exact: true });
          if (await horizontal.isVisible()) return horizontal;
          await page.keyboard.press("Control+t");
          return page
            .locator('[data-tab-list="vertical"]')
            .getByRole("button", { name, exact: true });
        };
        const visible = page.locator('[data-slot="file-code"]:visible');
        const renderer = visible.locator("diffs-container [data-code]");
        const firstLine = renderer.locator('[data-content] > [data-line="1"]');
        const openTab = async (path: string) => {
          const item = tree.locator(`[data-tree-path="${path}"]`);
          await item.click({ button: "right" });
          await chooseOpenPlacement(page, "New tab");
        };
        await openTab(otherName);
        await expect(otherTab).toBeVisible();
        await openTab(codeName);
        await expect(firstLine).toContainText("original physical file");

        const pointer = await visible.boundingBox();
        if (!pointer) throw new Error("The linked code viewer did not open.");
        const position = async () => ({
          top: await visible.evaluate((el) => el.scrollTop),
          left: await renderer.evaluate((el) => el.scrollLeft),
        });
        // A horizontal-only gesture must survive tab changes independently.
        const pan = async (delta: number) => {
          await page.mouse.move(pointer.x + 220, pointer.y + 170);
          await page.mouse.wheel(delta, 0);
          await expect
            .poll(position)
            .toEqual({ top: 0, left: Math.max(0, delta) });
        };
        await pan(240);
        await (await tabButton(otherName)).click();
        await expect(firstLine).toContainText("Second physical file");
        await expect.poll(position).toEqual({ top: 0, left: 0 });
        await pan(390);
        for (const [name, left] of [
          [codeName, 240],
          [otherName, 390],
        ] as const) {
          await (await tabButton(name)).click();
          await expect.poll(position).toEqual({ top: 0, left });
          await pan(-left);
        }
        await (await tabButton(codeName)).click();
        await expect(firstLine).toContainText("original physical file");
        await expect.poll(position).toEqual({ top: 0, left: 0 });
        await page.mouse.move(pointer.x + 220, pointer.y + 170);
        await page.mouse.wheel(0, 550);
        await page.mouse.wheel(480, 0);
        await expect
          .poll(async () => (await position()).top)
          .toBeGreaterThan(100);
        await expect
          .poll(async () => (await position()).left)
          .toBeGreaterThan(100);
        const { x, y } = pointer;
        await page.mouse.move(x + 230, y + 181);
        await page.mouse.down();
        await page.mouse.move(x + 445, y + 181, { steps: 9 });
        await page.mouse.up();
        const selection = () =>
          page.evaluate(() => (getSelection()?.toString() ?? "").trim());
        await expect.poll(selection).toContain("position");
        const saved = { ...(await position()), selection: await selection() };
        await (await tabButton(otherName)).click();
        await expect(firstLine).toContainText("Second physical file");
        await expect.poll(position).toEqual({ top: 0, left: 0 });
        const otherRow = await firstLine.boundingBox();
        if (!otherRow) throw new Error("The text file did not open.");
        await page.mouse.move(otherRow.x + 4, otherRow.y + otherRow.height / 2);
        await page.mouse.down();
        await page.mouse.move(
          otherRow.x + 110,
          otherRow.y + otherRow.height / 2,
          { steps: 8 },
        );
        await page.mouse.up();
        await expect.poll(selection).toContain("Second");
        await (await tabButton(codeName)).click();
        await expect.soft
          .poll(position, { timeout: 2500 })
          .toEqual({ top: saved.top, left: saved.left });
        await expect.soft
          .poll(selection, { timeout: 2500 })
          .toBe(saved.selection);
        await info.attach("tab-round-trip.json", {
          body: JSON.stringify(
            {
              saved,
              restored: { ...(await position()), selection: await selection() },
            },
            null,
            2,
          ),
          contentType: "application/json",
        });
        await page.screenshot({ path: info.outputPath("restored-1424.png") });
        for (const width of [710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await (await tabButton(otherName)).click();
          await expect(firstLine).toContainText("Second physical file");
          await (await tabButton(codeName)).click();
          await expect.soft.poll(position, { timeout: 2500 }).toEqual({
            top: saved.top,
            left: saved.left,
          });
          await expect.soft
            .poll(selection, { timeout: 2500 })
            .toBe(saved.selection);
          await page.screenshot({
            path: info.outputPath(`restored-${width}.png`),
          });
        }
        await page.setViewportSize({ width: 1424, height: 900 });
        await (await tabButton(codeName)).click({ button: "right" });
        await page.getByRole("menuitem", { name: /^Reload/ }).click();
        await expect(firstLine).toContainText("original physical file");
        await expect.soft
          .poll(position, { timeout: 3000 })
          .toEqual({ top: saved.top, left: saved.left });
        await expect.soft
          .poll(selection, { timeout: 3000 })
          .toBe(saved.selection);

        // The built-in viewer is read-only. Write the real tracked file, then
        // use a separate process to simulate a different editor on disk.
        await writeFile(codePath, editing + rest);
        await expect(firstLine).toContainText("edited physical file");
        await expect.soft.poll(selection, { timeout: 2500 }).toBe("");
        await execute(process.execPath, [
          "-e",
          "const fs=require('node:fs');const [,p,a,b]=process.argv;fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace(a,b));",
          codePath,
          editing,
          outside,
        ]);
        await expect(firstLine).toContainText("external disk change");
        expect(await readFile(codePath, "utf8")).toBe(outside + rest);
        const diff = await git(worktree, "diff", "--", codeName);
        expect(diff).toContain(`-${opening.trimEnd()}`);
        expect(diff).toContain(`+${outside.trimEnd()}`);
        expect(await git(worktree, "show", `HEAD:${codeName}`)).toBe(
          opening + rest,
        );
        await info.attach("physical-working-copy.diff", {
          body: diff,
          contentType: "text/plain",
        });
        await git(
          worktree,
          "stash",
          "push",
          "-m",
          "Preserve the physical edits",
          "--",
          codeName,
        );
        await git(worktree, "switch", "qa-viewer-other");
        expect((await git(worktree, "branch", "--show-current")).trim()).toBe(
          "qa-viewer-other",
        );
        await expect(firstLine).toContainText("other Git branch");
        await (await tabButton(otherName)).click();
        await (await tabButton(codeName)).click();
        await expect(firstLine).toContainText("other Git branch");
        await expect.poll(selection).toBe("");
        await git(worktree, "switch", startBranch);
        await git(worktree, "stash", "pop");
        await expect(firstLine).toContainText("external disk change");
        expect(await git(worktree, "diff", "--", codeName)).toBe(diff);
      } finally {
        await context.close();
      }
    },
    { liveEvents: true, seedDeviceRows: false },
  );
});
