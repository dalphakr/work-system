import assert from "node:assert/strict";

import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function until(predicate) {
  const end = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${predicate}`);
    await delay(10);
  }
}

async function setup(t) {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: "http://localhost",
  });
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "HTMLButtonElement",
    "Node",
    "customElements",
    "getComputedStyle",
    "AbortController",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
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
  let disposeRoot;
  t.after(async () => {
    disposeRoot?.();
    await vite.close();
    dom.window.close();
  });
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const host = document.getElementById("app");
  const root = createRoot(host);
  disposeRoot = () => {
    root.unmount();
    client.clear();
  };

  return {
    React,
    root,
    host,
    vite,
    TooltipProvider,
    client,
    QueryClientProvider,
    user: userEvent.setup({ document }),
  };
}

test("local fallback approvals keep the decision, error and retry on their own request", async (t) => {
  const {
    React,
    root,
    host,
    vite,
    TooltipProvider,
    client,
    QueryClientProvider,
    user,
  } = await setup(t);
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      token: "test-fixture",
    }),
  };
  const { LocalApprovalCards } = await vite.ssrLoadModule(
    "/src/features/local/local-approval-cards.tsx",
  );
  const sent = [];
  const retry = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(String(url), /local\.agent\.approve$/);
    sent.push(JSON.parse(init.body));
    if (sent.length === 1)
      return Response.json(
        { error: { code: "offline", message: "Device offline" } },
        { status: 503 },
      );
    if (sent.length === 3) await retry.promise;
    return Response.json({});
  });
  const resolved = [];
  root.render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LocalApprovalCards, {
          threadId: "private",
          memberId: "member",
          approvals: [
            {
              id: "first",
              target: `/root/${"x".repeat(110)}`,
              turnScoped: true,
            },
            { id: "second", target: "/other", decisions: ["deny", "session"] },
            {
              id: "third",
              target: "/another",
              decisions: ["deny", "session", "allow"],
            },
          ],
          onResolved: () => resolved.push(sent.length),
        }),
      ),
    ),
  );
  const card = (id) => host.querySelector(`[data-request-id="${id}"]`);
  const button = (id, label) =>
    [...card(id).querySelectorAll("button")].find(
      (el) => el.textContent === label,
    );
  await until(() => card("second"));
  assert.equal(button("second", "Allow once"), undefined);
  for (const [id, labels] of [
    ["first", ["Allow for this turn", "Deny"]],
    ["second", ["Allow for this session", "Deny"]],
    ["third", ["Allow once", "Allow for this session", "Deny"]],
  ]) {
    const actions = [...card(id).querySelectorAll("fieldset button")];
    assert.deepEqual(
      actions.map((action) => action.textContent),
      labels,
    );
    assert.deepEqual(
      actions.map((action) => action.dataset.variant),
      labels.map((label) => (label === "Allow once" ? "default" : "outline")),
    );
    assert.deepEqual(
      actions.map((action) => action.getAttribute("aria-keyshortcuts")),
      labels.map((_, i) => String(i + 1)),
    );
  }
  assert.deepEqual(sent, []);
  button("third", "Allow once").focus();
  await user.tab();
  assert.equal(
    document.activeElement,
    button("third", "Allow for this session"),
  );
  await user.tab();
  assert.equal(document.activeElement, button("third", "Deny"));
  await user.click(button("first", "Allow for this turn"));
  await until(() => button("first", "Try again"));
  const error = card("first").querySelector('[role="alert"]');
  assert.match(error.textContent, /Device offline/);
  assert.equal(card("first").getAttribute("aria-describedby"), error.id);
  assert.equal(card("second").querySelector('[role="alert"]'), null);
  await user.click(button("second", "Allow for this session"));
  await until(() => resolved.length === 1);
  assert.ok(button("first", "Try again"));
  await user.click(button("first", "Try again"));
  await until(
    () => sent.length === 3 && button("first", "Try again")?.disabled,
  );
  assert.equal(card("first").getAttribute("aria-busy"), "true");
  retry.resolve();
  await until(
    () => resolved.length === 2 && card("first").dataset.status === "answered",
  );
  assert.deepEqual(
    sent.map((x) => [x.requestId, x.decision]),
    [
      ["first", "allow"],
      ["second", "session"],
      ["first", "allow"],
    ],
  );
  assert.ok(
    sent.every(
      (x) => x.expectedMemberId === "member" && x.threadId === "private",
    ),
  );
  assert.equal(host.querySelector('[role="alert"]'), null);
});

test("file and command shortcuts only move focus, and only a decline sends feedback", async (t) => {
  const { React, root, host, vite, TooltipProvider, user } = await setup(t);
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  const { RunRequestCard } = await vite.ssrLoadModule(
    "/src/features/conversations/agent-run-cards.tsx",
  );
  const sent = [];
  function request(id, kind, method, choices, writable = true) {
    return React.createElement(RunRequestCard, {
      id,
      row: {},
      method,
      request: {
        id,
        kind,
        params:
          kind === "command" ? { command: "pwd" } : { grantRoot: "/example" },
        choices: choices.map((value) => ({ id: value, label: value, value })),
      },
      send: writable
        ? async (requestId, _responseId, input) => {
            sent.push([requestId, input]);
          }
        : undefined,
    });
  }
  const file = "item/fileChange/requestApproval";
  const command = "item/commandExecution/requestApproval";
  const choices = ["accept", "acceptForSession", "decline", "cancel"];
  root.render(
    React.createElement(
      TooltipProvider,
      null,
      request("file", "file_change", file, choices),
      request("command", "command", command, ["decline", "accept"]),
      request("broad", "command", command, ["acceptForSession", "decline"]),
      request("unknown", "unknown", "custom/request", ["accept", "decline"]),
      request("other", "command", command, choices, false),
    ),
  );
  const card = (id) => host.querySelector(`[data-request-id="${id}"]`);
  await until(() => card("other"));
  assert.equal(card("other").querySelector("fieldset,textarea"), null);
  const buttons = (id) => [...card(id).querySelectorAll("fieldset button")];
  const [once, session, deny, cancel] = buttons("file");
  assert.match(once.textContent, /Allow once/);
  assert.match(session.textContent, /Allow for this session/);
  assert.match(deny.textContent, /Deny/);
  assert.match(cancel.textContent, /Cancel run/);
  const variants = (id) => buttons(id).map((button) => button.dataset.variant);
  assert.deepEqual(variants("file"), [
    "default",
    "outline",
    "outline",
    "outline",
  ]);
  assert.deepEqual(variants("command"), ["outline", "default"]);
  assert.deepEqual(variants("broad"), ["outline", "outline"]);
  assert.deepEqual(variants("unknown"), ["outline", "outline"]);
  const feedback = card("file").querySelector("textarea");
  assert.equal(document.activeElement, document.body);
  once.focus();
  await user.keyboard("2");
  assert.equal(document.activeElement, session);
  await user.keyboard("{ArrowDown}");
  assert.equal(document.activeElement, deny);
  await user.tab();
  assert.equal(document.activeElement, feedback);
  await user.keyboard("Review 2 files");
  await user.tab();
  assert.equal(document.activeElement, cancel);
  await user.tab({ shift: true });
  await user.tab({ shift: true });
  assert.equal(document.activeElement, deny);
  assert.deepEqual(sent, []);
  await user.keyboard("{Enter}");
  assert.deepEqual(sent, [
    [
      "file",
      {
        type: "approval",
        decision: { choiceId: "decline", feedback: "Review 2 files" },
      },
    ],
  ]);
  const [reject, approve] = buttons("command");
  assert.match(reject.textContent, /Deny/);
  assert.match(approve.textContent, /Allow once/);
  reject.focus();
  await user.tab();
  assert.equal(
    document.activeElement,
    card("command").querySelector("textarea"),
  );
  await user.keyboard("Not for approval");
  await user.click(approve);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], [
    "command",
    { type: "approval", decision: { choiceId: "accept" } },
  ]);
});
