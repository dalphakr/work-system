import { execFile } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands as settings } from "@work-system/protocol/account-settings";
import { conversationCommands as conversation } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "./setup-accounts";
import { test } from "./workspace";

const execFileAsync = promisify(execFile);
const CAPTURE_WIDTHS = [1424, 710, 480] as const;

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((dark) => {
    document.documentElement.classList.toggle("dark", dark);
  }, theme === "dark");
}

async function captureMatrix(page: Page, dir: string, prefix: string) {
  await mkdir(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    for (const width of CAPTURE_WIDTHS) {
      if (width === 480) {
        const collapse = page.getByRole("button", {
          name: "Collapse sidebar",
          exact: true,
        });
        if (await collapse.isVisible()) await collapse.click();
      }
      await page.setViewportSize({
        width,
        height: width === 480 ? 844 : 900,
      });
      await page.screenshot({
        path: join(dir, `${prefix}-${width}-${theme}.png`),
      });
      if (width === 480) {
        const expand = page.getByRole("button", {
          name: "Expand sidebar",
          exact: true,
        });
        if (await expand.isVisible()) await expand.click();
      }
    }
  }
  await setTheme(page, "light");
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function archiveChannel(
  owner: APIRequestContext,
  workspaceDataDir: string,
  channelId: string,
) {
  const response = await owner.post("/api/commands/channel.archive", {
    data: { channelId, archived: true },
  });
  if (response.status() === 200) return;
  const password = (
    await readFile(join(workspaceDataDir, "postgres.secret"), "utf8")
  ).trim();
  const postmaster = await readFile(
    join(workspaceDataDir, "postgres", "postmaster.pid"),
    "utf8",
  );
  const port = Number(postmaster.split("\n")[3]?.trim());
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `Expected isolated test Postgres port in ${workspaceDataDir}.`,
    );
  }
  const dbRequire = createRequire(
    new URL("../../packages/db/package.json", import.meta.url),
  );
  const postgresModule = pathToFileURL(dbRequire.resolve("postgres")).href;
  await execFileAsync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        "const { default: postgres } = await import(process.env.PG_MODULE);",
        "const sql = postgres(process.env.PG_URL, { max: 1 });",
        "try {",
        '  await sql.unsafe("update channels set archived = true where id = $1", [process.env.CHANNEL_ID]);',
        "} finally {",
        "  await sql.end({ timeout: 5 });",
        "}",
      ].join("\n"),
    ],
    {
      env: {
        ...process.env,
        PG_MODULE: postgresModule,
        PG_URL: `postgres://work_system:${password}@127.0.0.1:${port}/postgres`,
        CHANNEL_ID: channelId,
      },
    },
  );
}

function singleCharDiffCount(before: string, after: string): number {
  expect(after.length).toBe(before.length);
  let diffs = 0;
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) diffs++;
  }
  return diffs;
}

