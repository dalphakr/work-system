import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { editorResponse } from "../../../packages/plugin-runtime/src/editor.ts";
import {
  chooseFile,
  projectResource,
} from "../src/features/local/file-opening.ts";
import { openView } from "../src/features/plugins/editor-open.ts";
import {
  bindEditorSession,
  refreshHandlers,
} from "../src/features/plugins/editor-session.ts";
import {
  EditorStorage,
  fingerprint,
} from "../src/features/plugins/editor-storage.ts";
import { projectTypes } from "../src/features/plugins/file-handlers.ts";

const csp = { connectDomains: [], frameDomains: [], resourceDomains: [] };
const uri = "ui://notes/app.html";
function plugin(id, release = "v1") {
  return {
    id,
    name: id,
    displayName: id,
    source: "package",
    status: "enabled",
    activeReleaseId: release,
    latestReleaseId: release,
    version: "1.0.0",
    canManage: false,
    updateAvailable: false,
    addedBy: "member",
    fileTypes: [{ name: "Note", extension: "md", kind: "file", required: [] }],
    entrypoints: ["file", "preview"].map((type) => ({
      type,
      resourceUri: uri,
      toolName: null,
      extensions: ["md"],
      screen: { path: "app.html", csp },
    })),
    csp,
    menu: [],
    runOn: null,
    envKeys: [],
    skillCount: 0,
    description: "",
    icon: null,
  };
}
function host(t) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const scope = {
    member: "member",
    workspace: "workspace",
    plugin: plugin("notes"),
  };
  globalThis.window = Object.assign(new EventTarget(), {
    location: { origin: "https://one.example" },
  });
  t.after(() => {
    window.dispatchEvent(new Event("work-system:unauthenticated"));
    client.clear();
    delete globalThis.window;
  });
  const installed = () =>
    client.setQueryData(
      ["plugins", scope.workspace, scope.member, "installed"],
      [scope.plugin],
    );
  const bind = () => {
    bindEditorSession(client, scope.workspace, scope.member);
    installed();
  };
  bind();
  return { client, scope, bind, installed };
}
const target = (filePath, entrypoint = "file") => ({
  source: "installed",
  pluginId: "notes",
  entrypoint,
  filePath,
  fileSource: "local",
  projectId: "project",
});

