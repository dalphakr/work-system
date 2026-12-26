import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "../../../packages/db/src/schema/projects.ts";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

const files = (page: Page) =>
  page.getByRole("navigation", { name: "Project files", exact: true });
const issueMenu = (page: Page) =>
  page.getByRole("dialog", { name: "Change current issue" });
const projectMenu = (page: Page) =>
  page.getByRole("dialog", { name: "Projects", exact: true });

async function openFiles(page: Page, origin: string) {
  await page.goto(origin);
  await page
    .getByRole("button", { name: "Project Files", exact: true })
    .click();
  await expect(
    files(page).getByRole("button", { name: "Project: Flow" }),
  ).toBeVisible();
}

test("Project Files cancels a dirty switch, returns to main and restores FLOW-001 on re-selection", async ({
  browser,
}, info) => {
  test.setTimeout(90_000);
  await withMixedFixture(
    async ({
      a,
      author,
      origin,
      worktree,
      selectedPath,
      excludedPath,
      originalFile,
      projectId,
    }) => {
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
        const switches: string[] = [];
        page.on("request", (request) => {
          const command = request.url().split("/").at(-1);
          if (
            request.method() === "POST" &&
            (command === "local.setCurrentIssue" ||
              command === "local.clearCurrentIssue")
          ) {
            switches.push(command);
          }
        });
        const shot = (name: string) =>
          page.screenshot({
            path: info.outputPath(`files-${name}.png`),
            animations: "disabled",
          });
        const checkout = async () =>
          (await git(worktree, "branch", "--show-current")).trim();
        const paths = [selectedPath, excludedPath];
        const contents = () =>
          Promise.all(
            paths.map((path) => readFile(join(worktree, path), "utf8")),
          );
        const edited = await contents();
        const original = await Promise.all(paths.map(originalFile));
        expect(edited).not.toEqual(original);
        await openFiles(page, origin);
        const source = files(page).locator(
          '[data-slot="project-files-source"]',
        );
        const issue = source.getByRole("button", {
          name: "Current issue: FLOW-001",
        });
        const main = source.getByRole("button", { name: "Branch: main" });
        const menu = issueMenu(page);
        const checkedIssue = menu.getByRole("option", { name: /FLOW-001/ });
        const mainOption = menu.getByRole("option", {
          name: "main",
          exact: true,
        });
        const filter = files(page).getByPlaceholder("Filter files");
        const modified = files(page)
          .getByRole("tree")
          .getByText("M", { exact: true });
        await expect(issue).toBeEnabled();
        await expect(modified).toHaveCount(2);
        expect(await checkout()).toBe("flow-001");
        await expect(issue).toHaveText("FLOW-001");
        // Ellipsized text still matches toHaveText, even when only the prefix is clipped.
        const fits = await issue.evaluate(async (button) => {
          await document.fonts.ready;
          return [button, ...button.querySelectorAll("span")].every(
            (part) => part.scrollWidth <= part.clientWidth,
          );
        });
        expect(fits, "FLOW-001 should be fully visible before hover").toBe(
          true,
        );
        await shot("selected");
        const listed = page.waitForResponse(
          (r) =>
            r.url().endsWith("/projects.issue.list") &&
            r.request().method() === "POST" &&
            r.request().postDataJSON().projectId === projectId,
        );
        await issue.click();
        expect((await listed).request().postDataJSON()).toMatchObject({
          open: true,
          order: "recent",
          projectId,
        });
        await expect(checkedIssue).toHaveAttribute("data-checked", "true");
        await expect(
          menu.getByRole("option", { name: "Open issues" }),
        ).toBeVisible();
        await shot("issue-menu");
        await checkedIssue.click();
        await expect(menu).toBeHidden();
        await expect(
          page.locator('[data-slot="switch-branch-dialog"]'),
        ).toHaveCount(0);
        await filter.fill(excludedPath);
        await expect(modified).toHaveCount(1);
        const dialog = page.getByRole("dialog", {
          name: "Switch to main?",
          exact: true,
        });
        const chooseMain = async () => {
          await issue.click();
          await mainOption.click();
          await expect(menu).toBeHidden();
          await expect(dialog).toBeVisible();
          await expect(
            dialog.getByRole("radio", { name: "Leave my changes on flow-001" }),
          ).toBeChecked();
          for (const path of paths)
            await expect(dialog.getByText(path, { exact: true })).toBeVisible();
        };
        await chooseMain();
        await shot("dirty-main");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(dialog).toBeHidden();
        await expect(issue).toBeEnabled();
        await expect(filter).toHaveValue(excludedPath);
        expect(await checkout()).toBe("flow-001");
        expect(await contents()).toEqual(edited);
        expect(switches).toEqual([]);
        await chooseMain();
        await dialog
          .getByRole("button", { name: "Switch", exact: true })
          .click();
        await expect(dialog).toBeHidden();
        await expect(main).toBeEnabled();
        expect(await checkout()).toBe("main");
        expect(await contents()).toEqual(original);
        await expect(modified).toHaveCount(0);
        await expect(filter).toHaveValue(excludedPath);
        await filter.clear();
        await filter.blur();
        await expect(files(page).getByRole("treeitem")).toHaveCount(
          paths.length,
        );
        await shot("main");
        await main.press("Enter");
        await expect(mainOption).toHaveAttribute("data-checked", "true");
        await mainOption.click();
        await expect(menu).toBeHidden();
        await main.press("Enter");
        const search = menu.getByPlaceholder("Search issues");
        await search.fill("FLOW-001");
        await expect(checkedIssue).toBeVisible();
        await expect(mainOption).toHaveCount(0);
        await search.press("Enter");
        await expect(menu).toBeHidden();
        await expect(issue).toBeEnabled();
        await expect(modified).toHaveCount(2);
        expect(await checkout()).toBe("flow-001");
        expect(await contents()).toEqual(edited);
        expect(switches).toEqual([
          "local.clearCurrentIssue",
          "local.setCurrentIssue",
        ]);
        await shot("restored");
        await issue.press("Enter");
        await expect(search).toBeFocused();
        await search.press("Escape");
        await expect(issue).toBeFocused();
      } finally {
        await context.close();
      }
    },
    { seedDeviceRows: false, liveEvents: true },
  );
});

