import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "./home-project-fixture";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { connectGithub } from "./project-pair";

async function browseProjects(page: Page) {
  const add = page.getByRole("button", { name: "Add project", exact: true });
  const browse = page.getByRole("button", {
    name: "Browse projects",
    exact: true,
  });
  await expect(add.or(browse).first()).toBeVisible();
  if (await add.isVisible()) {
    await add.click();
    await page.getByRole("menuitem", { name: "Browse projects" }).click();
  } else {
    await browse.click();
  }
  return page.getByRole("dialog", { name: "Browse projects" });
}

function joinWarning(page: Page) {
  return page.locator('[data-slot="toast"]').filter({
    hasText: "Couldn't join this project.",
  });
}

test("Browse projects marks the requested Join until it succeeds and recovers from rejection", async ({
  browser,
  page,
  project,
  projectFlow: { github },
  workspaceURL,
}, info) => {
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const fail = gate();
  const release = gate();
  try {
    await invoke(owner.request, managementCommands.update, {
      projectId: project.id,
      visibility: "public",
    });
    const invitation = await invoke(
      owner.request,
      accountCommands.createInvite,
      {
        email: "browse-join@example.test",
      },
    );
    if (!invitation.link) throw Error("Missing invitation");
    await invoke(member.request, accountCommands.acceptInvite, {
      token: new URL(invitation.link).pathname.split("/").at(-1),
      name: "Project visitor",
      password: randomUUID(),
    });
    await connectGithub(member.request, github, "reviewer");
    const visitor = await member.newPage();
    let requests = 0;
    await visitor.route(
      `**/api/commands/${managementCommands.join.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          projectId: project.id,
        });
        if (++requests === 1) {
          await fail.wait;
          await route.fulfill(failRead);
        } else {
          await release.wait;
          await route.continue();
        }
      },
    );
    await visitor.goto(workspaceURL);
    let dialog = await browseProjects(visitor);
    const join = () =>
      dialog.getByRole("button", { name: "Join Project flow", exact: true });
    const progress = () =>
      dialog.getByRole("button", { name: "Joining Project flow", exact: true });
    await clickClock(join());
    const first = await expectVisibleAt(progress());
    await expect(progress()).toBeDisabled();
    await expect(progress()).toHaveText("Joining project…");
    await expect(progress()).toHaveAttribute("aria-busy", "true");
    await expect(dialog.getByText("Joined", { exact: true })).toHaveCount(0);
    fail.release();
    const warning = joinWarning(visitor);
    const failed = await expectVisibleAt(warning);
    await expect(warning.locator('[data-slot="toast-title"]')).toHaveText(
      "Couldn't join this project.",
    );
    await expect(warning.locator('[data-slot="toast-icon"] svg')).toBeVisible();
    await expect(warning).not.toContainText("QA request failed.");
    await expect(join()).not.toHaveAttribute("aria-describedby");
    await expect(join()).toBeEnabled();
    await clickClock(join());
    const retryFirst = await expectVisibleAt(progress());
    await expect(warning).toHaveCount(0);
    await captureWidths(visitor, info, "browse-project-joining");
    await visitor.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    dialog = await browseProjects(visitor);
    await expect(progress()).toBeDisabled();
    expect(requests).toBe(2);
    const response = visitor.waitForResponse((response) =>
      response.url().endsWith(`/api/commands/${managementCommands.join.name}`),
    );
    release.release();
    expect((await response).status(), managementCommands.join.name).toBe(200);
    const complete = await expectVisibleAt(
      dialog.getByText("Joined", { exact: true }),
    );
    console.log(
      JSON.stringify({
        flow: "browse-project-join",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    release.release();
    await member.close();
    await owner.close();
  }
});

test("only the latest owner Join can show a transient warning when an earlier request finishes last", async ({
  page,
  project,
  workspaceURL,
}) => {
  const budget = {
    id: project.id,
    name: "Launch budget",
    identifier: "BUD",
    repository: "team/launch-budget",
    visibility: "private",
    role: null,
    archived: false,
    defaultChannelId: null,
    memberCount: 7,
  };
  const design = {
    ...budget,
    id: randomUUID(),
    name: "Design",
    identifier: "DES",
    visibility: "public",
    repository: "team/design",
    defaultChannelId: randomUUID(),
  };
  await page.route(
    `**/api/commands/${projectCommands.directory.name}`,
    (route) => route.fulfill({ json: { projects: [design, budget] } }),
  );
  const earlier = gate();
  const latest = gate();
  let requests = 0;
  await page.route(
    `**/api/commands/${managementCommands.join.name}`,
    async (route) => {
      const attempt = ++requests;
      if (attempt === 2) await earlier.wait;
      if (attempt === 3) await latest.wait;
      const code =
        attempt === 2 ? "github_unreachable" : "repository_write_required";
      await route.fulfill({
        status: attempt === 2 ? 502 : 403,
        json: { error: { code, message: "Provider details" } },
      });
    },
  );
  try {
    await page.goto(workspaceURL);
    const dialog = await browseProjects(page);
    const privateJoin = dialog.getByRole("button", {
      name: "Join Launch budget",
    });
    const publicJoin = dialog.getByRole("button", { name: "Join Design" });
    const warning = joinWarning(page);
    const reason = "You need write access to the GitHub repository.";
    const list = dialog.locator('[data-slot="browse-projects-list"]');
    const layout = () =>
      list.evaluate((el) => ({
        scroll: el.scrollTop,
        rows: Array.from(el.children, (row) => row.clientHeight),
      }));
    await expect(
      dialog.getByRole("button", { name: "Launch budget", exact: true }),
    ).toHaveCount(0);
    await expect(privateJoin).toBeEnabled();
    const before = await layout();
    await privateJoin.click();
    await expect(warning.locator('[data-slot="toast-title"]')).toHaveText(
      "Couldn't join this project.",
    );
    await expect(warning).toHaveAccessibleName("Couldn't join this project.");
    await expect(warning).toHaveAccessibleDescription(reason);
    await expect(
      warning.locator('[data-slot="toast-icon"] .lucide-triangle-alert'),
    ).toBeVisible();
    await expect(list.locator('[data-slot="field-error"]')).toHaveCount(0);
    await expect(privateJoin).not.toHaveAttribute("aria-describedby");
    expect(await layout()).toEqual(before);
    await publicJoin.click();
    await expect(
      dialog.getByRole("button", { name: "Joining Design" }),
    ).toBeDisabled();
    await expect(warning).toHaveCount(0);
    await privateJoin.click();
    await expect(
      dialog.getByRole("button", { name: "Joining Launch budget" }),
    ).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: "Joining Design" }),
    ).toBeDisabled();
    latest.release();
    await expect(warning).toHaveAccessibleDescription(reason);
    earlier.release();
    await expect(publicJoin).toBeEnabled();
    await expect(warning).toHaveCount(1);
    await expect(warning).toHaveAccessibleDescription(reason);
    // Base UI hides Close from the accessibility tree until hover or focus.
    await warning.locator('[data-slot="toast-close"]').click();
    await expect(warning).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").fill("team/design");
    await publicJoin.click();
    await page.mouse.move(1, 1);
    await expect(warning).toHaveAccessibleDescription(reason);
    await expect(warning).toHaveCount(0, { timeout: 8000 });
    await expect(dialog.getByRole("textbox")).toHaveValue("team/design");
    await expect(publicJoin).toBeEnabled();
    await publicJoin.click();
    await expect(warning).toHaveAccessibleName("Couldn't join this project.");
    await page.keyboard.press("F6");
    const close = warning.getByRole("button", { name: "Close toast" });
    await expect(close).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(warning).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(warning).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveValue("team/design");
    await expect(publicJoin).toBeEnabled();
    await publicJoin.click();
    await expect(warning).toBeVisible();
    await dialog.getByRole("tab", { name: "Archived" }).click();
    await expect(warning).toHaveCount(0);
    await dialog.getByRole("tab", { name: "Active" }).click();
    await expect(publicJoin).toBeEnabled();
    await expect(warning).toHaveCount(0);
  } finally {
    earlier.release();
    latest.release();
  }
});

test("Browse projects keeps the archived row in place until restore succeeds", async ({
  page,
  project,
  workspaceURL,
}) => {
  const archived = await page.request.post(
    `${workspaceURL}/api/commands/${managementCommands.archive.name}`,
    { data: { projectId: project.id, archived: true } },
  );
  expect(archived.status()).toBe(200);
  const release = gate();
  try {
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.route(
      `**/api/commands/${managementCommands.archive.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          projectId: project.id,
          archived: false,
        });
        await release.wait;
        await route.continue();
      },
    );
    await page.goto(workspaceURL);
    const dialog = await browseProjects(page);
    await dialog.getByRole("tab", { name: "Archived" }).click();
    await clickClock(
      dialog.getByRole("button", { name: "Unarchive", exact: true }),
    );
    const progress = dialog.getByRole("button", { name: "Unarchiving…" });
    const first = await expectVisibleAt(progress);
    await expect(progress).toBeDisabled();
    await expect(
      dialog.getByText("Project flow", { exact: true }),
    ).toBeVisible();
    release.release();
    const complete = await expectVisibleAt(
      dialog.getByText("No archived projects"),
    );
    await dialog.getByRole("tab", { name: "Active" }).click();
    await expect(
      dialog.getByText("Project flow", { exact: true }),
    ).toBeVisible();
    console.log(
      JSON.stringify({ flow: "browse-project-restore", first, complete }),
    );
  } finally {
    release.release();
  }
});
