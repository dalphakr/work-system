import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("typed paths and the template dialog both create the bound local document", async (t) => {
  const dom = new JSDOM("<!doctype html><body><main></main></body>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "customElements",
    "CSS",
    "Document",
    "NodeFilter",
    "SVGElement",
    "Element",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "Node",
    "ShadowRoot",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
    "DocumentFragment",
    "HTMLFormElement",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "KeyboardEvent",
    "AbortController",
    "AbortSignal",
  ])
    globalThis[key] = dom.window[key];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { useFileActions } = await vite.ssrLoadModule(
    "/src/features/local/file-actions.tsx",
  );
  const { showNewCustomFile } = await vite.ssrLoadModule(
    "/src/features/local/custom-file-dialog.tsx",
  );
  const session = { member: { id: "member" }, workspace: { id: "workspace" } };
  const project = {
    id: randomUUID(),
    name: "Project",
    repository: "fixture/test",
    identifier: "PRA",
    archived: false,
    access: "granted",
    role: "member",
    visibility: "private",
    defaultBranch: "main",
  };
  const type = {
    pluginId: randomUUID(),
    pluginName: "author",
    releaseId: randomUUID(),
    extension: "pptx",
    kind: "file",
    name: "Slides presentation",
    required: [],
    isDefault: true,
    template: "templates/Blank.pptx",
    preferred: true,
  };
  const types = [type];
  const created = [],
    locations = [];
  const navigate = (location) => locations.push(JSON.parse(location.id));
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:1234",
      token: "fixture",
    }),
  };
  let refuse = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const input = JSON.parse(init.body);
    const cmd = String(url).split("/").at(-1);
    switch (cmd) {
      case "projects.list":
        return Response.json({ projects: [project] });
      case "projects.files.customTypes":
        return Response.json({ types });
      case "plugin.list":
      case "local.plugin.listDev":
        return Response.json({ plugins: [] });
      case "local.files.listTree":
        return Response.json({ paths: ["deck/first.pptx"], branch: "work" });
      case "local.files.checkIgnored":
        return Response.json({ ignored: false });
      case "local.customFile.locations":
        return Response.json({
          projects: [{ projectId: project.id, branch: "work" }],
        });
      case "local.customFile.create": {
        created.push(input);
        if (refuse)
          return Response.json(
            { error: { code: "conflict", message: "Source changed." } },
            { status: 409 },
          );
        return Response.json({
          path: `${input.folder}/${input.name}.${input.extension}`,
        });
      }
      case "local.files.create":
        created.push({ plain: input.path });
        return Response.json({ path: input.path });
      default:
        throw Error(`Unexpected ${cmd}`);
    }
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(document.querySelector("main"));
  let actions;
  function Shell() {
    actions = useFileActions(project, true, "work", session, navigate);
    return actions.dialogs;
  }
  const controller = new AbortController();
  t.after(async () => {
    await act(async () => {
      controller.abort();
      root.unmount();
    });
    client.clear();
    await vite.close();
    dom.window.close();
  });
  await act(async () =>
    root.render(
      createElement(QueryClientProvider, { client }, createElement(Shell)),
    ),
  );
  const fill = async (selector, value) =>
    act(async () => {
      const field = document.querySelector(selector);
      assert.ok(field, document.body.textContent);
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = async () =>
    act(async () => {
      document
        .querySelector("form")
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
  const wait = async () =>
    act(async () => {
      await delay(30);
    });
  const expectCreation = (i, name) => {
    assert.deepEqual(created[i], {
      ...(i < 2 ? { createParents: true } : {}),
      useDefault: i < 2,
      kind: "file",
      projectId: project.id,
      source: "installed",
      pluginId: type.pluginId,
      releaseId: type.releaseId,
      extension: "pptx",
      folder: "deck",
      name,
      expectedMemberId: "member",
      expectedWorkspaceId: "workspace",
      expectedBranch: "work",
    });
  };
  await act(async () => actions.act("new-file", { kind: "root" }));
  await wait();
  await fill("#new-file-path", "deck/Plan.pptx");
  assert.equal(
    document.querySelector("#new-file-path").value,
    "deck/Plan.pptx",
  );
  refuse = true;
  await submit();
  await wait();
  expectCreation(0, "Plan");
  assert.equal(locations.length, 0);
  assert.match(document.body.textContent, /Source changed/);
  refuse = false;
  await submit();
  await wait();
  expectCreation(1, "Plan");
  assert.equal(locations[0].filePath, "deck/Plan.pptx");
  assert.equal(locations[0].pluginId, type.pluginId);
  assert.equal(locations[0].projectId, project.id);
  let result;
  await act(async () => {
    result = showNewCustomFile({
      session,
      navigate,
      extension: "pptx",
      projectId: project.id,
      pluginId: type.pluginId,
      source: "installed",
      folder: "deck",
      signal: controller.signal,
    });
  });
  await wait();
  assert.match(document.body.textContent, /New Slides presentation/);
  const nameField =
    "form input[data-slot=input-group-control]:not([role=combobox])";
  await fill(nameField, "FIRST");
  assert.match(
    document.body.textContent,
    /A file with this name already exists/,
  );
  assert.equal(document.querySelector('button[type="submit"]').disabled, true);
  await fill(nameField, "Second");
  await submit();
  await wait();
  expectCreation(2, "Second");
  assert.deepEqual(await result, { uri: "ws-file://PRA/deck/Second.pptx" });
  assert.equal(locations[1].filePath, "deck/Second.pptx");

  await act(async () => {
    result = showNewCustomFile({
      session,
      navigate,
      extension: type.extension,
      template: type,
      projectId: project.id,
      expectedBranch: "work",
      folder: "deck",
      signal: controller.signal,
    });
  });
  await wait();
  await fill(nameField, "Outside/Third");
  await submit();
  await wait();
  assert.equal(created.length, 3);
  await fill(nameField, "Third");
  await submit();
  await wait();
  assert.equal(created[3].useDefault, true);
  assert.equal(created[3].releaseId, type.releaseId);
  assert.equal(locations[2].filePath, "deck/Third.pptx");
  assert.deepEqual(await result, { uri: "ws-file://PRA/deck/Third.pptx" });
});
