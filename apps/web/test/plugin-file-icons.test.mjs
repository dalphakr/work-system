import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  declaredFileType,
  defaultFileIcons,
  openedFileType,
} from "../src/features/plugins/file-tab-icon.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
test.after(() => vite.close());

const { PluginImage } = await vite.ssrLoadModule(
  "/src/features/plugins/plugin-image.tsx",
);
const { AppIcon, FileTypeIcon, OpenWithIcon, RestoredFileTabIcon } =
  await vite.ssrLoadModule("/src/features/plugins/installed-app-icon.tsx");

const session = { workspace: { id: "workspace" }, member: { id: "member" } };
const svg = (source) => ({
  mimeType: "image/svg+xml",
  data: Buffer.from(source).toString("base64"),
});
const url = (source) => `data:image/svg+xml;base64,${svg(source).data}`;
const color = '<svg><path fill="#16a34a"/><path fill="#fff"/></svg>';
const mono =
  '<svg fill="none" stroke="currentColor"><circle fill="currentColor"/></svg>';
const type = {
  pluginId: "editor",
  releaseId: "release",
  kind: "file",
  extension: "book",
  isDefault: true,
};
const plugin = {
  id: type.pluginId,
  activeReleaseId: type.releaseId,
  status: "enabled",
  icon: "assets/icon.svg",
  fileTypes: [{ ...type, icon: "assets/icon.svg" }],
};
const catalog = ["plugins", session.workspace.id, session.member.id];
const appKey = [...catalog, "app-icon", type.pluginId, type.releaseId];
function renderer(t, installed = plugin) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  t.after(() => client.clear());
  client.setQueryData([...catalog, "installed"], [installed]);
  client.setQueryData(appKey, svg(color));
  return {
    client,
    render: (component, props) =>
      renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client },
          createElement(component, { session, ...props }),
        ),
      ),
  };
}

test("file rows follow the file default, then installation order, independently of folder templates", () => {
  const first = { ...type, pluginId: "first", isDefault: false };
  const folder = { ...type, kind: "folder", pluginId: "folder" };
  const select = defaultFileIcons([first, folder, type]);
  assert.equal(select("Project/Budget.BOOK"), type);
  assert.equal(select("Project.book/Budget"), undefined);
  assert.equal(select("book"), undefined);
  assert.equal(defaultFileIcons([folder])("Budget.book"), undefined);
  assert.equal(
    defaultFileIcons([folder, first, { ...first }])("Budget.book"),
    first,
  );
});

test("color survives on tabs and details, while only monochrome SVGs inherit the foreground", (t) => {
  const { render } = renderer(t);
  for (const source of [
    color,
    '<svg fill="currentColor"><path fill="white"/></svg>',
  ]) {
    const html = render(PluginImage, { tab: true, src: url(source) });
    assert.match(html, /<img /);
    assert.ok(html.includes(url(source)));
    assert.match(html, /data-file-tab-icon=""/);
    assert.match(html, /alt=""/);
    assert.doesNotMatch(html, /mask-image/);
  }
  for (const source of [
    mono,
    "<svg style='fill: currentColor;stroke:none'></svg>",
  ]) {
    const html = render(PluginImage, { src: url(source) });
    assert.match(html, /mask-image:/);
    assert.match(html, /background-color:currentColor/);
  }
  assert.match(
    render(PluginImage, { src: "data:image/png;base64,YQ==" }),
    /<img /,
  );
});

test("untrusted icon data stays in inert image resources", (t) => {
  const { render } = renderer(t);
  const payload = '<svg onload="run()"><script>run()</script></svg>';
  const html = render(PluginImage, { src: url(payload) });
  assert.match(html, /<img /);
  assert.doesNotMatch(html, /onload|<script|<svg/);
  for (const src of [
    "https://example.org/x.svg",
    "data:text/html;base64,YQ==",
    `${url(mono)}")`,
    "data:image/svg+xml;base64,a",
  ]) {
    assert.equal(render(PluginImage, { src, fallback: "missing" }), "missing");
  }
});

test("project tree, app identity and Open with share the active release image", (t) => {
  const { client, render } = renderer(t);
  for (const html of [
    render(FileTypeIcon, { plugin, type, path: "Budget.book" }),
    render(AppIcon, { plugin }),
    render(OpenWithIcon, { type }),
  ])
    assert.ok(html.includes(url(color)), html);
  assert.equal(client.getQueryCache().getAll().length, 2);
  assert.doesNotMatch(
    render(OpenWithIcon, { type: { ...type, releaseId: "previous" } }),
    /<img /,
  );
  assert.doesNotMatch(
    render(AppIcon, { plugin: { ...plugin, status: "disabled" } }),
    /<img /,
  );
});

