import { expect, type Locator } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Build the Swift iPad test host first.");

// A synthetic key has no native traversal. Check which events the app owns
// even when the test browser would have moved focus on its own.
function handledTab(
  control: Locator,
  options: Pick<
    KeyboardEventInit,
    "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "isComposing" | "key"
  > = {},
) {
  return control.evaluate((element, init) => {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      code: "Tab",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }, options);
}

test("iPad Tab and Shift+Tab follow the visible sign-in and server controls after a click or tap", async ({
  page,
  scenario,
}) => {
  page.setDefaultTimeout(12000);
  const host = await tablet(page);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const tabTo = async (target: Locator, reverse = false) => {
    await page.keyboard.press(reverse ? "Shift+Tab" : "Tab");
    await expect(target).toBeFocused();
  };
  const server = page.getByLabel("Server address", { exact: true });
  const email = page.getByLabel("Email", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  const signIn = button("Sign in");
  const changeServer = button("Use a different server");
  let submissions = 0;
  page.on("request", (request) => {
    if (request.url() === `${host.origin}/api/commands/auth.signIn`)
      submissions++;
  });
  try {
    await server.tap();
    await expect(server).toBeFocused();
    await page.keyboard.insertText(scenario.origin);
    await tabTo(button("Continue"));
    await tabTo(server, true);
    await page.keyboard.press("Enter");
    await expect(email).toBeVisible();
    await expect(email).not.toBeFocused();
    await tabTo(email);
    await password.tap();
    await expect(password).toBeFocused();
    // Capture only the host's per-focus ID, never form data.
    const turns: { turn: string; backward: boolean }[] = [];
    await page.exposeFunction(
      "captureAccessTurn",
      (turn: string, backward: boolean) => {
        turns.push({ turn, backward });
      },
    );
    await page.evaluate(() => {
      const host = window as unknown as {
        webkit: {
          messageHandlers: {
            tablet: {
              postMessage: (args: {
                action: string;
                turn?: string;
                backward: boolean;
              }) => Promise<unknown>;
            };
          };
        };
        captureAccessTurn: (id: string, backward: boolean) => void;
      };
      const port = host.webkit.messageHandlers.tablet;
      const send = port.postMessage.bind(port);
      port.postMessage = (args) => {
        if (args.action === "accessKeys" && args.turn)
          host.captureAccessTurn(args.turn, args.backward);
        return send(args);
      };
    });
    const nativeTab = (turn: string, backward: boolean) =>
      page.evaluate(
        (detail) => {
          window.dispatchEvent(
            new CustomEvent("work-system:ipad-access-tab", { detail }),
          );
        },
        { turn, backward },
      );
    await email.click();
    await expect(email).toBeFocused();
    await expect.poll(() => turns.length).toBe(1);
    const first = turns[0];
    if (!first) throw Error("Missing first focus command.");
    await nativeTab(first.turn, false);
    await expect(password).toBeFocused();
    await expect.poll(() => turns.length).toBe(2);
    // Receiving the same command twice must not move on to Sign in.
    await nativeTab(first.turn, false);
    await expect(password).toBeFocused();
    const second = turns[1];
    if (!second) throw Error("Missing second focus command.");
    expect(second.backward).toBe(true);
    await nativeTab(second.turn, true);
    await expect(email).toBeFocused();
    await page.keyboard.insertText(scenario.email);
    for (const options of [
      { shiftKey: true },
      { altKey: true },
      { metaKey: true },
      { ctrlKey: true },
      { isComposing: true },
    ]) {
      expect(await handledTab(email, options)).toBe(false);
      await expect(email).toBeFocused();
    }
    const beforeTab = turns.at(-1);
    if (!beforeTab) throw Error("Missing focus command.");
    await tabTo(password);
    await nativeTab(beforeTab.turn, false);
    await expect(password).toBeFocused();
    await tabTo(email, true);
    expect(await handledTab(email, { key: "Unidentified" })).toBe(true);
    await expect(password).toBeFocused();
    await email.tap();
    await expect(email).toBeFocused();
    await password.click();
    await expect(password).toBeFocused();
    await page.keyboard.insertText(scenario.password);
    await tabTo(signIn);
    const forgot = button("Forgot password?");
    const hasReset = await forgot.isVisible();
    if (hasReset) await tabTo(forgot);
    await tabTo(changeServer);
    expect(await handledTab(changeServer)).toBe(false);
    if (hasReset) await tabTo(forgot, true);
    await tabTo(signIn, true);
    await tabTo(password, true);
    expect(submissions).toBe(0);
    await page.keyboard.press("Enter");
    const menu = button("Workspace menu");
    await expect(menu).toBeVisible({ timeout: 25000 });
    expect(submissions).toBe(1);

    await menu.tap();
    await page.getByRole("menuitem", { name: "Manage workspaces" }).tap();
    await button("Add a workspace").tap();
    await server.click();
    await expect(server).toBeFocused();
    await tabTo(button("Back"), true);
    await page.keyboard.press("Enter");
    const more = button(`More options for Northwind, ${scenario.email}`);
    await more.tap();
    await page.getByRole("menuitem", { name: "Update server address" }).tap();
    const address = page.getByLabel("New address", { exact: true });
    const verify = button("Verify address");
    await address.click();
    await expect(address).toBeFocused();
    await expect(verify).toBeDisabled();
    await tabTo(button("Cancel"));
    await tabTo(button("Close"));
    await tabTo(button("Cancel"), true);
    await tabTo(address, true);
    await page.keyboard.insertText(scenario.origin);
    await expect(verify).toBeEnabled();
    await tabTo(button("Cancel"));
    await tabTo(verify);
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    expect(await handledTab(more)).toBe(false);
  } finally {
    await host.close();
  }
});
