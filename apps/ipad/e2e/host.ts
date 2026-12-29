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
    let entrySignals = 0;
    await page.exposeFunction(
      "nativeChannel",
      (message: { action: string }) => {
        if (message.action === "entryReady") entrySignals++;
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
      entrySignals: () => entrySignals,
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
// Arm both listeners before the action and take the first request started
// after the choice response, regardless of which member it returns.
export function selectedSession(page: Page) {
  const { origin } = new URL(page.url());
  const timeout = 20000;
  let chosen = false;
  const registration = page
    .waitForResponse(
      (response) => {
        if (response.url() !== `${origin}/__ipad/choose`) return false;
        chosen = true;
        return true;
      },
      { timeout },
    )
    .then(async (response) => {
      expect(response.ok()).toBe(true);
      const { id } = response.request().postDataJSON();
      // The app navigates as soon as choose succeeds. WebKit can discard
      // that response body, so read the committed state with the same cookies.
      const result = await page.request.post(`${origin}/__ipad/registrations`, {
        headers: { origin },
        data: {},
        maxRedirects: 0,
        timeout,
      });
      expect(result.ok()).toBe(true);
      const { active, registrations } = (await result.json()).value;
      expect(active).toBe(id);
      const installed = registrations.find(
        (row: { id: string }) => row.id === active,
      );
      expect(installed).toBeDefined();
      return installed.memberId as string;
    });
  const session = page
    .waitForRequest(
      (request) => chosen && request.url() === `${origin}/api/commands/me.get`,
      { timeout },
    )
    .then(async (request) => {
      const response = await request.response();
      if (!response?.ok()) throw Error("No session for the selected workspace");
      const identity = await response.json();
      return identity.member.id as string;
    });
  const verified = Promise.all([registration, session]).then(
    ([installed, member]) => {
      expect(member).toBe(installed);
      return member;
    },
  );
  // Some callers await the tap first. Observe early rejection even if the
  // tap itself fails and teardown closes the page. Return the original promise.
  void verified.catch((error) =>
    console.error("Workspace selection failed", error),
  );
  return verified;
}