test("separate per-type images respect file kind, release, member and source", (t) => {
  const file = { ...type, icon: "file.svg" };
  const folder = { ...type, kind: "folder", icon: "folder.svg" };
  const custom = { ...plugin, fileTypes: [file, folder] };
  const { client, render } = renderer(t, custom);
  const key = [
    "file-type-icon",
    "installed",
    session.workspace.id,
    session.member.id,
    type.pluginId,
    type.releaseId,
    "folder",
    type.extension,
  ];
  client.setQueryData(key, url(mono));
  assert.match(
    render(FileTypeIcon, { plugin: custom, type: folder }),
    /mask-image:/,
  );
  for (const props of [
    { type: file },
    { source: "dev" },
    { plugin: { ...custom, activeReleaseId: "other" } },
    { session: { ...session, member: { id: "another" } } },
    { session: { ...session, workspace: { id: "another" } } },
  ]) {
    assert.doesNotMatch(
      render(FileTypeIcon, { plugin: custom, type: folder, ...props }),
      /mask-image:/,
    );
  }
});

test("Text Editor has an app identity but code files retain their language icons", async (t) => {
  const root = new URL("../../../plugins/text-editor/", import.meta.url);
  const manifest = JSON.parse(
    await readFile(new URL("plugin.json", root), "utf8"),
  );
  assert.equal(manifest.interface.composerIcon, "assets/icon.svg");
  const mark = await readFile(
    new URL(manifest.interface.composerIcon, root),
    "utf8",
  );
  const text = {
    ...plugin,
    builtIn: true,
    icon: manifest.interface.composerIcon,
    fileTypes: manifest.extensions["work-system"].fileTypes,
  };
  const { client, render } = renderer(t, text);
  client.setQueryData(appKey, svg(mark));
  const code = { ...type, extension: "ts" };
  const grant = {
    pluginId: text.id,
    releaseId: text.activeReleaseId,
    entrypoint: "file",
    hostContext: { file: { name: "main.ts", kind: "file" } },
  };
  assert.equal(openedFileType(grant, text), undefined);
  assert.equal(declaredFileType(text, "main.ts"), undefined);
  assert.match(
    render(FileTypeIcon, { plugin: text, type: code, path: "main.ts" }),
    /<svg/,
  );
  assert.ok(render(OpenWithIcon, { type: code }).includes(url(mark)));
  assert.ok(render(AppIcon, { plugin: text }).includes(url(mark)));
});

test("a restored explicit tab uses only its enabled installation before opening", (t) => {
  const { client, render } = renderer(t);
  function restored(installed, changes = {}) {
    return render(RestoredFileTabIcon, {
      installed,
      location: {
        kind: "plugin",
        tabIcon: "file",
        title: "Budget.book",
        id: JSON.stringify({
          source: "installed",
          pluginId: plugin.id,
          entrypoint: "file",
          projectId: "p",
          fileSource: "local",
          filePath: "Q1/Budget.book",
          ...changes,
        }),
      },
    });
  }
  const html = restored([plugin]);
  assert.match(html, /data-file-tab-icon=""/);
  assert.ok(html.includes(url(color)));
  assert.doesNotMatch(restored([]), /<img /);
  assert.doesNotMatch(restored([{ ...plugin, status: "disabled" }]), /<img /);
  assert.doesNotMatch(restored([plugin], { pluginId: "other" }), /<img /);
  assert.doesNotMatch(restored([plugin], { source: "dev" }), /<img /);
  const folder = { ...plugin.fileTypes[0], kind: "folder" };
  const both = { ...plugin, fileTypes: [...plugin.fileTypes, folder] };
  assert.ok(restored([both]).includes(url(color)));
  assert.doesNotMatch(
    restored([
      {
        ...both,
        fileTypes: [...plugin.fileTypes, { ...folder, icon: "alternate.svg" }],
      },
    ]),
    /<img /,
  );
  assert.equal(client.getQueryCache().getAll().length, 2);
});

test("a restored direct project tab follows the current project default and release", (t) => {
  const { render, client } = renderer(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const origin = "https://workspace.example";
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin } },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  });
  const query = [...catalog, "project-file-types", "project", origin];
  const other = { ...type, isDefault: false, pluginId: "other" };
  const tab = (fileViewer) =>
    render(RestoredFileTabIcon, {
      installed: [plugin],
      location: {
        kind: "file",
        title: "Budget.BOOK",
        id: JSON.stringify({
          projectId: "project",
          path: "Q1/Budget.BOOK",
          fileViewer,
        }),
      },
    });
  client.setQueryData(query, { types: [other, type] });
  assert.ok(tab().includes(url(color)));
  assert.doesNotMatch(tab("builtin"), /<img /);
  assert.doesNotMatch(tab("retry"), /<img /);
  client.setQueryData(query, { types: [{ ...type, releaseId: "previous" }] });
  assert.doesNotMatch(tab(), /<img /);
  client.setQueryData(query, {
    types: [
      { ...type, isDefault: false },
      { ...other, isDefault: true },
    ],
  });
  assert.doesNotMatch(tab(), /<img /);
});
