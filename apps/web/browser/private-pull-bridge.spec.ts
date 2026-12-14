import { expect, test } from "@playwright/test";
import { postId } from "../../local/src/post-id";
import { git } from "../../local/src/projects";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

test("03 PR-07 a rejected native discovery keeps the draft private and allows retry", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      origin,
      a,
      b,
      invoke,
      author,
      branch,
      worktree,
      selectedPath,
      mergedFiles,
    }) => {
      const pullId = postId();
      await invoke(a, "projects.pull.createPrivate", {
        id: pullId,
        issueId: branch,
        branch: "flow-001",
        paths: [selectedPath],
        body: "Review the release notes",
        draft: false,
        data_targets: [],
      });
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const calls: string[] = [];
        page.on("request", (request) => {
          const name = new URL(request.url()).pathname.split("/").at(-1);
          if (
            request.method() === "POST" &&
            name &&
            [
              "local.preparePrivatePullCommit",
              "local.pushPrivatePullCommit",
              "thread.publish",
            ].includes(name)
          )
            calls.push(name);
        });
        const head = await git(worktree, "rev-parse", "HEAD");
        const dialog = page
          .getByRole("dialog")
          .filter({ hasText: "Create this pull request?" });
        const publish = dialog.getByRole("button", {
          name: "Create pull request",
          exact: true,
        });
        const fail = async (placement: string) => {
          await page
            .getByRole("button", { name: "Make public", exact: true })
            .last()
            .click();
          await expect(publish).toBeEnabled();
          // Tauri rejects Result::Err(String) with a string. Restore discovery for retry.
          await page.evaluate(() => {
            const bridge = window.workSystemLocal;
            if (!bridge) throw Error("Missing fixture bridge");
            const discover = bridge.discovery;
            bridge.discovery = () =>
              Promise.reject(
                "native-fixture /private/qa/only token-should-not-appear",
              );
            window.addEventListener(
              "restore-discovery",
              () => {
                bridge.discovery = discover;
              },
              { once: true },
            );
          });
          await publish.click();
          const alert = dialog.getByRole("alert");
          await expect(alert.locator('[data-slot="alert-title"]')).toHaveText(
            "Prepare commit",
          );
          await page.evaluate(() =>
            window.dispatchEvent(new Event("restore-discovery")),
          );
          expect(calls).toEqual([]);
          expect(await git(worktree, "rev-parse", "HEAD")).toBe(head);
          await expect(
            invoke(b, "thread.get", { threadId: pullId }),
          ).rejects.toMatchObject({ code: "not_found" });
          expect(
            (
              await invoke(a, "projects.pull.privateDraft", {
                threadId: pullId,
              })
            ).paths,
          ).toEqual([selectedPath]);
          await expect(publish).toBeEnabled();
          await expect(dialog).not.toContainText(
            /native-fixture|private\/qa|token-should-not-appear/,
          );
          for (const width of placement === "tab" ? [1424, 710, 480] : [1424]) {
            await page.setViewportSize({ width, height: 900 });
            for (const dark of [false, true]) {
              await previewDarkTokens(page, dark);
              await expect(alert).toBeVisible();
              await dialog.screenshot({
                path: info.outputPath(
                  placement + "-" + width + (dark ? "-dark" : "") + ".png",
                ),
                animations: "disabled",
              });
            }
          }
          await previewDarkTokens(page, false);
          await page.setViewportSize({ width: 1424, height: 900 });
          await expect(
            alert.locator('[data-slot="alert-description"]'),
          ).toHaveText("Restart Work System and try again.", { timeout: 1500 });
        };
        await page.goto(origin + "/#/thread/" + pullId);
        await fail("tab");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await page
          .locator(".ws-top [data-slot=tab]")
          .last()
          .click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Move to floating tab" })
          .click();
        await expect(
          page.locator('[data-slot="floating-tab-dialog"]'),
        ).toBeVisible();
        await fail("floating");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await page
          .locator('[data-slot="floating-tab-dialog"]')
          .getByRole("button", { name: "Close", exact: true })
          .click();
        const note = await invoke(a, "thread.create", {
          id: postId(),
          parentThreadId: branch,
          visibility: "private",
          body: "[Review](" + origin + "/#/thread/" + pullId + ")",
        });
        await page.goto(origin + "/#/thread/" + note.id);
        await page
          .locator('a[data-thread-link="' + pullId + '"]')
          .first()
          .click({ button: "right" });
        await chooseOpenPlacement(page, "Drawer");
        await expect(page.locator('[data-slot="drawer-tab"]')).toBeVisible();
        await fail("drawer");
        await publish.click();
        await expect(dialog).toHaveCount(0);
        expect(calls).toEqual([
          "local.preparePrivatePullCommit",
          "local.pushPrivatePullCommit",
          "thread.publish",
        ]);
        expect((await invoke(b, "projects.pull.get", { pullId })).state).toBe(
          "open",
        );
        expect(await mergedFiles()).toEqual([]);
      } finally {
        await context.close();
      }
    },
    { liveEvents: true, seedDeviceRows: false },
  );
});
