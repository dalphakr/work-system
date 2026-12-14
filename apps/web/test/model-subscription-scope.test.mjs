import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function until(read) {
  const end = Date.now() + 3000;
  while (!read()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${read}`);
    await delay(10);
  }
  return read();
}

test("switching personal Claude to workspace requires a fresh provider and consent", async (t) => {
  const dom = new JSDOM("<main></main>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "location",
    "HTMLElement",
    "Element",
    "Node",
    "customElements",
    "MutationObserver",
    "getComputedStyle",
    "sessionStorage",
    "localStorage",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "DOMRect",
    "Event",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  window.PointerEvent = window.MouseEvent;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { ModelRegistration } = await vite.ssrLoadModule(
    "/src/features/account/model-registration.tsx",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const session = {
    workspace: { id: "ws", name: "QA" },
    member: { id: "member", active: true },
  };
  const key = ["account", "ws", "member"];
  client.setQueryData([...key, "subscription-harnesses"], {
    chatgpt: { installed: true },
    claude: { installed: true, account: { email: "private@example.test" } },
  });
  for (const item of ["new-server-login", "new-server-login-consent"])
    sessionStorage.setItem(JSON.stringify([...key, item]), "previous");
  const calls = [];
  const command = async (cmd, args) => {
    calls.push([cmd.name, args]);
    return { installed: true, state: "signed_out" };
  };
  root.render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelRegistration, {
          session,
          command,
          initialScope: "personal",
        }),
      ),
    ),
  );
  const user = userEvent.setup();
  const provider = () => document.querySelector('[role="combobox"]');
  const label = () =>
    provider().querySelector('[data-slot="select-value"]').textContent;
  const checks = () => document.querySelectorAll('[role="checkbox"]');
  const connect = () => document.querySelector('button[type="submit"]');
  const option = (name) =>
    Array.from(document.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent === name,
    );
  const pointerOption = (name) => {
    const item = option(name);
    return item && getComputedStyle(item).pointerEvents !== "none" && item;
  };
  await user.click(await until(provider));
  await user.click(await until(() => pointerOption("Claude")));
  await until(() => label() === "Claude");
  assert.match(document.body.textContent, /private@example\.test/);
  assert.equal(connect().disabled, false);

  await user.click(checks()[0]);
  await until(() => label() === "Select provider");
  assert.doesNotMatch(
    document.querySelector("form").textContent,
    /Claude|private@example\.test/,
  );
  assert.equal(checks().length, 1);
  assert.equal(connect().disabled, true);
  await user.click(checks()[0]);
  await until(() => label() === "Claude");
  assert.match(
    document.querySelector("form").textContent,
    /private@example\.test/,
  );
  await user.click(checks()[0]);
  await until(() => label() === "Select provider");
  document
    .querySelector("form")
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await user.click(provider());
  const chatGPT = await until(() => pointerOption("ChatGPT"));
  assert.equal(option("Claude"), undefined);
  assert.deepEqual(calls, []);
  await user.click(chatGPT);
  await until(() => calls.length && checks().length === 2);
  assert.deepEqual(calls, [["serverCodex.status", {}]]);
  assert.equal(checks()[1].getAttribute("aria-checked"), "false");
  assert.equal(connect().disabled, true);
  await user.click(checks()[1]);
  assert.equal(connect().disabled, false);
  assert.deepEqual(calls, [["serverCodex.status", {}]]);
});