test("Project Files searches and switches linked projects and opens the selected project's settings", async ({
  browser,
}, info) => {
  test.setTimeout(90_000);
  await withMixedFixture(
    async ({
      a,
      author,
      origin,
      worktree,
      db,
      rdb,
      fileConflictRepository,
    }) => {
      // Give the isolated fixture a second registered project and a distinct local tree.
      const projectId = randomUUID();
      const repository = "project-flow/notes";
      const path = join(dirname(worktree), "notes");
      const name = "Growth marketing and lifecycle campaigns 2027";
      await db.insert(projects).values({
        id: projectId,
        workspaceId: rdb,
        name,
        identifier: "GROWTH",
        visibility: "private",
        repository,
        repositoryId: "704",
        defaultBranch: "main",
      });
      await db
        .insert(projectMembers)
        .values({ projectId, userId: a.id, role: "owner" });
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: a.id,
        login: "flow-author",
        state: "granted",
      });
      await git(worktree, "clone", fileConflictRepository.repo.bare, path);
      await git(
        path,
        "remote",
        "set-url",
        "origin",
        `git@github.com:${repository}.git`,
      );
      await writeFile(join(path, "campaign.md"), "Campaign brief\n");
      const grant = await author.runtime.parent({ type: "folder", path });
      await author.runtime.command("local.connectFolder", {
        ...grant,
        projectId,
        repository,
        defaultBranch: "main",
        method: "existing",
      });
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
        await openFiles(page, origin);
        const panel = files(page);
        const flow = panel.getByRole("button", { name: "Project: Flow" });
        const growth = panel.getByRole("button", { name: `Project: ${name}` });
        const current = panel.getByRole("button", {
          name: "Current issue: FLOW-001",
        });
        const campaign = panel.locator('[data-tree-path="campaign.md"]');
        await expect(current).toBeVisible();
        await flow.click();
        const menu = projectMenu(page);
        const row = menu.getByRole("option", { name: /GROWTH/ });
        await expect(row).toContainText("Local · main");
        await expect(
          menu.getByRole("option", { name: /FLOW/ }),
        ).toHaveAttribute("data-checked", "true");
        await expect(
          menu.getByRole("option", { name: "Change folder…" }),
        ).toBeVisible();
        await page.screenshot({
          path: info.outputPath("files-project-menu.png"),
          animations: "disabled",
        });
        await menu.getByPlaceholder("Search projects").fill("growth");
        await expect(menu.getByRole("option", { name: /FLOW/ })).toHaveCount(0);
        await row.click();
        await expect(growth).toBeVisible();
        await expect(campaign).toBeVisible();
        await expect(
          panel.getByRole("button", { name: "Branch: main" }),
        ).toBeEnabled();
        await expect(current).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath("files-long-project.png"),
          animations: "disabled",
        });
        await growth.click();
        await menu.getByRole("option", { name: /FLOW/ }).click();
        await expect(current).toBeVisible();
        await expect(campaign).toHaveCount(0);
        await panel.getByRole("button", { name: "Project settings" }).click();
        await expect(
          page.locator('[data-slot="project-settings-screen"]'),
        ).toContainText("Flow");
      } finally {
        await context.close();
      }
    },
    { seedDeviceRows: false, liveEvents: true },
  );
});
