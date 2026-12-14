import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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

async function settingsFixture(t) {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "Node",
    "customElements",
    "getComputedStyle",
    "AbortController",
    "MutationObserver",
    "DOMRect",
    "requestAnimationFrame",
    "cancelAnimationFrame",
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
  let disposeRoot;
  t.after(async () => {
    disposeRoot?.();
    await vite.close();
    dom.window.close();
  });
  const { AgentSettings } = await vite.ssrLoadModule(
    "/src/features/local/agent-screens.tsx",
  );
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

  const harnesses = ["claude", "codex", "work-system"];
  const initialReads = harnesses.length + 1; // One registration read and one inspection per harness.
  const reads = [];
  const signIns = [];
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      token: "test-fixture",
    }),
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const command = new URL(url, location.origin).pathname.split("/").at(-1);
    switch (command) {
      case "aiModel.list":
        return Response.json({ models: [], default: null });
      // The Cloud agents section loads from the server, apart from the runtime.
      case "cloudAgent.list":
        return Response.json({ agents: [], publicUrl: null });
      case "member.list":
        return Response.json({ members: [] });
      case "local.agent.workspaceFolder.get":
        return Response.json({
          path: "/fixture",
          displayPath: "/fixture",
          custom: false,
        });
      case "local.agent.cacheStatus":
        return Response.json({ bytes: 0 });
      case "local.agent.projectStatus":
        return Response.json([]);
      case "local.agent.signIn": {
        const input = JSON.parse(init.body);
        signIns.push(input);
        return Response.json({
          connectionId: input.harness,
          path: "/fixture",
          state: "signed_out",
          models: [],
          signInError: "Canceled in browser.",
        });
      }
      case "local.agent.registrations.get":
      case "local.agent.inspect": {
        const scope = JSON.parse(init.body);
        const gate = Promise.withResolvers();
        reads.push({
          command,
          scope,
          success: () =>
            gate.resolve(
              Response.json(
                command === "local.agent.inspect"
                  ? {
                      connectionId: scope.harness,
                      state: "signed_out",
                      path: `/fixture/${scope.harness}`,
                      models: [],
                    }
                  : { agents: [], selected: null },
              ),
            ),
          fail: (message) =>
            gate.resolve(
              Response.json(
                { error: { code: "runtime_unavailable", message } },
                { status: 503 },
              ),
            ),
        });
        return gate.promise;
      }
      default:
        assert.fail(`Unexpected request: ${command}`);
    }
  });

  const workspace = { id: randomUUID(), name: "Agents QA" };
  const skeleton = () => host.querySelector('[data-slot="skeleton"]');
  const cards = () => [...host.querySelectorAll('[data-slot="harness-card"]')];
  const alert = () => host.querySelector('[role="alert"]');
  const button = (element, text) =>
    [...element.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === text,
    );
  async function open() {
    const member = { id: randomUUID(), active: true };
    root.render(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(AgentSettings, {
            key: member.id,
            session: { workspace, member },
            command: async (definition, input) =>
              (
                await fetch(`/api/commands/${definition.name}`, {
                  method: "POST",
                  body: JSON.stringify(input),
                })
              ).json(),
          }),
        ),
      ),
    );
    const current = () =>
      reads.filter((read) => read.scope.expectedMemberId === member.id);
    await until(() => current().length === initialReads && skeleton());
    assert.deepEqual(
      current()
        .filter((r) => r.command === "local.agent.inspect")
        .map((r) => r.scope.harness)
        .sort(),
      harnesses,
    );
    assert.ok(
      current().every((r) => r.scope.expectedWorkspaceId === workspace.id),
    );
    return current;
  }

  return {
    open,
    initialReads,
    harnesses,
    skeleton,
    cards,
    alert,
    button,
    userEvent,
    signIns,
    workspace,
    host,
    client,
  };
}

test("Agents distinguishes a slow first load from completed local request failures", async (t) => {
  const {
    open,
    initialReads,
    harnesses,
    skeleton,
    cards,
    alert,
    button,
    userEvent,
  } = await settingsFixture(t);
  const delayed = await open();
  delayed()
    .filter((r) => r.scope.harness !== "claude")
    .forEach((r) => {
      r.success();
    });
  await delay(30);
  assert.ok(skeleton());
  assert.equal(Boolean(alert()), false);
  delayed()
    .find((r) => r.scope.harness === "claude")
    .success();
  await until(() => cards().length === harnesses.length);
  assert.equal(Boolean(skeleton()), false);

  const denied = await open();
  denied()
    .filter((r) => r.scope.harness)
    .forEach((r) => {
      r.success();
    });
  denied()
    .find((r) => !r.scope.harness)
    .fail("Could not load local registrations.");
  await until(() =>
    alert()?.textContent.includes("Could not load local registrations."),
  );
  assert.equal(
    Boolean(skeleton()),
    false,
    "a completed registration failure still draws loading rows",
  );
  await userEvent.setup().click(button(alert(), "Try again"));
  await until(() => denied().length === initialReads + 1);
  assert.equal(denied().at(-1).command, "local.agent.registrations.get");
  await until(() => skeleton() && !alert());
  denied().at(-1).success();
  await until(() => cards().length === harnesses.length);
  assert.equal(Boolean(alert()), false);
  assert.equal(Boolean(skeleton()), false);

  const unavailable = await open();
  unavailable()
    .filter((r) => r.scope.harness !== "codex")
    .forEach((r) => {
      r.success();
    });
  unavailable()
    .find((r) => r.scope.harness === "codex")
    .fail("Could not inspect Codex.");
  await until(() => cards().length === harnesses.length);
  assert.equal(Boolean(skeleton()), false);
  const failed = cards().find((card) => card.dataset.state === "error");
  assert.match(failed.textContent, /Could not inspect Codex\./);
  await userEvent.setup().click(button(failed, "Rescan"));
  await until(() => unavailable().length === initialReads + harnesses.length);
  unavailable()
    .slice(initialReads)
    .forEach((r) => {
      r.success();
    });
  await until(
    () =>
      cards().length === harnesses.length &&
      cards().every((card) => card.dataset.state === "signed_out"),
  );
  assert.equal(Boolean(skeleton()), false);
});

