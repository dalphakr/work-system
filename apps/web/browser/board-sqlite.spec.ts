// 07 completion 22: a Board file keeps its SQLite database in the working copy.
// Real command HTTP, isolated GitHub transport over a bare repository, and three
// members: A and B with linked folders, C with a device but no linked folder.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  type Frame,
  type Locator,
  type Page,
  type TestInfo,
  test,
} from "@playwright/test";
import { pullCommands } from "@work-system/protocol/projects";
import { repositoryName } from "../../../tests/e2e/project-flow/repository.ts";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { mockPluginDirectory } from "./plugin-install";

const boardSource = new URL(
  "../../local/skills/work-system-plugin/examples/board/",
  import.meta.url,
);
const fileTitle = "출시.board";
const boardPath = "docs/출시.board/board.db";

function sqlite(database: string, sql: string) {
  return execFileSync("sqlite3", ["-readonly", database, sql], {
    encoding: "utf8",
  }).trim();
}

function status(root: string) {
  return execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "core.quotePath=false",
      "status",
      "--short",
      "--untracked-files=all",
    ],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
}

// The guest document of an open File view, to send bridge requests as the
// plugin screen does.
async function guestFrame(page: Page, title: string): Promise<Frame> {
  const outer = await page
    .locator('iframe[title="' + title + '"]')
    .first()
    .elementHandle();
  const host = await outer?.contentFrame();
  const inner = await host
    ?.locator('iframe[title="Plugin content"]')
    .elementHandle();
  const frame = await inner?.contentFrame();
  if (!frame) throw Error("Missing the Board guest frame");
  return frame;
}

// Light captures at 1424, 710 and a 480 tab (784 window) for 07 CF-15.
async function captureWidths(
  page: Page,
  info: TestInfo,
  name: string,
  settle?: () => Promise<void>,
) {
  for (const width of [1424, 710, 784]) {
    await page.setViewportSize({ width, height: 900 });
    await settle?.();
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1424, height: 900 });
}

// 07 PK-09 and PW-02: a Preview's viewport follows the height the Board
// screen reports, so the counts are never cut off inside the diff.
async function expectPreviewFits(preview: Locator) {
  const viewport = preview.locator(
    '[data-slot="file-change-preview-viewport"]',
  );
  const guest = viewport
    .frameLocator("iframe")
    .first()
    .frameLocator('iframe[title="Plugin content"]');
  await expect(guest.getByRole("listitem")).toHaveText([
    "Todo2",
    "Doing0",
    "Done0",
  ]);
  await expect
    .poll(async () => {
      const inner = await viewport.evaluate(
        (element) => (element as HTMLElement).clientHeight,
      );
      const content = await guest.locator("main").boundingBox();
      return content ? Math.abs(inner - Math.ceil(content.height)) : Infinity;
    })
    .toBeLessThanOrEqual(1);
}

async function bridge(frame: Frame, method: string, params: unknown) {
  return frame.evaluate(
    async ({ method, params }) => {
      const request = (
        globalThis as unknown as {
          boardBridge: {
            request(method: string, params: unknown): Promise<unknown>;
          };
        }
      ).boardBridge.request;
      try {
        return { result: await request(method, params) };
      } catch (error) {
        const failure = error as { message?: string; code?: unknown };
        return { message: failure.message, code: failure.code };
      }
    },
    { method, params },
  );
}

