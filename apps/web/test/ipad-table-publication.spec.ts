import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  issueCommands,
  privateReviewCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { connect, tablet } from "../../ipad/e2e/host";
import { test } from "../../mobile/e2e/samples";

test.skip(!process.env.PAD_TEST_HOST, "The Swift iPad host is required.");
const client = process.env.PAD_TEST_CLIENT;
const exact = (name: string) => ({ name, exact: true });
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", exact(name)).filter({ visible: true }).first();
const publishDialog = (page: Page) =>
  page.locator('[data-slot="make-public-dialog"]:visible').last();
async function reconnect(
  page: Page,
  confirm: Locator,
  attempts: string[],
  reopen: Locator,
) {
  await expect(confirm).toBeEnabled();
  await page.context().setOffline(true);
  await expect(confirm).toBeDisabled();
  await expect(publishDialog(page)).toContainText(
    "Reconnect and confirm again",
  );
  await page.context().setOffline(false);
  // An account recheck can remount the frame. Reopen the preview only.
  await expect(confirm.or(reopen).first()).toBeVisible({ timeout: 14000 });
  if (!(await confirm.isVisible())) await reopen.tap();
  await expect(confirm).toBeEnabled({ timeout: 14000 });
  expect(attempts).toEqual([]);
}
function publicationCalls(page: Page) {
  page.setDefaultTimeout(9000);
  const posts: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (
      path.endsWith("/thread.publish") ||
      path.endsWith("/projects.review.publishPrivate")
    )
      posts.push(path.split("/").at(-1) ?? "");
  });
  return posts;
}

test("private thread keeps reply selection, rejects stale identity, then requires another confirmation", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  const calls = publicationCalls(page);
  try {
    const { channelId, owner, guest } = scenario;
    const root = c.createThread.output.parse(
      await owner(c.createThread.name, {
        id: randomUUID(),
        channelId,
        body: "Review the launch date",
        visibility: "private",
      }),
    );
    const reply = c.createThread.output.parse(
      await owner(c.createThread.name, {
        id: randomUUID(),
        channelId,
        parentThreadId: root.id,
        body: "Hold for Friday",
        visibility: "private",
      }),
    );
    await connect(page, scenario);
    await page.goto(host.origin + "/#/thread/" + root.id);
    await button(page, "Make public").tap();
    const dialog = publishDialog(page);
    const confirm = button(dialog, "Make public");
    const all = dialog.getByRole("radio", { name: /Thread and all replies/ });
    await dialog.getByText(/Thread and all replies/).tap();
    await expect(all).toBeChecked();
    await reconnect(page, confirm, calls, button(page, "Make public"));
    await expect(all).toBeChecked();
    await expect(guest("thread.get", { threadId: root.id })).rejects.toThrow(
      /404/,
    );
    // Return a different member on the preflight only. The host session stays put.
    await page.route(
      "**/api/commands/me.get",
      async (route) => {
        const response = await route.fetch();
        const identity = await response.json();
        await route.fulfill({
          response,
          json: {
            ...identity,
            member: { ...identity.member, id: scenario.peerId },
          },
        });
      },
      { times: 1 },
    );
    await confirm.tap();
    await expect(dialog).toContainText("signed-in account changed");
    expect(calls).toEqual([]);
    await expect(all).toBeChecked();
    await confirm.tap();
    await expect(dialog).toBeHidden();
    await expect
      .poll(
        async () =>
          (await guest("thread.get", { threadId: reply.id })).thread.isPrivate,
      )
      .toBe(false);
    expect(calls).toEqual(["thread.publish"]);
    console.log(
      "Thread and reply stayed private across reconnect and member mismatch. One fresh confirmation published both.",
    );
  } finally {
    await host.close();
  }
});