test("Agents and Add agent require fresh personal plan consent before starting once", async (t) => {
  const { open, cards, button, userEvent, signIns, workspace, host, client } =
    await settingsFixture(t);
  const user = userEvent.setup({ document });
  const login = (scope) => button(scope, "Sign in with ChatGPT");
  const dialog = (title) =>
    Array.from(document.querySelectorAll('[role="dialog"]')).find(
      (el) =>
        el.querySelector('[data-slot="dialog-title"]')?.textContent === title,
    );
  const consent = () => dialog("Sign in with ChatGPT");
  const checkbox = () => consent().querySelector('[role="checkbox"]');
  const connect = () => button(consent(), "Connect");
  const ready = async () => {
    const reads = await open();
    for (const read of reads()) read.success();
    await until(() => login(host));
    return reads()[0].scope.expectedMemberId;
  };
  const first = await ready();
  await user.click(login(host));
  await until(consent);
  assert.match(consent().textContent, /on this device/);
  assert.match(consent().textContent, /Only you can use this connection/);
  assert.match(consent().textContent, /OpenAI may restrict/);
  assert.equal(connect().disabled, true);
  await user.click(checkbox());
  assert.equal(connect().disabled, false);
  await user.click(button(consent(), "Cancel"));
  await until(() => !consent());
  await user.click(login(host));
  await until(consent);
  assert.equal(connect().disabled, true);
  await user.click(checkbox());
  const oldDevice = connect();
  client.setQueryData(
    ["local-inspect", workspace.id, first, "work-system"],
    (prev) => ({ ...prev, connectionId: "other-device" }),
  );
  oldDevice.click();
  await until(() => !consent());
  assert.deepEqual(signIns, []);
  await user.click(login(host));
  await until(consent);
  assert.equal(connect().disabled, true);
  await user.click(checkbox());
  const stale = connect();
  const second = await ready();
  assert.notEqual(first, second);
  assert.equal(consent(), undefined);
  stale.click();
  assert.deepEqual(signIns, []);
  await user.click(login(host));
  await until(consent);
  assert.equal(connect().disabled, true);
  await user.click(checkbox());
  await user.click(checkbox());
  assert.equal(connect().disabled, true);
  await user.keyboard("{Escape}");
  await until(() => !consent());
  assert.deepEqual(signIns, []);
  await user.click(login(host));
  await until(consent);
  await user.click(checkbox());
  const confirm = connect();
  confirm.click();
  confirm.click();
  await until(() => signIns.length && button(host, "Try again"));
  const expected = {
    harness: "work-system",
    expectedMemberId: second,
    expectedWorkspaceId: workspace.id,
    expectedConnectionId: "work-system",
    acceptedRisk: true,
  };
  assert.deepEqual(signIns, [expected]);
  await user.click(button(host, "Try again"));
  await until(consent);
  assert.equal(connect().disabled, true);
  await user.click(button(consent(), "Cancel"));
  await until(() => !consent());
  assert.equal(signIns.length, 1);
  for (const h of ["Codex", "Claude Code"]) {
    const card = cards().find((c) => c.textContent.includes(h));
    await user.click(button(card, "Sign in"));
    await until(() => button(card, "Try again"));
    assert.equal(consent(), undefined);
  }
  assert.deepEqual(
    signIns.slice(1).map((s) => [s.harness, s.acceptedRisk]),
    [
      ["codex", undefined],
      ["claude", undefined],
    ],
  );
  await user.click(button(host, "Add agent"));
  const add = () => dialog("Add agent");
  await until(add);
  await user.click(add().querySelector('[role="combobox"]'));
  const option = () =>
    Array.from(document.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent === "Work System",
    );
  await until(
    () => option() && getComputedStyle(option()).pointerEvents !== "none",
  );
  await user.click(option());
  await until(() => button(add(), "Try again"));
  await user.click(button(add(), "Try again"));
  await until(consent);
  assert.equal(connect().disabled, true);
  assert.equal(signIns.length, 3);
  await user.click(checkbox());
  await user.click(connect());
  await until(() => signIns.length === 4 && !consent());
  assert.deepEqual(signIns[3], expected);
  assert.ok(add());
});
