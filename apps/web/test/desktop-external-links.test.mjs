import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as tick } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";
import { createServer } from "vite";

const dom = new JSDOM("<main></main>", {
  url: "http://127.0.0.1:4100/",
  pretendToBeVisual: true,
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "navigator",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "CustomEvent",
  "Event",
])
  Object.defineProperty(globalThis, key, {
    value: dom.window[key],
    configurable: true,
  });
globalThis.IS_REACT_ACT_ENVIRONMENT = false;

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
test.after(async () => {
  await vite.close();
  dom.window.close();
});
const { createRoot } = await import("react-dom/client");
const { useRemoteLogin } = await vite.ssrLoadModule(
  "/src/features/plugins/remote-login.ts",
);
const { ExternalLinkNotices } = await vite.ssrLoadModule(
  "/src/external-link-notices.tsx",
);
const { useNativeRelease } = await vite.ssrLoadModule("/src/native-release.ts");
const { serverInfoQuery } = await vite.ssrLoadModule("/src/web-release.ts");
const { QueryClient, QueryClientProvider } = await import(
  "@tanstack/react-query"
);

async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await tick(10);
  }
  assert.fail("timed out");
}

function mountLogin(command, refresh) {
  const state = {};
  function Probe() {
    const current = useRemoteLogin(
      command,
      { pluginId: "crm" },
      false,
      refresh,
    );
    // Publish the handler after the hook's initial error reset has committed.
    React.useEffect(() => {
      Object.assign(state, current);
    });
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(React.createElement(Probe));
  return { state, unmount: () => root.unmount() };
}

test("desktop plugin sign-in opens the system browser and checks the account when the app regains focus", async () => {
  const opened = [];
  let popups = 0;
  window.open = () => {
    popups++;
    return null;
  };
  window.workSystemExternal = {
    open: async (address) => {
      opened.push(address);
    },
  };
  let checks = 0;
  const login = mountLogin(
    async () => ({
      authorizationUrl: "https://auth.example.com/authorize?s=1",
    }),
    async () => {
      checks++;
      return checks > 1;
    },
  );
  await until(() => login.state.connect);
  await login.state.connect();
  assert.deepEqual(opened, ["https://auth.example.com/authorize?s=1"]);
  assert.equal(popups, 0);
  assert.equal(login.state.error, "");
  window.dispatchEvent(new Event("focus"));
  await until(() => checks === 1);
  window.dispatchEvent(new Event("focus"));
  await until(() => checks === 2);
  // A confirmed connection ends the attempt, so later focus changes stay quiet.
  await tick(20);
  window.dispatchEvent(new Event("focus"));
  await tick(20);
  assert.equal(checks, 2);
  login.unmount();
  delete window.workSystemExternal;
});

test("a refused desktop opening shows its reason in the sign-in form", async () => {
  window.workSystemExternal = {
    open: async () => {
      throw new Error(
        "Links with sign-in details can't open from Work System.",
      );
    },
  };
  const login = mountLogin(
    async () => ({ authorizationUrl: "https://auth.example.com/authorize" }),
    async () => true,
  );
  await until(() => login.state.connect);
  await login.state.connect();
  await until(() => login.state.error);
  assert.equal(
    login.state.error,
    "Links with sign-in details can't open from Work System.",
  );
  login.unmount();
  delete window.workSystemExternal;
});

test("browsers keep the sign-in popup and explain a blocked one", async () => {
  window.open = () => null;
  const login = mountLogin(
    async () => {
      throw new Error("not reached");
    },
    async () => true,
  );
  await until(() => login.state.connect);
  await login.state.connect();
  await until(() => login.state.error);
  assert.equal(login.state.error, "Allow pop-ups to connect your account.");
  login.unmount();
});

test("a link the desktop app couldn't open is reported in a notice", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(React.createElement(ExternalLinkNotices));
  await tick(20);
  window.dispatchEvent(
    new CustomEvent("work-system:external-link-error", {
      detail: {
        message: "Only http, https and mailto links can open from Work System.",
      },
    }),
  );
  await until(() =>
    document.body.textContent.includes(
      "Only http, https and mailto links can open from Work System.",
    ),
  );
  assert.match(document.body.textContent, /Couldn't open link/);
  root.unmount();
});

test("a failed installer download on the install failure screen is reported", async () => {
  const release = { version: "0.1.1535", build: "fd9c2f6bdceb" };
  let refusal = "Couldn't reach the server.";
  window.workSystemUpdates = {
    getState: async () => ({
      status: "install-error",
      app: release,
      target: {
        version: "0.1.1600",
        build: "aaaaaaaaaaaa",
        installerUrl: "https://example.com/installer.dmg",
      },
    }),
    check: async () => {
      throw new Error("not reached");
    },
    downloadInstaller() {
      if (refusal === "sync") throw Error("Choose Download installer first.");
      return Promise.reject(refusal);
    },
    restart: async () => {},
  };
  const client = new QueryClient();
  client.setQueryData(serverInfoQuery().queryKey, {
    minClientVersion: "0.1.1600",
    version: "0.1.1600",
    build: "aaaaaaaaaaaa",
  });
  const state = {};
  function Probe() {
    Object.assign(state, useNativeRelease("Acme"));
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(Probe),
      React.createElement(ExternalLinkNotices),
    ),
  );
  await until(() => state.screen?.state === "install-failed");
  await state.screen.onDownloadInstaller();
  await until(() =>
    document.body.textContent.includes("Couldn't reach the server."),
  );
  assert.match(document.body.textContent, /Couldn't download the installer/);
  refusal = "sync";
  await state.screen.onDownloadInstaller();
  await until(() =>
    document.body.textContent.includes("Choose Download installer first."),
  );
  root.unmount();
  client.clear();
  delete window.workSystemUpdates;
});
