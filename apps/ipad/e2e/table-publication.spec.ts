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
import { type Scenario, test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "The Swift iPad host is required.");
const client = process.env.PAD_TEST_CLIENT;
const exact = (name: string) => ({ name, exact: true });
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", exact(name)).filter({ visible: true }).first();
const publishDialog = (page: Page) =>
  page.locator('[data-slot="make-public-dialog"]:visible').last();
async function capture(page: Page, name: string) {
  const output = process.env.PAD_TEST_OUTPUT;
  if (output)
    await page.screenshot({
      path: join(output, name + ".png"),
      animations: "disabled",
    });
}

async function reconnect(
  page: Page,
  confirm: Locator,
  attempts: string[],
  reopen: Locator,
  label: string,
) {
  await expect(confirm).toBeEnabled();
  await page.context().setOffline(true);
  await expect(confirm).toBeDisabled();
  await expect(publishDialog(page)).toContainText(
    "Reconnect and confirm again",
  );
  await capture(page, label + "-offline");
  await page.context().setOffline(false);
  // An account recheck can remount the frame. Reopen the preview only.
  await expect(confirm.or(reopen).first()).toBeVisible({ timeout: 14000 });
  if (!(await confirm.isVisible())) await reopen.tap();
  await expect(confirm).toBeEnabled({ timeout: 14000 });
  expect(attempts).toEqual([]);
  await capture(page, label + "-reconnected");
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
    await reconnect(
      page,
      confirm,
      calls,
      button(page, "Make public"),
      "thread",
    );
    await expect(all).toBeChecked();
    await expect(guest("thread.get", { threadId: root.id })).rejects.toThrow(
      /404/,
    );
    // Keep the first reopen on the wrong account as well. The host stays put.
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
      { times: 2 },
    );
    await confirm.tap();
    await expect(dialog).toContainText("signed-in account changed");
    await expect(confirm).toBeDisabled();
    const refresh = button(dialog, "Reopen");
    await capture(page, "thread-identity-changed");
    await refresh.tap();
    await expect(dialog).toContainText("switch back");
    await expect(confirm).toBeDisabled();
    expect(calls).toEqual([]);
    await refresh.tap();
    await expect(confirm).toBeEnabled();
    await expect(all).not.toBeChecked();
    await expect(guest("thread.get", { threadId: root.id })).rejects.toThrow(
      /404/,
    );
    expect(calls).toEqual([]);
    await capture(page, "thread-identity-reopened");
    await dialog.getByText(/Thread and all replies/).tap();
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

async function createPrivateReview(scenario: Scenario) {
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
  return { id, pullId };
}