function transport(t, scope) {
  const requests = [],
    closed = [];
  const remote = {
    text: "<title>Notes</title>",
    onOpen: undefined,
    deny: false,
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const input = JSON.parse(options.body);
    if (url.endsWith("/plugin.closeView")) {
      closed.push(input.viewId);
      return Response.json({ ok: true });
    }
    assert.equal(url, "/api/commands/plugin.open");
    requests.push(input);
    const file = {
      name: input.filePath,
      path: input.filePath,
      resourceUri: "ws-file://project/" + input.filePath,
      projectId: input.projectId,
      writable: requests.length === 1,
    };
    const result = editorResponse(
      {
        viewId: "view-" + requests.length,
        pluginId: scope.plugin.id,
        releaseId: scope.plugin.activeReleaseId,
        entrypoint: input.entrypoint,
        resource: {
          uri,
          text: remote.text,
          mimeType: "text/html;profile=mcp-app",
        },
        input: { file },
        result: null,
        toolName: null,
        csp,
        hostContext: {
          file,
          path: "/",
          workspace: { id: scope.workspace, name: "Test" },
          member: { id: scope.member, name: "Member" },
        },
      },
      input.cachedEditor,
    );
    if (remote.deny)
      return Response.json(
        { error: { code: "forbidden", message: "Access revoked." } },
        { status: 403 },
      );
    return remote.onOpen?.(result, input) ?? Response.json(result);
  });
  return { requests, closed, remote };
}
test("an editor hit still opens the next file and obtains a new grant and current rights", async (t) => {
  const { scope, installed } = host(t);
  const { requests, remote } = transport(t, scope);
  const first = await openView(target("one.md"));
  const second = await openView(target("two.md"));
  assert.notEqual(first.viewId, second.viewId);
  assert.equal(requests[1].cachedEditor.sha256, first.editor.sha256);
  assert.equal(second.editor.reused, true);
  assert.equal(second.resource.text, remote.text);
  assert.equal(second.hostContext.file.path, "two.md");
  assert.equal(second.hostContext.file.writable, false);
  await openView(target("two.md", "preview"));
  assert.equal(requests.at(-1).cachedEditor, undefined);
  remote.text = "<title>New build</title>";
  scope.plugin = plugin("notes", "v2");
  installed();
  const next = await openView(target("three.md"));
  assert.equal(requests.at(-1).cachedEditor, undefined);
  assert.equal(next.resource.text, remote.text);
  remote.deny = true;
  await assert.rejects(openView(target("four.md")), { code: "forbidden" });
  assert.equal(requests.length, 5);
});
test("a change of subject, workspace or origin cannot reuse an in-flight grant", async (t) => {
  const { scope, bind } = host(t);
  const { requests, remote, closed } = transport(t, scope);
  await openView(target("one.md"));
  remote.onOpen = () => {
    scope.member = "someone";
    bind();
  };
  await assert.rejects(openView(target("two.md")), /another session/);
  assert.deepEqual(closed, ["view-2"]);
  remote.onOpen = undefined;
  await openView(target("three.md"));
  assert.equal(requests.at(-1).cachedEditor, undefined);
  scope.workspace = "another";
  bind();
  await openView(target("four.md"));
  assert.equal(requests.at(-1).cachedEditor, undefined);
  window.workSystemWorkspaces = { origin: "https://two.example" };
  await assert.rejects(openView(target("inactive.md")), /active workspace/);
  bind();
  await openView(target("five.md"));
  assert.equal(requests.at(-1).cachedEditor, undefined);
  remote.onOpen = () => {
    window.dispatchEvent(new Event("work-system:unauthenticated"));
  };
  await assert.rejects(openView(target("expired.md")), /another session/);
  assert.deepEqual(closed, ["view-2", "view-6"]);
});
test("rejects mismatched bodies and invalid reuse before a frame can mount", async (t) => {
  const { scope } = host(t);
  const { remote, closed } = transport(t, scope);
  remote.onOpen = (result) => {
    result.resource.text = "bad";
  };
  await assert.rejects(openView(target("one.md")), /verification/);
  remote.onOpen = undefined;
  await openView(target("two.md"));
  remote.onOpen = (result) => {
    result.resource.uri = "ui://notes/other.html";
  };
  await assert.rejects(openView(target("three.md")), /verification/);
  remote.onOpen = (result) => {
    result.hostContext.member.id = "other";
  };
  await assert.rejects(openView(target("four.md")), /another session/);
  assert.deepEqual(closed, ["view-1", "view-3", "view-4"]);
});
test("only a legacy schema rejection retries without the hint and tool HTML is never reused", async (t) => {
  const { scope } = host(t);
  const { remote, requests } = transport(t, scope);
  const first = await openView(target("one.md"));
  remote.onOpen = (result, input) => {
    if (input.cachedEditor)
      return Response.json(
        {
          error: {
            code: "invalid_input",
            message: 'Unrecognized key: "cachedEditor"',
          },
        },
        { status: 400 },
      );
    delete result.editor;
  };
  assert.equal((await openView(target("two.md"))).resource.text, remote.text);
  assert.equal(requests.length, 3);
  const { editor, ...view } = first;
  const dynamic = { ...view, toolName: "render" };
  assert.equal(
    editorResponse(dynamic, { sha256: editor.sha256, uri, releaseId: "v1" }),
    dynamic,
  );
});
test("handler metadata shares requests per project and release, and rechecks the observed tree and defaults", async (t) => {
  const { client, scope } = host(t);
  const calls = [];
  const choice = (name, project = "project", paths = [name]) =>
    chooseFile(
      projectResource(project, name, true),
      undefined,
      paths,
      scope.member,
    );
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url.split("/").at(-1));
    const p = scope.plugin;
    if (url.endsWith("/plugin.get")) return Response.json(p);
    assert.equal(url, "/api/commands/projects.files.customTypes");
    return Response.json({
      types: [
        {
          ...p.fileTypes[0],
          pluginId: p.id,
          pluginName: p.name,
          releaseId: p.activeReleaseId,
          isDefault: true,
        },
      ],
    });
  });
  const views = await Promise.all([choice("a.md"), choice("b.MD")]);
  assert.deepEqual(
    views.map((v) => v.pluginId),
    ["notes", "notes"],
  );
  assert.equal(await choice("missing.md", "project", []), null);
  assert.deepEqual(calls, ["projects.files.customTypes"]);
  await choice("x.md", "elsewhere");
  scope.plugin = plugin("replacement", "v2");
  refreshHandlers(client, scope.workspace, scope.member);
  assert.equal((await choice("next.md")).pluginId, "replacement");
  assert.equal((await choice("next2.md")).pluginId, "replacement");
  assert.deepEqual(calls.slice(1), [
    "projects.files.customTypes",
    "projects.files.customTypes",
    "plugin.get",
  ]);
  window.dispatchEvent(new Event("work-system:reconnected"));
  await choice("again.md");
  assert.equal(calls.length, 6);
  await assert.rejects(
    projectTypes("project", undefined, "other"),
    /active workspace/,
  );
});
test("invalidation cancels in-flight type reads and never marks a stale response fresh", async (t) => {
  const { client, scope } = host(t);
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 1) {
      started.resolve();
      await pending.promise;
    }
    return Response.json({ types: [] });
  });
  const first = projectTypes("project");
  await started.promise;
  refreshHandlers(client, scope.workspace, scope.member);
  pending.resolve();
  await assert.rejects(first);
  await projectTypes("project");
  assert.equal(calls, 2);
});
test("storage denial and oversized entries cannot prevent bounded memory reuse", async () => {
  const cache = new EditorStorage();
  const value = await fingerprint("editor");
  for (let i = 0; i <= 32; i++) cache.keep(String(i), value, true);
  assert.equal(await cache.get("0"), undefined);
  assert.equal(await cache.get("1"), value);
  cache.keep("oversized", { ...value, size: 129 * 1024 * 1024 }, false);
  assert.equal(await cache.get("oversized"), undefined);
});