test("private review is not submitted when connectivity returns", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  const calls = publicationCalls(page);
  try {
    const { threadId, owner } = scenario;
    await scenario.linkOnEdit("data", "open");
    await owner("projects.issue.update", { threadId, priority: "medium" });
    const { dataPull } = pullCommands.list.output.parse(
      await owner(pullCommands.list.name, {
        issueId: threadId,
        includeDataPull: true,
      }),
    );
    if (!dataPull) throw Error("Expected the fixture's data request");
    const id = randomUUID(),
      pullId = dataPull.threadId;
    await owner(privateReviewCommands.save.name, {
      id,
      pullId,
      body: "Recheck the order",
      comments: [],
      expectedVersion: 0,
      expectedDataVersion: 1,
      verdict: "request_changes",
    });
    await connect(page, scenario);
    await page.goto(host.origin + "/#/pull-request/" + pullId);
    await button(page, "Submit review").tap();
    const dialog = publishDialog(page);
    const confirm = button(dialog, "Submit review");
    await expect(dialog).toContainText("Request changes");
    await reconnect(page, confirm, calls, button(page, "Submit review"));
    expect(
      await owner(privateReviewCommands.get.name, { id, pullId }),
    ).toMatchObject({ version: 1, verdict: "request_changes" });
    await confirm.tap();
    await expect(dialog).toBeHidden();
    expect(calls).toEqual(["projects.review.publishPrivate"]);
    await expect
      .poll(
        async () =>
          (await scenario.guest("thread.get", { threadId: id })).thread
            .isPrivate,
      )
      .toBe(false);
    console.log(
      "The review remained private until the second tap. The other member then read the submitted review.",
    );
  } finally {
    await host.close();
  }
});

async function clone(page: Page) {
  await page
    .locator('button[data-app-id="project-files"]:visible')
    .first()
    .tap();
  await button(
    page.getByRole("navigation", { name: "Project actions" }),
    "Git",
  ).tap();
  await button(page, "Link local folder…").tap();
  const dialog = page.getByRole("dialog", {
    name: "Link a local folder for Dashboard",
  });
  await button(dialog, "Link folder").tap();
  await expect(button(page, "Switch branch, main")).toBeVisible({
    timeout: 20000,
  });
}
test("Issue shortcut brings dirty files, composer leaves them and returning restores them", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare, client);
  page.setDefaultTimeout(10000);
  const root = join(host.work, "Documents", "fixture");
  const head = async () =>
    (await readFile(join(root, ".git", "HEAD"), "utf8")).trim();
  const read = () => readFile(join(root, "README.md"), "utf8");
  const dialog = page.locator('[data-slot="switch-branch-dialog"]');
  try {
    await connect(page, scenario);
    await clone(page);
    const original = await read();
    const edited = original + "\nKeep the campaign forecast.\n";
    await writeFile(join(root, "README.md"), edited);
    await page.goto(host.origin + "/#/thread/" + scenario.threadId);
    const issue = issueCommands.get.output.parse(
      await scenario.owner(issueCommands.get.name, {
        threadId: scenario.threadId,
      }),
    );
    const shortcut = button(page, "Edit issue");
    await expect(shortcut).toBeVisible();
    await shortcut.press("c");
    await expect(dialog).toContainText("README.md");
    await expect(
      dialog.getByRole("radio", { name: /Bring my changes/ }),
    ).toBeChecked();
    await button(dialog, "Switch").tap();
    await expect(dialog).not.toBeVisible({ timeout: 17000 });
    const updated = issueCommands.get.output.parse(
      await scenario.owner(issueCommands.get.name, {
        threadId: scenario.threadId,
      }),
    );
    if (!updated.branch) throw Error("No branch was assigned");
    await expect.poll(head).toBe("ref: refs/heads/" + updated.branch);
    expect(await read()).toBe(edited);
    const composer = page.locator('[data-slot="composer"]:visible').last();
    const current = composer.locator(
      '[data-slot="composer-current-issue-area"]',
    );
    await composer.locator('[contenteditable="true"]').first().tap();
    await button(current, issue.identifier).tap();
    await page.getByRole("menuitem", exact("Clear current issue")).tap();
    await expect(
      dialog.getByRole("radio", { name: /Leave my changes/ }),
    ).toBeChecked();
    await button(dialog, "Switch").tap();
    await expect.poll(head).toBe("ref: refs/heads/main");
    expect(await read()).toBe(original);
    await composer.locator('[contenteditable="true"]').first().tap();
    await button(current, "main").tap();
    await page
      .getByRole(
        "menuitem",
        exact("Set " + issue.identifier + " as current issue"),
      )
      .tap();
    await expect
      .poll(head, { timeout: 15000 })
      .toBe("ref: refs/heads/" + updated.branch);
    expect(await read()).toBe(edited);
    console.log(
      "The issue shortcut brought the edit, Clear left it on the issue branch, and Set restored the exact file.",
    );
  } finally {
    await host.close();
  }
});

