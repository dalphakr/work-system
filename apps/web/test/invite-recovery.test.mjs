import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("A-32/36: retry the same invite, keep input on a failed submission and honor a definitive refusal without another read", async (t) => {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', {
    url: "http://localhost",
  });
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLButtonElement",
    "HTMLFormElement",
    "Node",
    "customElements",
    "getComputedStyle",
    "MutationObserver",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const { createElement } = await import("react");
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
    defaultOptions: {
      queries: { retry: false },
      mutations: { gcTime: Infinity },
    },
  });
  const host = document.getElementById("app");
  const root = createRoot(host);
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const { AccountGate } = await vite.ssrLoadModule(
    "/src/features/account/gate.tsx",
  );
  const { callCommand } = await vite.ssrLoadModule("/src/api.ts");
  const user = userEvent.setup({ document });
  const calls = [];
  const retryRead = Promise.withResolvers();
  let failRead = true;
  let failWrite = true;
  const refused = (status, code) =>
    Response.json({ error: { code, message: "Request failed." } }, { status });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const name = url.split("/").at(-1);
    const { token } = JSON.parse(init.body);
    calls.push([name, token]);
    if (name === "invitation.get") {
      if (token === "bad%") return refused(404, "not_found");
      if (failRead) {
        failRead = false;
        return refused(503, "unavailable");
      }
      await retryRead.promise;
      return Response.json({
        id: "invite",
        status: "pending",
        role: "member",
        email: "mira@example.test",
        workspaceName: "River",
        inviterName: "Sam",
        expiresAt: "2030-01-01T00:00:00.000Z",
      });
    }
    if (failWrite) {
      failWrite = false;
      return refused(503, "unavailable");
    }
    return refused(409, `invitation_${token}`);
  });
  let signIns = 0;
  const open = (token) =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(AccountGate, {
          route: { kind: "invite", token },
          command: callCommand,
          onSignIn: () => signIns++,
          onAuthenticated: () => assert.fail("Unexpected sign in"),
        }),
      ),
    );
  async function shown(text) {
    const end = Date.now() + 5000;
    while (!host.textContent.includes(text)) {
      assert.ok(Date.now() < end, `Expected ${text}, saw ${host.textContent}`);
      await delay(10);
    }
  }
  const button = (label) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  const name = () => host.querySelector('input[autocomplete="name"]');
  const password = () => host.querySelector('input[type="password"]');

  open("accepted");
  await shown("Couldn't load the invite.");
  const retry = button("Try again");
  assert.ok(retry.querySelector('[data-icon="inline-start"]'));
  await user.click(retry);
  const end = Date.now() + 5000;
  while (!retry.disabled && Date.now() < end) await delay(10);
  assert.equal(button("Try again"), retry);
  assert.equal(retry.disabled, true);
  assert.ok(retry.querySelector('[data-slot="spinner"]'));
  retryRead.resolve();
  for (const [state, title] of [
    ["accepted", "This invite was already used."],
    ["revoked", "This invite was revoked."],
    ["expired", "This invite has expired."],
  ]) {
    if (state !== "accepted") open(state);
    await shown("Join River");
    assert.equal(host.querySelector('input[type="email"]').readOnly, true);
    assert.equal(name().value, "");
    assert.equal(password().value, "");
    await user.type(name(), "Mira");
    await user.type(password(), "test-only");
    await user.click(button("Join workspace"));
    if (state === "accepted") {
      await shown("Request failed.");
      assert.equal(name().value, "Mira");
      assert.equal(password().value, "test-only");
      await user.click(button("Join workspace"));
    }
    await shown(title);
    assert.equal(host.querySelector("input"), null);
    if (state === "accepted") await user.click(button("Go to sign in"));
    else await shown("Ask a workspace admin for a new invite.");
  }
  open("bad%");
  await shown("This invite link is invalid.");
  assert.equal(host.querySelector("input"), null);
  assert.doesNotMatch(host.textContent, /River|Mira|mira@example/);
  await user.click(button("Go to sign in"));
  assert.equal(signIns, 2);
  assert.deepEqual(calls, [
    ["invitation.get", "accepted"],
    ["invitation.get", "accepted"],
    ["invitation.accept", "accepted"],
    ["invitation.accept", "accepted"],
    ["invitation.get", "revoked"],
    ["invitation.accept", "revoked"],
    ["invitation.get", "expired"],
    ["invitation.accept", "expired"],
    ["invitation.get", "bad%"],
  ]);
});
