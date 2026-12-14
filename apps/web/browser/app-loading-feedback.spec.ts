import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { issueCommands } from "@work-system/protocol/projects";
import { selectedPath } from "../../../tests/e2e/project-flow/repository";
import { test } from "./home-project-fixture";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

test.use({ colorScheme: "light" });

test("file comparison exposes a failed prerequisite and retries that read", async ({
  page,
  workspaceURL,
  project,
  projectFlow: { repository },
}, info) => {
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(workspaceURL);
  await expect(
    page.getByRole("navigation", { name: "Home", exact: true }),
  ).toBeVisible();

  const base = await repository.ref("main");
  const address = encodeURIComponent(
    JSON.stringify({
      projectId: project.id,
      path: selectedPath,
      base,
      head: base,
    }),
  );
  // Open the same in-app address a comparison tab uses, from an already open
  // workspace so browser startup does not enter the interaction timing.
  await page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = "Open QA file comparison";
    link.style.cssText = "position:fixed;top:120px;left:250px;z-index:99999";
    document.body.append(link);
    link.addEventListener("click", () =>
      requestAnimationFrame(() => link.remove()),
    );
  }, `/#/fileCompare/${address}`);

  const failedResponse = gate();
  const retriedResponse = gate();
  const endpoint = "**/api/commands/projects.get";
  let requests = 0;
  await page.route(endpoint, async (route) => {
    const payload = route.request().postDataJSON();
    if (payload.projectId !== project.id) return route.continue();
    requests += 1;
    if (requests === 1) {
      await failedResponse.wait;
      await route.fulfill(failRead);
    } else {
      await retriedResponse.wait;
      await route.continue();
    }
  });

  await clickClock(page.getByRole("link", { name: "Open QA file comparison" }));
  const skeleton = page.locator('[data-slot="file-skeleton"]');
  const first = await expectVisibleAt(skeleton);
  const compared = page.locator('[data-slot="file-compare"]');
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  try {
    await expect(compared).toHaveCount(0);
    await captureWidths(page, info, "compare-loading");
    failedResponse.release();
    await expect(page.getByText("Couldn't load this file.")).toBeVisible();
    const failed = await expectVisibleAt(retry);
    await captureWidths(page, info, "compare-failed");
    await clickClock(retry);
    const retryFirst = await expectVisibleAt(skeleton);
    retriedResponse.release();
    const frameReady = await expectVisibleAt(compared);
    const markdownText = (side: "Before" | "After") =>
      compared
        .getByRole("region", { name: side, exact: true })
        .frameLocator("iframe")
        .frameLocator('iframe[title="Plugin content"]')
        .getByText("Release notes.", { exact: true });
    await expect(markdownText("Before")).toBeVisible();
    const complete = await expectVisibleAt(markdownText("After"));
    await expect(retry).toHaveCount(0);
    await captureWidths(page, info, "compare-recovered");
    console.log(
      JSON.stringify({
        flow: "compare",
        first,
        failed,
        retryFirst,
        frameReady,
        complete,
        requests,
      }),
    );
  } finally {
    failedResponse.release();
    retriedResponse.release();
  }
});

test("Issues shows paging progress, retains rows when it fails, and loads the next page on retry", async ({
  page,
  workspaceURL,
  project,
}, info) => {
  for (const title of ["First QA issue", "Second QA issue"]) {
    const response = await page.request.post(
      new URL(`/api/commands/${issueCommands.create.name}`, workspaceURL).href,
      {
        data: {
          id: randomUUID(),
          channelId: project.channelId,
          title,
          body: title,
          status: "todo",
        },
      },
    );
    expect(response.ok(), await response.text()).toBe(true);
  }

  const failure = gate();
  const nextPage = gate();
  let pageAttempts = 0;
  await page.route("**/api/commands/projects.issue.list", async (route) => {
    const input = route.request().postDataJSON();
    if (input.status !== "todo") return route.continue();
    if (input.cursor) {
      pageAttempts += 1;
      if (pageAttempts === 1) {
        await failure.wait;
        await route.fulfill(failRead);
        return;
      }
      await nextPage.wait;
    }
    // Use actual pages from the same command with a one-item page size.
    const result = await route.fetch({ postData: { ...input, limit: 1 } });
    await route.fulfill({ response: result });
  });
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(
    new URL(`/#/project-issues/${project.id}`, workspaceURL).href,
  );
  const issues = page.getByRole("group", { name: "Project issues" });
  const loadMore = issues.getByRole("button", { name: "Load more issues" });
  const titles = issues.getByText(/^(First|Second) QA issue$/);
  await expect(loadMore).toBeVisible();
  await expect(titles).toHaveCount(1);

  try {
    const loading = issues.getByRole("button", {
      name: "Loading more issues…",
    });
    await clickClock(loadMore);
    const first = await expectVisibleAt(loading);
    await expect(loading).toBeDisabled();
    await expect(titles).toHaveCount(1);
    await captureWidths(page, info, "issues-page-loading");
    failure.release();
    const retry = issues.getByRole("button", { name: "Try again" });
    const failed = await expectVisibleAt(retry);
    await expect(titles).toHaveCount(1);
    await clickClock(retry);
    const retryFirst = await expectVisibleAt(
      retry.and(page.locator('[aria-busy="true"]')),
    );
    await expect(retry).toBeDisabled();
    await expect(titles).toHaveCount(1);
    nextPage.release();
    await expect(titles).toHaveCount(2);
    const complete = await expectVisibleAt(titles.last());
    await expect(loadMore).toHaveCount(0);
    expect(pageAttempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "issues-page",
        first,
        failed,
        retryFirst,
        complete,
        pageAttempts,
      }),
    );
  } finally {
    failure.release();
    nextPage.release();
  }
});