test("07 completion 22: a Board keeps board.db in the working copy through the File view, the device tool and the PR", async ({
  browser,
}, info) => {
  test.setTimeout(300_000);
  await withMixedFixture(
    async ({
      a,
      b,
      db,
      origin,
      author,
      reader,
      branch,
      worktree,
      projectId,
      selectedPath,
      excludedPath,
      addProjectMember,
      createDevice,
    }) => {
      const scratch = await mkdtemp(join(tmpdir(), "board flow "));
      const contexts = [];
      try {
        // Project A's default branch has plugins/board and a docs folder. The
        // Issue branch starts from it with a clean working copy.
        await git(worktree, "restore", "--", selectedPath, excludedPath);
        const mainCopy = join(scratch, "main copy");
        await git(worktree, "worktree", "add", mainCopy, "main");
        await cp(boardSource, join(mainCopy, "plugins/board"), {
          recursive: true,
        });
        await mkdir(join(mainCopy, "docs"), { recursive: true });
        await writeFile(join(mainCopy, "docs/README.md"), "Docs\n");
        await git(mainCopy, "add", "--", "plugins", "docs");
        await git(mainCopy, "commit", "-q", "-m", "Add the Board plugin");
        await git(mainCopy, "push", "-q", "origin", "main");
        await git(worktree, "worktree", "remove", "--force", mainCopy);
        await git(worktree, "merge", "-q", "--ff-only", "main");
        await git(worktree, "push", "-q", "origin", "flow-001");
        expect(status(worktree)).toEqual([]);
        const exclude = join(worktree, ".git/info/exclude");
        const outsideBlock = (text: string) =>
          text.replace(
            /# work-system:sqlite-sidecars:start[\s\S]*?# work-system:sqlite-sidecars:end\n?/,
            "",
          );
        const excludeBefore = outsideBlock(
          await readFile(exclude, "utf8").catch(() => ""),
        );

        // B links a clone that only has the default branch; C links nothing.
        const bRoot = join(scratch, "b working tree");
        execFileSync("git", [
          "clone",
          "-q",
          "--branch",
          "flow-001",
          process.env.WORK_SYSTEM_E2E_BARE_REPO ?? "",
          bRoot,
        ]);
        await git(
          bRoot,
          "remote",
          "set-url",
          "origin",
          "git@github.com:" + repositoryName + ".git",
        );
        await reader.connectRepository(bRoot, repositoryName, "flow-001");
        const c = await addProjectMember("Observer");
        const cDevice = await createDevice(c, branch);

        const newContext = async () => {
          const context = await browser.newContext({
            viewport: { width: 1424, height: 900 },
          });
          contexts.push(context);
          await context.addInitScript(() => {
            let file: string | undefined;
            let updates = 0;
            Reflect.set(window, "boardEvents", () => ({ file, updates }));
            window.addEventListener("message", (event) => {
              if (
                event.source !== window.parent ||
                event.data?.jsonrpc !== "2.0"
              )
                return;
              const { method, params } = event.data;
              if (method === "ui/notifications/tool-input") {
                const uri: unknown = params?.arguments?.file?.resourceUri;
                if (typeof uri === "string") file = uri;
              }
              if (
                method === "notifications/resources/updated" &&
                file &&
                params?.uri === file
              )
                updates++;
            });
          });
          return context;
        };
        const A = await openSession(
          await newContext(),
          origin,
          a.state.headers,
          author.discovery,
        );

        // 22.1 A adds the plugin from the project folder. It runs on each
        // member's computer by default.
        const [project] =
          await db.$client`select name from work_system_internal.projects where id=${projectId}`;
        await A.goto(origin);
        await A.getByRole("button", {
          name: "Custom Apps",
          exact: true,
        }).click();
        await A.getByRole("button", {
          name: "Add to Apps",
          exact: true,
        }).click();
        await mockPluginDirectory(A);
        await A.getByRole("menuitem", {
          name: "Add plugin…",
          exact: true,
        }).click();
        const source = A.getByRole("dialog", {
          name: "Add plugin",
          exact: true,
        });
        await source.getByRole("tab", { name: "Project folder" }).click();
        await source.getByLabel("Project", { exact: true }).click();
        await A.getByRole("option", {
          name: project.name,
          exact: true,
        }).click();
        await source
          .getByLabel("Folder", { exact: true })
          .fill("plugins/board");
        await A.getByRole("option", {
          name: "plugins/board",
          exact: true,
        }).click();
        await source.getByRole("button", { name: "Continue" }).click();
        const review = A.getByRole("dialog", {
          name: "Add Board",
          exact: true,
        });
        await expect(
          review.getByRole("radio", {
            name: "Each member's computer",
            exact: true,
          }),
        ).toBeChecked();
        await A.screenshot({ path: info.outputPath("01-add-board.png") });
        const added = A.waitForResponse((r) => r.url().endsWith("/plugin.add"));
        await review.getByRole("button", { name: "Add", exact: true }).click();
        expect((await added).ok()).toBe(true);

        // New Board… in docs creates the template and opens the File view.
        await A.goto(origin + "/#/thread/" + branch);
        await A.getByRole("button", { name: "Project Files", exact: true })
          .first()
          .click();
        await A.getByRole("treeitem", { name: "docs", exact: true }).click({
          button: "right",
        });
        await A.getByRole("menuitem", { name: /^New board…$/i }).click();
        const dialog = A.getByRole("dialog", { name: /^New board$/i });
        await dialog.getByLabel("Name", { exact: true }).fill("출시");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const allow = A.getByRole("button", { name: "Allow", exact: true });
        await expect(allow).toBeVisible();
        await A.screenshot({ path: info.outputPath("02-allow.png") });
        await allow.click();
        const database = join(worktree, boardPath);
        const guest = A.frameLocator('iframe[title="' + fileTitle + '"]')
          .first()
          .frameLocator('iframe[title="Plugin content"]');
        await expect(guest.getByText("No cards yet.")).toBeVisible();
        expect(sqlite(database, "select count(*) from cards")).toBe("0");

        // 22.2 Each change is one sqlite.exec that commits to the working copy.
        for (const title of ["Plan", "Build", "Ship"]) {
          await guest.getByLabel("Card title").fill(title);
          await guest.getByRole("button", { name: "Add card" }).click();
          await expect(guest.getByText(title, { exact: true })).toBeVisible();
        }
        await guest.getByRole("button", { name: "Move Plan to Done" }).click();
        await expect
          .poll(() =>
            sqlite(
              database,
              'select title || ":" || "column" from cards order by id',
            ),
          )
          .toBe("Plan:Done\nBuild:Todo\nShip:Todo");
        await expect(A.locator('[data-slot="tab-unsaved"]')).toHaveCount(0);
        await A.screenshot({ path: info.outputPath("03-board.png") });

        const frame = await guestFrame(A, fileTitle);
        const file = await frame.evaluate<string | undefined>(
          () => Reflect.get(window, "boardEvents")().file,
        );
        if (!file) throw new Error("Board did not receive its file URI");
        const uri = new URL(file);
        uri.pathname += "/board.db";
        const dbUri = uri.href;
        const rolledBack = await bridge(frame, "work-system/sqlite.exec", {
          uri: dbUri,
          sql: "INSERT INTO cards (title, \"column\", position) VALUES ('Rolled back', 'Todo', 99); INSERT INTO missing_table VALUES (1);",
        });
        expect(rolledBack).toMatchObject({ code: "invalid_input" });
        expect(String(rolledBack.message)).toContain("missing_table");
        expect(
          sqlite(
            database,
            "select count(*) from cards where title='Rolled back'",
          ),
        ).toBe("0");

        // 22.3 ATTACH, extensions, another file's database and whole-file writes.
        const attach = await bridge(frame, "work-system/sqlite.exec", {
          uri: dbUri,
          sql: "ATTACH DATABASE '" + join(scratch, "other.db") + "' AS other",
        });
        expect(attach).toMatchObject({ code: "invalid_input" });
        const extension = await bridge(frame, "work-system/sqlite.query", {
          uri: dbUri,
          sql: "SELECT load_extension('missing')",
        });
        expect(extension).toMatchObject({ code: "invalid_input" });
        const otherUri = dbUri.replace(
          encodeURIComponent(fileTitle),
          encodeURIComponent("다른.board"),
        );
        expect(otherUri).not.toBe(dbUri);
        expect(
          await bridge(frame, "work-system/sqlite.query", {
            uri: otherUri,
            sql: "SELECT 1",
          }),
        ).toMatchObject({ code: "forbidden" });
        expect(
          await bridge(frame, "openai/resources/write", {
            uri: dbUri,
            text: "not a database",
          }),
        ).toMatchObject({ code: "invalid_input" });
        // 07 CF-11: the view subscribes to its root or a file inside it, and
        // only to its own file.
        for (const method of ["resources/subscribe", "resources/unsubscribe"])
          for (const subscribed of [file, dbUri])
            expect(await bridge(frame, method, { uri: subscribed })).toEqual({
              result: {},
            });
        expect(
          await bridge(frame, "resources/subscribe", { uri: otherUri }),
        ).toMatchObject({ code: "invalid_input" });
        expect(
          await bridge(frame, "resources/subscribe", { uri: file }),
        ).toEqual({ result: {} });

        // 22.4 Archive done runs on A's device and the view redraws.
        const resourceUpdates = () =>
          frame.evaluate<number>(
            () => Reflect.get(window, "boardEvents")().updates,
          );
        const updatesBeforeArchive = await resourceUpdates();
        await guest.getByRole("button", { name: "Archive done" }).click();
        await Promise.all([
          expect(guest.getByText("Plan", { exact: true })).toHaveCount(0, {
            timeout: 2_000,
          }),
          expect
            .poll(resourceUpdates, { timeout: 2_000 })
            .toBeGreaterThan(updatesBeforeArchive),
        ]);
        expect(sqlite(database, "select title from cards order by id")).toBe(
          "Build\nShip",
        );

        // 22.5 Only board.db is a change. Sidecars stay out of git add -A.
        // 07 CF-15: the new Board in the existing docs folder is Added in the
        // file tree, the PR composer and the local change diff.
        await A.goto(origin + "/#/thread/" + branch);
        await A.getByRole("button", { name: "Project Files", exact: true })
          .first()
          .click();
        // The status letter is part of the row's accessible name.
        const treeRow = A.getByRole("treeitem", {
          name: fileTitle + " A",
          exact: true,
        });
        await expect(treeRow.getByText("A", { exact: true })).toBeVisible();
        await captureWidths(A, info, "cf15-tree");

        expect(status(worktree)).toEqual(["?? " + boardPath]);
        await git(worktree, "add", "-A");
        expect(
          execFileSync(
            "git",
            [
              "-C",
              worktree,
              "-c",
              "core.quotePath=false",
              "diff",
              "--cached",
              "--name-only",
            ],
            { encoding: "utf8" },
          ).trim(),
        ).toBe(boardPath);
        await git(worktree, "reset", "-q");
        const excludeAfter = await readFile(exclude, "utf8");
        expect(excludeAfter).toMatch(
          /# work-system:sqlite-sidecars:start[\s\S]*-wal[\s\S]*# work-system:sqlite-sidecars:end/,
        );
        expect(outsideBlock(excludeAfter)).toBe(excludeBefore);

        await A.goto(origin + "/#/thread/" + branch);
        await A.getByRole("textbox", { name: "Reply..." }).click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        const included = A.getByRole("checkbox", { name: /^Include / });
        await expect(included).toHaveCount(1);
        await expect(included).toHaveAccessibleName(/출시\.board/);
        const composerChange = A.locator(
          '[data-slot="composer-change"]',
        ).filter({ has: included });
        await expect(
          composerChange.getByText("Added", { exact: true }),
        ).toBeVisible();
        await captureWidths(A, info, "cf15-composer");
        await composerChange
          .getByRole("button", { name: /출시\.board/ })
          .click();
        const localDiff = A.getByRole("region", { name: /출시\.board$/ });
        await expect(
          localDiff.getByText("Added", { exact: true }),
        ).toBeVisible();
        await expectPreviewFits(localDiff);
        await captureWidths(A, info, "cf15-local-diff", () =>
          expectPreviewFits(localDiff),
        );
        await A.keyboard.press("Escape");
        await expect(localDiff).toHaveCount(0);
        await A.getByRole("textbox", { name: "Reply..." }).fill(
          "Board for the launch",
        );
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        await A.screenshot({ path: info.outputPath("04-pr-composer.png") });
        const creating = A.waitForRequest(
          (r) =>
            r.method() === "POST" &&
            r.url().endsWith("/" + pullCommands.create.name),
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const pullId = (await creating).postDataJSON().id as string;
        const created = await (await creating).response();
        expect(created?.ok()).toBe(true);
        const head = (await git(worktree, "rev-parse", "HEAD")).trim();
        const committed = join(scratch, "committed.db");
        await writeFile(
          committed,
          execFileSync("git", ["-C", worktree, "show", head + ":" + boardPath]),
        );
        expect(sqlite(committed, "select count(*) from cards")).toBe("2");

        // 22.6 B previews the Added board from B's own fetch of the head commit.
        expect(() =>
          execFileSync(
            "git",
            ["-C", bRoot, "cat-file", "-e", head + "^{commit}"],
            {
              stdio: "ignore",
            },
          ),
        ).toThrow();
        const B = await openSession(
          await newContext(),
          origin,
          b.state.headers,
          reader.discovery,
        );
        const serverReads: string[] = [];
        B.on("request", (request) => {
          if (
            request.url().startsWith(origin + "/api/") &&
            (request.postData() ?? "").includes("board.db")
          )
            serverReads.push(request.url());
        });
        await B.goto(origin + "/#/pull-request/" + pullId);
        await B.getByRole("tab", { name: /^Diff \d+$/ }).click();
        const diffRow = B.locator('[data-slot="diff-file"]').filter({
          hasText: fileTitle,
        });
        await expect(diffRow).toBeVisible();
        const preview = diffRow.locator('[data-slot="file-change-preview"]');
        await expect(preview.getByText("After", { exact: true })).toBeVisible();
        await expect(preview.getByText("Before", { exact: true })).toHaveCount(
          0,
        );
        // B's device has not allowed Board yet, so the Preview asks first.
        await expect(
          preview.getByText(
            "Board needs your permission to run on this computer",
          ),
        ).toBeVisible();
        await preview
          .getByRole("button", { name: "Review", exact: true })
          .click();
        await B.getByRole("button", { name: "Allow", exact: true }).click();
        const boardPreview = preview
          .frameLocator("iframe")
          .first()
          .frameLocator('iframe[title="Plugin content"]');
        await expect(boardPreview.getByRole("listitem")).toHaveText([
          "Todo2",
          "Doing0",
          "Done0",
        ]);
        await expectPreviewFits(preview);
        execFileSync("git", [
          "-C",
          bRoot,
          "cat-file",
          "-e",
          head + "^{commit}",
        ]);
        expect(serverReads).toEqual([]);
        await B.screenshot({ path: info.outputPath("05-b-diff.png") });

        // 22.7 With the File view open, Discard and an Issue switch close its
        // connection first instead of failing with database_busy.
        // The sidebar remounts after the route change, so the first open can
        // land on the replaced tree; retry until the Board view is in front.
        await A.goto(origin + "/#/thread/" + branch);
        await expect(A.getByText("Board for the launch").first()).toBeVisible();
        await A.getByRole("button", { name: "Project Files", exact: true })
          .first()
          .click();
        await expect(async () => {
          await A.getByRole("treeitem", {
            name: fileTitle,
            exact: true,
          }).dblclick();
          await expect(guest.getByLabel("Card title")).toBeVisible({
            timeout: 3000,
          });
        }).toPass({ timeout: 20000 });
        await guest.getByLabel("Card title").fill("Draft");
        await guest.getByRole("button", { name: "Add card" }).click();
        await expect(guest.getByText("Draft", { exact: true })).toBeVisible();
        expect(status(worktree)).toEqual([" M " + boardPath]);
        await author.runtime.command("local.files.discard", {
          projectId,
          path: boardPath,
        });
        expect(status(worktree)).toEqual([]);
        await git(worktree, "push", "-q", "origin", "HEAD:refs/heads/flow-002");
        const switched = (await author.runtime.command(
          "local.setCurrentIssue",
          {
            projectId,
            issueKey: "FLOW-002",
            branch: "flow-002",
          },
        )) as { branch: string };
        expect(switched.branch).toBe("flow-002");

        // 22.8 C has a device but no linked folder.
        const C = await openSession(
          await newContext(),
          origin,
          c.state.headers,
          cDevice.discovery,
        );
        await C.goto(origin + "/#/pull-request/" + pullId);
        await C.getByRole("tab", { name: /^Diff \d+$/ }).click();
        await expect(
          C.getByText("Link a local folder to preview this file."),
        ).toBeVisible();
        await C.screenshot({ path: info.outputPath("06-c-diff.png") });
        // The file name only jumps to its diff. "Open in Board" opens the file.
        await C.getByRole("region", { name: "Files changed" })
          .getByRole("button", { name: "Open in Board", exact: true })
          .click();
        await expect(
          C.getByText(/^Link a local folder to open this file\.?$/).first(),
        ).toBeVisible();
        await C.screenshot({ path: info.outputPath("07-c-file.png") });
      } finally {
        for (const context of contexts) await context.close();
        await rm(scratch, { recursive: true, force: true });
      }
    },
    { seedDeviceRows: false, liveEvents: true },
  );
});