test("private review is not submitted when connectivity returns", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  const calls = publicationCalls(page);
  try {
    const { owner } = scenario;
    const { id, pullId } = await createPrivateReview(scenario);
    await connect(page, scenario);
    await page.goto(host.origin + "/#/pull-request/" + pullId);
    await button(page, "Submit review").tap();
    const dialog = publishDialog(page);
    const confirm = button(dialog, "Submit review");
    await expect(dialog).toContainText("Request changes");
    await reconnect(
      page,
      confirm,
      calls,
      button(page, "Submit review"),
      "private-review",
    );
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

test("a private note and a versioned review keep different actions beneath the same pull request", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  const calls = publicationCalls(page);
  try {
    const { owner } = scenario;
    const { id, pullId } = await createPrivateReview(scenario);
    await connect(page, scenario);

    const note = c.createThread.output.parse(
      await owner(c.createThread.name, {
        channelId: (await owner(c.getThread.name, { threadId: pullId })).thread
          .channelId,
        parentThreadId: pullId,
        visibility: "private",
        body: "Keep the shipment window open.",
      }),
    );
    const dialog = publishDialog(page);
    await page.goto(host.origin + "/#/thread/" + note.id);
    await button(page, "Make public").tap();
    await expect(dialog).toContainText("Make this thread public?");
    const noteButton = button(dialog, "Make public");
    await expect(noteButton).toBeEnabled();
    await noteButton.tap();
    await expect(dialog).toBeHidden();
    await expect
      .poll(
        async () =>
          (await scenario.guest("thread.get", { threadId: note.id })).thread
            .isPrivate,
      )
      .toBe(false);
    await expect(
      scenario.guest("thread.get", { threadId: id }),
    ).rejects.toThrow(/404/);
    expect(calls).toEqual(["thread.publish"]);
    console.log(
      "Confirmed only the ordinary note; the private review was still absent from the peer.",
    );
    await page.goto(host.origin + "/#/thread/" + id);
    await button(page, "Make public").tap();
    await expect(dialog).toContainText("Submit this review?");
    await expect(dialog).toContainText("Request changes");
    const confirmation = button(dialog, "Submit review");
    await owner(privateReviewCommands.save.name, {
      id,
      pullId,
      body: "Updated after checkout",
      comments: [],
      expectedVersion: 1,
      expectedDataVersion: 1,
      verdict: "comment",
    });
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/projects.review.publishPrivate"),
    );
    await confirmation.tap();
    expect((await response).status()).toBe(409);
    await expect(
      scenario.guest("thread.get", { threadId: id }),
    ).rejects.toThrow(/404/);
    expect(
      (await owner(privateReviewCommands.get.name, { id, pullId })).body,
    ).toBe("Updated after checkout");
    expect(calls).toEqual(["thread.publish", "projects.review.publishPrivate"]);
    console.log(
      "An updated review rejected the earlier confirmation and retained the newer verdict.",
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
    await composer.locator('[contenteditable="true"]').first().tap();
    await page.getByRole("tab", exact("PR")).tap();
    await button(page, "Create pull request").tap();
    const form = page.locator("[data-tablet-form]:visible").last();
    const file = form.getByRole("checkbox", exact("README.md"));
    await expect(file).toBeVisible();
    if (!(await file.isChecked())) await file.tap();
    await form
      .getByLabel("Description", { exact: true })
      .fill("Update the campaign forecast for Seoul.");
    await expect(file).toBeChecked();
    const status = form.getByRole("combobox", exact("Pull request status"));
    await expect(status).toHaveCSS("height", "44px");
    await expect(form.locator("select + svg")).toBeVisible();
    await status.selectOption("ready");
    await expect(status).toHaveValue("ready");
    await capture(page, "pr-selection-ready");
    await page.context().setOffline(true);
    await expect(button(form, "Create pull request")).toBeDisabled();
    await expect(form.getByRole("alert")).toContainText("Offline");
    await expect(status).toHaveValue("ready");
    await page.context().setOffline(false);
    await expect(button(form, "Create pull request")).toBeEnabled();
    await expect(file).toBeChecked();
    await expect(status).toHaveValue("ready");
    await button(form, "Cancel").tap();
    expect(await read()).toBe(edited);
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
    await reconnect(page, confirm, calls, reopen, "private-pr");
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
    // Only the fixture's isolated GitHub adapter and disposable repository
    // participate. Confirm the pending reviewer before invoking the merge UI.
    const pullId = id;
    const opened = pullCommands.get.output.parse(
      await scenario.owner(pullCommands.change.name, {
        pullId,
        action: "ready",
      }),
    );
    expect(opened.headSha).toBe(after);
    projectFlow.github.externalReview(
      713,
      projectFlow.github.login("third"),
      "APPROVED",
      opened.number,
    );
    await scenario.owner(pullCommands.refresh.name, { pullId });
    await scenario.guest(pullCommands.review.name, {
      pullId,
      id: randomUUID(),
      headSha: after,
      verdict: "request_changes",
      body: "Please check the Seoul delivery dates.",
      comments: [],
    });
    const options = pullCommands.mergeOptions.output.parse(
      await scenario.owner(pullCommands.mergeOptions.name, { pullId }),
    );
    expect(options.requesters).toHaveLength(1);
    expect(options.mergeAllowed).toBe(true);
    await page.setViewportSize({ width: 834, height: 1150 });
    await page.goto(host.origin + "/#/pull-request/" + pullId);
    const merge = page
      .locator('[data-slot="merge-button"]:visible')
      .getByRole("button")
      .first();
    await expect(merge).toBeEnabled({ timeout: 15000 });
    const method = (await merge.textContent())?.trim();
    if (!method) throw Error("Missing merge method");
    const verdict = page
      .locator('[data-slot="reviewers"]:visible [title*="Changes requested"]')
      .first();
    await expect(verdict).toBeVisible();
    await expect(merge).toBeInViewport();
    await expect(
      page
        .getByText("Please check the Seoul delivery dates.", { exact: true })
        .first(),
    ).toBeVisible();
    await capture(page, "pr-requested");
    await merge.tap();
    const override = page.getByRole(
      "alertdialog",
      exact("Merge with changes requested?"),
    );
    const [requester] = options.requesters;
    if (!requester) throw Error("Missing review requester.");
    await expect(override).toContainText(requester.name);
    await button(override, method).tap();
    const readPull = async () =>
      pullCommands.get.output.parse(
        await scenario.owner(pullCommands.get.name, { pullId }),
      );
    await expect
      .poll(async () => (await readPull()).state, { timeout: 15000 })
      .toBe("merged");
    await expect(merge).toBeHidden();
    await expect(
      page.getByText("Merged", { exact: true }).first(),
    ).toBeVisible();
    await expect(verdict).toBeVisible();
    await page.setViewportSize({ width: 480, height: 790 });
    await expect(verdict).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(verdict).toBeVisible();
    await capture(page, "merged-history-narrow-dark");
    console.log(
      "The isolated merge required an override and kept the existing request for changes.",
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

test("an edit during confirmation cannot replace the private content the author reviewed", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  try {
    const { owner, guest, channelId } = scenario;
    const root = c.createThread.output.parse(
      await owner(c.createThread.name, {
        channelId,
        body: "Q2 forecast",
        visibility: "private",
      }),
    );
    const reply = c.createThread.output.parse(
      await owner(c.createThread.name, {
        parentThreadId: root.id,
        body: "Review the fees",
        visibility: "private",
      }),
    );
    const checkPrivate = async () => {
      for (const threadId of [root.id, reply.id]) {
        await expect(guest(c.getThread.name, { threadId })).rejects.toThrow(
          /404/,
        );
      }
    };
    await connect(page, scenario);
    await page.goto(host.origin + "/#/thread/" + root.id);
    await button(page, "Make public").tap();
    const dialog = publishDialog(page);
    await dialog.getByText(/Thread and all replies/).tap();
    const confirm = button(dialog, "Make public");
    // Same number of replies. Change the contents after the tap but before
    // the server receives it, as another signed-in device can do.
    await page.route(
      "**/api/commands/thread.publish",
      async (route) => {
        await owner(c.editThread.name, {
          threadId: reply.id,
          body: "Check the new private rate",
        });
        await route.continue();
      },
      { times: 1 },
    );
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/thread.publish"),
    );
    await confirm.tap();
    expect((await response).status()).toBe(409);
    await expect(dialog).toContainText("This thread changed.");
    await checkPrivate();
    await button(dialog, "Cancel").tap();
    await expect(dialog).toBeHidden();
    await button(page, "Make public").tap();
    await expect(dialog.getByRole("radio", exact("Thread only"))).toBeChecked();
    await confirm.tap();
    await expect(dialog).toBeHidden();
    expect(
      (await guest(c.getThread.name, { threadId: root.id })).thread.body,
    ).toBe(root.body);
    await expect(
      guest(c.getThread.name, { threadId: reply.id }),
    ).rejects.toThrow(/404/);
  } finally {
    await host.close();
  }
});

test("a draft private edit cannot be saved over a post published by another device", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  try {
    const { owner, guest, channelId } = scenario;
    const root = c.createThread.output.parse(
      await owner(c.createThread.name, {
        channelId,
        body: "Schedule for April",
        visibility: "private",
      }),
    );
    await connect(page, scenario);
    await page
      .locator('[data-slot="menu-list"]')
      .getByText("discussion", { exact: true })
      .first()
      .tap();
    const row = page
      .locator(
        `[data-conversation-channel]:visible [data-thread-row-focus="${root.id}"]`,
      )
      .first();
    await row.getByLabel(/More actions for/).tap();
    await page
      .locator("[data-ipad-thread-menu]")
      .getByRole("menuitem", { name: /^Edit/ })
      .tap();
    const edit = page.locator("[data-ipad-edit]");
    const draft = edit.locator(".ProseMirror");
    const proposed = "Private notes for later";
    await draft.fill(proposed);
    await owner(c.publishThread.name, {
      threadId: root.id,
      scope: "thread_only",
      includeWorkLogs: false,
    });
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/thread.update"),
    );
    await button(edit, "Save").tap();
    expect((await response).status()).toBe(409);
    await expect(edit).toContainText("This message changed.");
    await expect(draft).toHaveText(proposed);
    expect(
      (await guest(c.getThread.name, { threadId: root.id })).thread.body,
    ).toBe(root.body);
    await button(edit, "Cancel").tap();
  } finally {
    await host.close();
  }
});
