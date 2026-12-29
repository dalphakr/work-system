import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";

export async function tablet(
  page: Page,
  remote?: string,
  dist = fileURLToPath(new URL("../dist", import.meta.url)),
) {
  if (!process.env.PAD_TEST_HOST)
    throw Error("Build the iPad test host first.");
  const work = await mkdtemp(join(tmpdir(), "ipad-app-"));
  const child = spawn(
    process.env.PAD_TEST_HOST,
    [work, dist, ...(remote ? [remote] : [])],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, "exit");
  try {
    const line = await Promise.race([
      once(lines, "line").then(([line]) => String(line)),
      exit.then(() => {
        throw Error("Failed to start the iPad host.");
      }),
    ]);
    const { port, token } = JSON.parse(line);
    const origin = "http://127.0.0.1:" + port;
    await page.context().addCookies([
      {
        name: "ws_pad_nonce",
        value: token,
        url: origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.exposeFunction(
      "nativeChannel",
      (message: { action: string }) => {
        if (message.action === "subscribe" || message.action === "unsubscribe")
          child.stdin.write(JSON.stringify(message) + "\n");
        return true;
      },
    );
    await page.addInitScript(() => {
      if (window.top !== window) return;
      const stub = {
        tablet: {
          postMessage: (window as unknown as { nativeChannel: unknown })
            .nativeChannel,
        },
      };
      Object.defineProperty(window, "webkit", {
        configurable: true,
        value: { messageHandlers: stub },
      });
    });
    let received: ((url: string) => void) | undefined;
    lines.on("line", (line) => {
      const result = JSON.parse(line);
      if (typeof result.testGitHubForm === "string") {
        received?.(result.testGitHubForm);
        received = undefined;
        return;
      }
      void page
        .evaluate((frame) => {
          window.dispatchEvent(
            new CustomEvent("work-system:ipad-event", { detail: frame }),
          );
        }, result)
        .catch(() => {});
    });
    await page.goto(origin);
    return {
      work,
      origin,
      testGitHubForm: () =>
        new Promise<string>((resolve) => {
          received = resolve;
          child.stdin.write(
            JSON.stringify({ action: "testGitHubForm", id: "test" }) + "\n",
          );
        }),
      close: async () => {
        child.stdin.end();
        await exit;
        await rm(work, { recursive: true, force: true });
      },
    };
  } catch (error) {
    child.kill();
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

export async function connect(
  page: Page,
  scenario: { origin: string; email: string; password: string },
) {
  await page.getByLabel("Server address").fill(scenario.origin);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Email", { exact: true }).fill(scenario.email);
  await page.getByLabel("Password", { exact: true }).fill(scenario.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByText("discussion", { exact: true }).first(),
  ).toBeVisible({ timeout: 25000 });
}

// A foreground refresh can finish an old me.get while a menu is open.
// Check both the committed registration and the first session request made
// after that selection. Never filter replies by the member we hope to see.
export async function selectedSession(page: Page) {
  const chosen = await page.waitForResponse(
    (r) => r.url().endsWith("/__ipad/choose"),
    { timeout: 20000 },
  );
  expect(chosen.ok()).toBe(true);
  const next = page.waitForRequest((r) => r.url().endsWith("/me.get"), {
    timeout: 20000,
  });
  const { active, registrations } = (await chosen.json()).value;
  expect(active).toBe(chosen.request().postDataJSON().id);
  const installed = registrations.find(
    (row: { id: string }) => row.id === active,
  );
  const session = await (await next).response();
  if (!session?.ok()) throw Error("No session for the selected workspace");
  const identity = await session.json();
  expect(identity.member.id).toBe(installed.memberId);
  return identity.member.id as string;
}
