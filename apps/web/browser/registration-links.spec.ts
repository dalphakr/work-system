import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { selectedPath } from "../../../tests/e2e/project-flow/repository";
import { gateway } from "../../desktop/native/gateway.mjs";
import { test } from "./home-project-fixture";

test("two desktop registrations copy server links and keep history inside their own webview", async ({
  browser,
  page,
  workspaceURL,
  project,
  projectFlow,
}) => {
  const body = "Read this post from the registered server";
  const posted = await page.request.post(
    workspaceURL + "/api/commands/thread.create",
    {
      data: { channelId: project.channelId, body },
    },
  );
  expect(posted.ok()).toBe(true);
  const { id } = conversationCommands.createThread.output.parse(
    await posted.json(),
  );
  const ref = await projectFlow.repository.ref("main");
  const peer = await browser.newContext();
  const otherOrigin = new URL(workspaceURL);
  otherOrigin.hostname = "localhost";
  try {
    for (const server of [new URL(workspaceURL), otherOrigin]) {
      const assets = fileURLToPath(new URL("../dist", import.meta.url));
      const app = await gateway(
        server,
        assets,
        () => false,
        () => {},
      );
      const desktop = await browser.newContext();
      try {
        // These are the native gateway and its injected registration meta tag.
        // Chromium supplies the same read-only origin property as the Tauri bridge.
        await desktop.addInitScript(() => {
          Object.defineProperty(window, "workSystemWorkspaces", {
            value: {
              get origin() {
                return document.querySelector<HTMLMetaElement>(
                  'meta[name="work-system-server-origin"]',
                )?.content;
              },
            },
          });
        });
        for (const [request, origin] of [
          [desktop.request, app.origin],
          [peer.request, server.origin],
        ] as const) {
          const response = await request.post(
            origin + "/api/commands/auth.signIn",
            {
              headers: { origin },
              data: {
                email: "owner@example.test",
                password: project.ownerPassword,
              },
            },
          );
          expect(response.status()).toBe(200);
        }
        const local = await desktop.newPage();
        const recipient = await peer.newPage();
        await desktop.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: app.origin,
        });
        const channelPath = "/#/channel/" + project.channelId;
        await local.goto(app.origin + channelPath);
        const row = local
          .getByRole("link", { name: "Open thread details", exact: true })
          .first();
        await row.click({ button: "right" });
        const clipboard = () =>
          local.evaluate(() => navigator.clipboard.readText());
        await local
          .getByRole("menuitem", { name: "Copy link", exact: true })
          .click();
        const threadPath = "/#/thread/" + id;
        await expect.poll(clipboard).toBe(server.origin + threadPath);
        await recipient.goto(await clipboard());
        await expect(
          recipient.getByText(body, { exact: true }).first(),
        ).toBeVisible();
        await local.bringToFront();
        await local.evaluate((path) => location.assign(path), threadPath);
        await expect(local).toHaveURL(app.origin + threadPath);
        await local.evaluate(() =>
          navigator.clipboard.writeText("before shortcut"),
        );
        await local.keyboard.press("Meta+Shift+c");
        await expect.poll(clipboard).toBe(server.origin + threadPath);
        await expect
          .poll(() => local.evaluate(() => history.state?.workspaceStep))
          .toBe(0);
        await local.evaluate(() => history.back());
        await expect(local).toHaveURL(app.origin + channelPath);
        await expect(row).toBeVisible();
        const file = {
          projectId: project.id,
          path: selectedPath,
          ref,
          refOrigin: { kind: "project" },
          line: 1,
          endLine: 2,
        };
        await local.evaluate(
          (file) =>
            location.assign(
              "/#/file/" + encodeURIComponent(JSON.stringify(file)),
            ),
          file,
        );
        const filePath =
          "/projects/FLOW/files/" +
          encodeURIComponent(selectedPath) +
          "?ref=" +
          ref +
          "#L1-L2";
        await expect(local).toHaveURL(app.origin + filePath);
        await local.evaluate(() =>
          navigator.clipboard.writeText("before shortcut"),
        );
        await local.keyboard.press("Meta+Shift+c");
        await expect.poll(clipboard).toBe(server.origin + filePath);
        await recipient.goto(await clipboard());
        await expect(
          recipient
            .locator('[data-slot="tab"]')
            .getByRole("button", { name: selectedPath, exact: true })
            .first(),
        ).toBeVisible();
        await expect(recipient).toHaveURL(server.origin + filePath);
        await peer.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: server.origin,
        });
        await recipient.bringToFront();
        await recipient.evaluate(() =>
          navigator.clipboard.writeText("before shortcut"),
        );
        await recipient.keyboard.press("Meta+Shift+c");
        await expect
          .poll(() => recipient.evaluate(() => navigator.clipboard.readText()))
          .toBe(server.origin + filePath);
        await recipient.close();
      } finally {
        await desktop.close();
        app.close();
      }
    }
  } finally {
    await peer.close();
  }
});