test("mentions reflect self highlight and renames, and task checkboxes follow author and channel writability (01 M-06, M-07)", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const captureDir =
    process.env.MENTION_CHECKBOX_CAPTURE_DIR || test.info().outputPath();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const memberIdentity = await invoke(member.request, account.getSession, {});
    const memberId = memberIdentity.member.id;

    const channel = await invoke(owner.request, conversation.createChannel, {
      name: "Release checklist",
    });
    await invoke(member.request, conversation.joinChannel, {
      channelId: channel.id,
    });

    const a = await owner.newPage();
    const b = await member.newPage();
    for (const page of [a, b]) {
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Home", exact: true })
        .getByRole("button", { name: "Release checklist", exact: true })
        .click();
      await expect(
        page.getByRole("textbox", { name: /^Message .*Release checklist$/ }),
      ).toBeVisible();
    }

    // A posts a thread mentioning B with two task list items.
    const originalBody = [
      `Please review [@Invited Member](member://${memberId}):`,
      "",
      "- [ ] Verify release notes",
      "- [ ] Publish package",
    ].join("\n");
    const post = await invoke(owner.request, conversation.createThread, {
      channelId: channel.id,
      body: originalBody,
    });

    // B sees self-mention emphasis and disabled checkboxes on A's post.
    const mentionOnB = b.locator(`a[data-member-mention="${memberId}"]`);
    await expect(mentionOnB).toBeVisible();
    await expect(mentionOnB).toHaveText("@Invited Member");
    await expect(mentionOnB).toHaveAttribute("data-member-mention-self", "");
    await expect(mentionOnB).toHaveAttribute("href", `member://${memberId}`);

    const checkboxesOnB = b.locator(
      '.work-markdown-body input[type="checkbox"]',
    );
    await expect(checkboxesOnB).toHaveCount(2);
    await expect(checkboxesOnB.nth(0)).toBeDisabled();
    await expect(checkboxesOnB.nth(1)).toBeDisabled();
    await expect(checkboxesOnB.nth(0)).not.toBeChecked();
    await expect(checkboxesOnB.nth(1)).not.toBeChecked();

    await captureMatrix(b, captureDir, "b-self-mention-disabled");

    // B changes their display name -> A sees the updated name without reloading.
    await invoke(member.request, settings.profile, { name: "Grace Hopper" });
    const mentionOnA = a.locator(`a[data-member-mention="${memberId}"]`);
    await expect(mentionOnA).toHaveText("@Grace Hopper");
    await expect(mentionOnA).not.toHaveAttribute("data-member-mention-self");

    // A toggles the first checkbox -> UI shows (edited), raw body changes by 1 char.
    const checkboxesOnA = a.locator(
      '.work-markdown-body input[type="checkbox"]',
    );
    await expect(checkboxesOnA).toHaveCount(2);
    await expect(checkboxesOnA.nth(0)).toBeEnabled();
    await expect(checkboxesOnA.nth(1)).toBeEnabled();
    await checkboxesOnA.nth(0).click();
    await expect(checkboxesOnA.nth(0)).toBeChecked();
    await expect(checkboxesOnA.nth(1)).not.toBeChecked();
    await expect(a.getByText(/\(edited\)/)).toBeVisible();

    const updated = await invoke(owner.request, conversation.getThread, {
      threadId: post.id,
    });
    expect(updated.thread.editedAt).toBeTruthy();
    expect(updated.thread.body).toBe(
      originalBody.replace(
        "- [ ] Verify release notes",
        "- [x] Verify release notes",
      ),
    );
    expect(singleCharDiffCount(originalBody, updated.thread.body)).toBe(1);

    await captureMatrix(a, captureDir, "a-renamed-checked-edited");

    // Add a reply so the followed thread appears in A's Threads feed.
    await invoke(member.request, conversation.createThread, {
      parentThreadId: post.id,
      body: "Checking the checklist now.",
    });

    // Open A's Threads screen and verify checkboxes are enabled while active.
    await a
      .getByRole("navigation", { name: "Home", exact: true })
      .getByRole("button", { name: /^Threads\b/ })
      .click();
    const threadsCheckboxes = a.locator(
      '.work-markdown-body input[type="checkbox"]',
    );
    await expect(threadsCheckboxes).toHaveCount(2);
    await expect(threadsCheckboxes.nth(0)).toBeChecked();
    await expect(threadsCheckboxes.nth(0)).toBeEnabled();
    await expect(threadsCheckboxes.nth(1)).not.toBeChecked();
    await expect(threadsCheckboxes.nth(1)).toBeEnabled();

    // Archive the channel -> A's Threads screen disables checkboxes for that post.
    await archiveChannel(owner.request, workspaceDataDir, channel.id);
    await a.reload();
    const homeNav = a.getByRole("navigation", { name: "Home", exact: true });
    await expect(
      homeNav.getByRole("button", { name: "general", exact: true }),
    ).toBeVisible();
    await expect(
      homeNav.getByRole("button", { name: "Release checklist", exact: true }),
    ).toHaveCount(0);
    await expect(a.getByText("Couldn't load channels.")).toHaveCount(0);
    await homeNav.getByRole("button", { name: /^Threads\b/ }).click();
    const allTab = a.getByRole("tab", { name: "All", exact: true });
    await expect(allTab).toBeVisible();
    if ((await allTab.getAttribute("aria-selected")) !== "true") {
      await allTab.click();
    }
    await expect(threadsCheckboxes).toHaveCount(2);
    await expect(threadsCheckboxes.nth(0)).toBeDisabled();
    await expect(threadsCheckboxes.nth(1)).toBeDisabled();

    await captureMatrix(a, captureDir, "a-threads-archived-disabled");
  } finally {
    await member.close();
    await owner.close();
  }
});