test("private PR pauses after prepare and reconnect never pushes it", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const { repository } = projectFlow;
  const host = await tablet(page, repository.bare, client);
  const calls = publicationCalls(page);
  const root = join(host.work, "Documents", "fixture");
  let reservations = 0;
  const pushes: string[] = [];
  try {
    await connect(page, scenario);
    await clone(page);
    await page.goto(host.origin + "/#/thread/" + scenario.threadId);
    const issue = issueCommands.get.output.parse(
      await scenario.owner(issueCommands.get.name, {
        threadId: scenario.threadId,
      }),
    );
    await button(page, "Edit issue").press("c");
    await expect
      .poll(async () => readFile(join(root, ".git", "HEAD"), "utf8"), {
        timeout: 16000,
      })
      .toContain(issue.identifier.toLowerCase());
    const { branch } = issueCommands.get.output.parse(
      await scenario.owner(issueCommands.get.name, {
        threadId: scenario.threadId,
      }),
    );
    if (!branch) throw Error("Expected the issue branch");
    const before = await repository.ref(branch);
    const path = "README.md",
      id = randomUUID();
    await writeFile(join(root, path), "# Check the campaign schedule\n");
    await scenario.owner(pullCommands.createPrivate.name, {
      id,
      branch,
      issueId: scenario.threadId,
      draft: true,
      paths: [path],
      body: "Check the campaign schedule",
    });
    await page.goto(host.origin + "/#/thread/" + id);
    const reopen = button(page, "Make public");
    await reopen.tap();
    const dialog = publishDialog(page);
    const confirm = button(dialog, "Create pull request");
    await expect(dialog).toContainText(branch);
    await expect(dialog).toContainText("1 file");
    page.on("request", (req) => {
      if (new URL(req.url()).pathname !== "/__ipad/git") return;
      const operation = req.postDataJSON();
      if (operation.service === "git-receive-pack")
        pushes.push(operation.method);
    });
    await page.route("**/__ipad/runtime", async (route) => {
      const operation = route.request().postDataJSON();
      if (operation.name !== "projects.pull.reservePrivatePublication")
        return route.continue();
      reservations++;
      if (reservations !== 2) return route.continue();
      // The private commit is already recorded locally. Lose connectivity
      // while the second reservation is pending, before receive-pack.
      await page.context().setOffline(true);
      await route.abort("internetdisconnected").catch(() => {});
    });
    await reconnect(page, confirm, calls, reopen);
    expect(reservations).toBe(0);
    expect(pushes).toEqual([]);
    await confirm.tap();
    await expect.poll(() => reservations, { timeout: 15000 }).toBe(2);
    await expect(confirm).toBeDisabled();
    await page.context().setOffline(false);
    await expect(confirm.or(reopen).first()).toBeVisible({ timeout: 14000 });
    if (!(await confirm.isVisible())) await reopen.tap();
    await expect(confirm).toBeEnabled();
    await expect(dialog).toContainText("1 file");
    await expect(
      scenario.guest("thread.get", { threadId: id }),
    ).rejects.toThrow(/404/);
    expect(await repository.ref(branch)).toBe(before);
    expect(calls).toEqual([]);
    expect(pushes).toEqual([]);
    await confirm.tap();
    await expect
      .poll(() => calls, { timeout: 17000 })
      .toEqual(["thread.publish"]);
    await expect(dialog).toBeHidden({ timeout: 14000 });
    expect(pushes.filter((m) => m === "POST")).toHaveLength(1);
    const after = await repository.ref(branch);
    expect(after).not.toBe(before);
    expect(await repository.changedPaths(before, after)).toEqual([path]);
    expect(
      (await scenario.guest("thread.get", { threadId: id })).thread.isPrivate,
    ).toBe(false);
    console.log(
      "Offline before confirmation: no reservation. Disconnected after prepare: no push and no public post. Explicit confirmation pushed README.md once and published the draft.",
    );
  } catch (error) {
    console.log(
      "Reservations, Git transport methods, publication commands",
      reservations,
      pushes,
      calls,
    );
    if (!page.isClosed())
      console.log(
        (
          await publishDialog(page)
            .textContent({ timeout: 500 })
            .catch(() => "")
        )?.slice(0, 470),
      );
    throw error;
  } finally {
    await host.close();
  }
});
