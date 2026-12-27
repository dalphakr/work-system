import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { localRuntimeUnavailable } from "../src/features/local/client.ts";
import { reviewDevicePermission } from "../src/features/plugins/device-permission.ts";
import { deviceAllowEmbed } from "../src/features/plugins/embed-device-allow.ts";
import { embedLeases } from "../src/features/plugins/embed-lease.ts";
import { prepareFileEmbed } from "../src/features/plugins/file-embed.ts";
import { openView } from "../src/features/plugins/gateway.ts";

const project = {
  projectId: "project-a",
  path: "docs/안내.md",
  resourceUri: "ws-file://PRA/docs/%EC%95%88%EB%82%B4.md",
  name: "안내.md",
};
const company = "거래처/한빛.company";
const companyUri =
  "ws-file://PRA/%EA%B1%B0%EB%9E%98%EC%B2%98/%ED%95%9C%EB%B9%9B.company";
const companyEmbed = `![[${company}]]`;
const crm = {
  pluginId: "11111111-1111-4111-8111-111111111111",
  releaseId: "22222222-2222-4222-8222-222222222222",
};
const parent = {
  viewId: "parent-view",
  hostContext: {
    workspace: { id: "ws", name: "Workspace" },
    member: { id: "member-c", name: "James" },
    path: "/",
    file: project,
  },
};

function setupWindow(t, withLocalRuntime = true) {
  const previous = globalThis.window;
  globalThis.window = {
    location: new URL("https://workspace.test/"),
    ...(withLocalRuntime && {
      workSystemLocal: {
        discovery: async () => ({
          baseUrl: "http://127.0.0.1:43210",
          token: "fixture",
        }),
      },
    }),
  };
  t.after(() => {
    globalThis.window = previous;
  });
}

function mockFetch(t, config) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (rawUrl, init) => {
    const url = typeof rawUrl === "string" ? rawUrl : rawUrl.href;
    const name = url.split("/").at(-1);
    const input = init?.body ? JSON.parse(init.body) : {};
    calls.push({ name, input });
    if (name === "plugin.resolveRemoteFileEmbed") {
      return Response.json({
        projectId: project.projectId,
        filePath: company,
        resourceUri: companyUri,
        viewer: { ...crm, preview: { header: config.header ?? true } },
        remoteFileEmbed: {
          kind: "folder",
          markdown: companyEmbed,
          revision: "c".repeat(40),
          releaseId: crm.releaseId,
        },
      });
    }
    if (name === "plugin.get") {
      return Response.json({
        runOn: config.runOn ?? "device",
        displayName: "CRM",
      });
    }
    if (name === "local.plugin.deviceStatus") {
      return Response.json({
        pluginId: crm.pluginId,
        releaseId: config.statusReleaseId ?? crm.releaseId,
        pluginName: "crm",
        command: "node",
        args: ["server.mjs"],
        cwd: "",
        source: "Project A · plugins/crm",
        addedBy: "Jinsu Choi",
        globalStatus: "present",
        allowed: config.allowed ?? false,
        missingEnv: [],
      });
    }
    if (
      name === "local.plugin.open" ||
      name === "local.plugin.openServerHead"
    ) {
      return Response.json({
        ...crm,
        viewId: "child-view",
        hostViewId: "child-view",
        entrypoint: "preview",
        toolName: null,
        input: {},
        result: null,
        csp: { connectDomains: [], frameDomains: [], resourceDomains: [] },
        resource: {
          uri: "ui://crm/preview",
          mimeType: "text/html",
          text: "<main>Hanbit</main>",
        },
        hostContext: {
          workspace: { id: "ws", name: "Workspace" },
          member: { id: "member-c", name: "James" },
          path: "/",
          writable: false,
          canComment: false,
          file: {
            ...project,
            path: company,
            name: "한빛.company",
            resourceUri: companyUri,
            writable: false,
          },
        },
      });
    }
    if (name === "plugin.open") {
      return Response.json(
        {
          error: {
            code: "local_folder_required",
            message: "Link a local folder to open this file.",
          },
        },
        { status: 409 },
      );
    }
    if (name === "plugin.viewStatus") {
      return Response.json({
        state: "active",
        writable: false,
        canComment: false,
        attachment: false,
      });
    }
    if (name === "local.plugin.closeView" || name === "plugin.closeView") {
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected command: ${name}`);
  });
  return calls;
}

test("a server plugin comparing a local HEAD opens through the device; a project ref opens through the server", async (t) => {
  setupWindow(t);
  const calls = mockFetch(t, {});
  const before = {
    source: "installed",
    pluginId: crm.pluginId,
    projectId: project.projectId,
    entrypoint: "preview",
    filePath: company,
    fileSource: "local",
    ref: "a".repeat(40),
  };
  const view = await openView({ ...before, refOrigin: { kind: "local-head" } });
  assert.equal(view.viewId, "child-view");
  assert.equal(view.hostViewId, undefined);
  await assert.rejects(
    openView({ ...before, refOrigin: { kind: "project" } }),
    { code: "local_folder_required" },
  );
  assert.deepEqual(
    calls.map((c) => [c.name, c.input.refOrigin.kind]),
    [
      ["local.plugin.openServerHead", "local-head"],
      ["plugin.open", "project"],
    ],
  );
});

test("device plugin embed without a linked local folder shows a file chip regardless of permission", async (t) => {
  setupWindow(t, true);
  for (const allowed of [false, true]) {
    const calls = mockFetch(t, { runOn: "device", allowed });
    const chips = [];
    const allows = [];
    const prepared = await prepareFileEmbed(
      companyEmbed,
      parent,
      { entrypoint: "file", fileSource: "remote", source: "installed" },
      [],
      new AbortController().signal,
      () => assert.fail("unexpected preview mount"),
      (file, name) => {
        chips.push({ file, name });
        return { mount() {}, close() {} };
      },
      undefined,
      {
        hasLocalFolder: async (projectId) => {
          assert.equal(projectId, project.projectId);
          return false;
        },
        deviceAllow: (info) => {
          allows.push(info);
          return { mount() {}, close() {} };
        },
      },
    );
    prepared.close();
    assert.equal(chips.length, 1);
    assert.equal(chips[0].name, "한빛.company");
    assert.equal(chips[0].file.entrypoint, "file");
    assert.equal(chips[0].file.filePath, company);
    assert.equal(allows.length, 0);
    assert.equal(
      calls.some((c) => c.name === "local.plugin.deviceStatus"),
      false,
    );
    assert.equal(
      calls.some((c) => c.name === "local.plugin.open"),
      false,
    );
  }
});

test("device plugin embed with a linked local folder and missing or outdated permission enters deviceAllow", async (t) => {
  setupWindow(t, true);
  for (const state of [
    { allowed: false, statusReleaseId: crm.releaseId },
    { allowed: true, statusReleaseId: "33333333-3333-4333-8333-333333333333" },
  ]) {
    const calls = mockFetch(t, { runOn: "device", ...state });
    const allows = [];
    const prepared = await prepareFileEmbed(
      companyEmbed,
      parent,
      { entrypoint: "file", fileSource: "remote", source: "installed" },
      [],
      new AbortController().signal,
      () => assert.fail("unexpected preview mount"),
      () => assert.fail("unexpected file chip"),
      undefined,
      {
        hasLocalFolder: async () => true,
        deviceAllow: (info) => {
          allows.push(info);
          return { mount() {}, close() {} };
        },
      },
    );
    prepared.close();
    assert.equal(allows.length, 1);
    assert.equal(allows[0].pluginId, crm.pluginId);
    assert.equal(allows[0].pluginName, "crm");
    assert.equal(allows[0].displayName, "CRM");
    assert.equal(allows[0].fileName, "한빛.company");
    assert.equal(allows[0].header, true);
    assert.equal(allows[0].memberId, "member-c");
    assert.deepEqual(prepared.viewer, {
      pluginId: crm.pluginId,
      displayName: "CRM",
    });
    assert.equal(
      calls.some((c) => c.name === "local.plugin.open"),
      false,
    );
  }
});

test("device plugin embed with a linked local folder and existing permission opens Preview", async (t) => {
  setupWindow(t, true);
  const calls = mockFetch(t, { runOn: "device", allowed: true });
  const mounts = [];
  const prepared = await prepareFileEmbed(
    companyEmbed,
    parent,
    { entrypoint: "file", fileSource: "remote", source: "installed" },
    [],
    new AbortController().signal,
    (_peer, _port, preview, child, _access, _ancestors, widget) => {
      mounts.push({ preview, child, widget });
      return () => {};
    },
    () => assert.fail("unexpected file chip"),
    undefined,
    {
      hasLocalFolder: async () => true,
      deviceAllow: () => assert.fail("unexpected deviceAllow"),
    },
  );
  prepared.mount({}, {});
  prepared.close();
  await setImmediate();
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].child.viewId, "child-view");
  assert.equal(mounts[0].widget.name, "한빛.company");
  assert.equal(
    calls.some((c) => c.name === "local.plugin.open"),
    true,
  );
});

test("device plugin embed falls through to permission check when folder lookup fails", async (t) => {
  setupWindow(t, true);
  mockFetch(t, { runOn: "device", allowed: false });
  const allows = [];
  const prepared = await prepareFileEmbed(
    companyEmbed,
    parent,
    { entrypoint: "file", fileSource: "remote", source: "installed" },
    [],
    new AbortController().signal,
    () => assert.fail("unexpected preview mount"),
    () => assert.fail("unexpected file chip"),
    undefined,
    {
      hasLocalFolder: async () => {
        throw new Error("Folder lookup failed");
      },
      deviceAllow: (info) => {
        allows.push(info);
        return { mount() {}, close() {} };
      },
    },
  );
  prepared.close();
  assert.equal(allows.length, 1);
  assert.equal(allows[0].displayName, "CRM");
});

test("device plugin embed without local runtime keeps localRuntimeUnavailable", async (t) => {
  setupWindow(t, false);
  const calls = mockFetch(t, { runOn: "device", allowed: false });
  const prepared = await prepareFileEmbed(
    companyEmbed,
    parent,
    { entrypoint: "file", fileSource: "remote", source: "installed" },
    [],
    new AbortController().signal,
    () => assert.fail("unexpected preview mount"),
    () => assert.fail("unexpected file chip"),
    undefined,
    {
      hasLocalFolder: async () => assert.fail("unexpected folder lookup"),
      deviceAllow: () => assert.fail("unexpected deviceAllow"),
    },
  );
  const messages = [];
  prepared.mount(
    {},
    {
      postMessage: (msg) => messages.push(msg),
    },
  );
  prepared.close();
  assert.deepEqual(messages, [{ label: localRuntimeUnavailable }]);
  assert.equal(
    calls.some((c) => c.name === "local.plugin.deviceStatus"),
    false,
  );
});

test("server plugin embed with local_folder_required keeps showing file chip", async (t) => {
  setupWindow(t, true);
  mockFetch(t, { runOn: "server" });
  const chips = [];
  const prepared = await prepareFileEmbed(
    companyEmbed,
    parent,
    { entrypoint: "file", fileSource: "remote", source: "installed" },
    [],
    new AbortController().signal,
    () => assert.fail("unexpected preview mount"),
    (file, name) => {
      chips.push({ file, name });
      return { mount() {}, close() {} };
    },
    undefined,
    {
      hasLocalFolder: async () => assert.fail("unexpected folder lookup"),
      deviceAllow: () => assert.fail("unexpected deviceAllow"),
    },
  );
  prepared.close();
  assert.equal(chips.length, 1);
  assert.equal(chips[0].name, "한빛.company");
});

test("Review cancel stays on deviceAllow; Allow grants permission and reloads into Preview without exposing state to the guest", async (t) => {
  setupWindow(t, true);
  globalThis.window.setTimeout = () => 0;
  let allowed = false;
  const approvals = [];
  const mounts = [];
  const openedFiles = [];
  const heights = [];
  t.mock.method(globalThis, "fetch", async (rawUrl, init) => {
    const url = typeof rawUrl === "string" ? rawUrl : rawUrl.href;
    const name = url.split("/").at(-1);
    const input = init?.body ? JSON.parse(init.body) : {};
    if (name === "plugin.resolveRemoteFileEmbed") {
      return Response.json({
        projectId: project.projectId,
        filePath: company,
        resourceUri: companyUri,
        viewer: { ...crm, preview: { header: true } },
        remoteFileEmbed: {
          kind: "folder",
          markdown: companyEmbed,
          revision: "c".repeat(40),
          releaseId: crm.releaseId,
        },
      });
    }
    if (name === "plugin.get")
      return Response.json({ runOn: "device", displayName: "CRM" });
    if (name === "local.plugin.deviceStatus") {
      return Response.json({
        pluginId: crm.pluginId,
        releaseId: crm.releaseId,
        pluginName: "crm",
        command: "node",
        args: ["server.mjs"],
        cwd: "",
        source: "Project A · plugins/crm",
        addedBy: "Jinsu Choi",
        globalStatus: "present",
        allowed,
        missingEnv: [],
      });
    }
    if (name === "local.plugin.allow") {
      approvals.push(input);
      allowed = true;
      return Response.json({
        pluginId: crm.pluginId,
        releaseId: crm.releaseId,
        pluginName: "crm",
        command: "node",
        args: ["server.mjs"],
        cwd: "",
        source: "Project A · plugins/crm",
        addedBy: "Jinsu Choi",
        globalStatus: "present",
        allowed: true,
        missingEnv: [],
      });
    }
    if (
      name === "local.plugin.open" ||
      name === "local.plugin.openServerHead"
    ) {
      return Response.json({
        ...crm,
        viewId: "child-view",
        hostViewId: "child-view",
        entrypoint: "preview",
        toolName: null,
        input: {},
        result: null,
        csp: { connectDomains: [], frameDomains: [], resourceDomains: [] },
        resource: {
          uri: "ui://crm/preview",
          mimeType: "text/html",
          text: "<main>Hanbit</main>",
        },
        hostContext: {
          workspace: { id: "ws", name: "Workspace" },
          member: { id: "member-c", name: "James" },
          path: "/",
          writable: false,
          canComment: false,
          file: {
            ...project,
            path: company,
            name: "한빛.company",
            resourceUri: companyUri,
            writable: false,
          },
        },
      });
    }
    if (name === "plugin.viewStatus")
      return Response.json({
        state: "active",
        writable: false,
        canComment: false,
        attachment: false,
      });
    if (name === "local.plugin.closeView") return Response.json({ ok: true });
    throw new Error(`Unexpected command: ${name}`);
  });

  const guest = {};
  const leases = embedLeases(
    () => guest,
    "https://workspace.test",
    2,
    () => true,
  );
  t.after(() => leases.clear());
  let currentPrompt;
  let cancelPrompt;
  const prepare = () =>
    prepareFileEmbed(
      companyEmbed,
      parent,
      { entrypoint: "file", fileSource: "remote", source: "installed" },
      [],
      new AbortController().signal,
      (_peer, _port, preview, child, _access, _ancestors, widget) => {
        mounts.push({ preview, child, widget });
        return () => {};
      },
      () => assert.fail("unexpected file chip"),
      undefined,
      {
        hasLocalFolder: async () => true,
        deviceAllow: (allow) =>
          deviceAllowEmbed(allow, {
            widgetFrame: "main",
            dark: () => false,
            visible: () => true,
            subscribe: () => () => {},
            sizeChanged: (height) => heights.push(height),
            openWidgetFile: (location, action) =>
              openedFiles.push({ location, action }),
            reviewDevicePermission: async (input, signal) => {
              const review = new AbortController();
              cancelPrompt = () => review.abort();
              const lifetime = AbortSignal.any([signal, review.signal]);
              try {
                await reviewDevicePermission(
                  input.pluginId,
                  lifetime,
                  (prompt) => {
                    currentPrompt = prompt;
                  },
                  input.memberId,
                );
                return !lifetime.aborted;
              } catch {
                return false;
              } finally {
                currentPrompt = undefined;
                cancelPrompt = undefined;
              }
            },
          }),
      },
    );

  const initial = await prepare();
  const ticket = leases.issue(initial, prepare);
  // Guest receives only lease id and bootstrap URL, never permission state.
  assert.deepEqual(Object.keys(ticket).sort(), ["id", "url"]);
  assert.ok(!ticket.url.includes("CRM"));

  const navigations = [];
  const peer = {
    parent: guest,
    location: { replace: (url) => navigations.push(new URL(url)) },
  };
  leases.receive({
    source: peer,
    origin: "null",
    data: { embedClaim: ticket.id },
    ports: [],
  });
  assert.equal(navigations.length, 1);
  const [, firstProof] = navigations[0].hash.slice(1).split("/");
  const channel1 = new MessageChannel();
  t.after(() => {
    channel1.port1.close();
    channel1.port2.close();
  });
  const wrapperMessages = [];
  channel1.port2.onmessage = ({ data }) => wrapperMessages.push(data);
  leases.receive({
    source: peer,
    origin: "null",
    data: { embedBind: firstProof },
    ports: [channel1.port1],
  });
  await setImmediate();

  assert.deepEqual(wrapperMessages, [
    { hidden: false },
    {
      deviceAllow: {
        name: "crm",
        displayName: "CRM",
        fileName: "한빛.company",
        header: true,
        frame: "main",
        dark: false,
      },
    },
  ]);

  // Height updates and file header actions work in the allow state.
  channel1.port2.postMessage({ widgetHeight: 88 });
  channel1.port2.postMessage({ widgetAction: "default" });
  // The permission prompt does not have a readable view.
  channel1.port2.postMessage({ widgetAction: "download" });
  await setImmediate();
  assert.deepEqual(heights, [88]);
  assert.equal(openedFiles.length, 1);
  assert.equal(openedFiles[0].action, "default");

  // Click Review, then Cancel -> no approval, no reload, stays on deviceAllow.
  channel1.port2.postMessage({ reviewDevicePermission: true });
  await setImmediate();
  await setImmediate();
  assert.ok(currentPrompt);
  assert.equal(currentPrompt.status.command, "node");
  cancelPrompt();
  await setImmediate();
  await setImmediate();
  assert.equal(approvals.length, 0);
  assert.equal(navigations.length, 1);
  assert.equal(mounts.length, 0);

  // Click Review again, then Allow -> approves release and reloads into Preview.
  channel1.port2.postMessage({ reviewDevicePermission: true });
  await setImmediate();
  await setImmediate();
  assert.ok(currentPrompt);
  currentPrompt.allow();
  await setImmediate();
  await setImmediate();
  await setImmediate();
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].releaseId, crm.releaseId);
  assert.equal(navigations.length, 2);

  // Bind the reloaded trusted wrapper and confirm Preview mounts.
  const [, secondProof] = navigations[1].hash.slice(1).split("/");
  const channel2 = new MessageChannel();
  t.after(() => {
    channel2.port1.close();
    channel2.port2.close();
  });
  leases.receive({
    source: peer,
    origin: "null",
    data: { embedBind: secondProof },
    ports: [channel2.port1],
  });
  await setImmediate();
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].child.viewId, "child-view");
  assert.equal(mounts[0].widget.name, "한빛.company");
});

test("revoking visibility while Review is open aborts the review and hides the embed", async () => {
  let visible = true;
  let notify = () => {};
  let aborted = false;
  let reloads = 0;
  const allow = {
    pluginId: crm.pluginId,
    pluginName: "crm",
    displayName: "CRM",
    file: {
      pluginId: crm.pluginId,
      source: "installed",
      entrypoint: "file",
      fileSource: "remote",
      projectId: project.projectId,
      filePath: company,
    },
    fileName: "한빛.company",
    header: true,
    memberId: "member-c",
  };
  const embed = deviceAllowEmbed(allow, {
    widgetFrame: "main",
    dark: () => false,
    visible: () => visible,
    subscribe: (listener) => {
      notify = listener;
      return () => {};
    },
    sizeChanged: () => {},
    openWidgetFile: () => {},
    reviewDevicePermission: (_input, signal) =>
      new Promise((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve(true);
          },
          { once: true },
        );
      }),
  });
  const channel = new MessageChannel();
  const received = [];
  channel.port2.onmessage = ({ data }) => received.push(data);
  embed.mount({}, channel.port1, () => {
    reloads++;
  });
  channel.port2.postMessage({ reviewDevicePermission: true });
  await setImmediate();
  visible = false;
  notify();
  await setImmediate();
  assert.equal(aborted, true);
  assert.equal(reloads, 0);
  assert.deepEqual(received.at(-1), { hidden: true });
  embed.close();
  channel.port1.close();
  channel.port2.close();
});

test("a local dual-kind host rechecks the actual kind at each open and keeps it out of guest input", async (t) => {
  setupWindow(t);
  const fileTypes = ["file", "folder"].map((kind) => ({
    extension: "company",
    kind,
  }));
  const target = {
    projectId: project.projectId,
    pluginId: crm.pluginId,
    filePath: company,
    entrypoint: "file",
    fileSource: "local",
    source: "installed",
  };
  const checks = [];
  let regular = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const input = JSON.parse(init.body);
    if (String(url).endsWith("/local.files.info")) {
      assert.deepEqual(input, { projectId: target.projectId, path: company });
      return Response.json({ regular });
    }
    assert.equal(url, "/api/commands/plugin.open");
    assert.equal(input.fileTypes, undefined);
    checks.push(input.fileKind);
    return Response.json(
      {
        error: {
          code: "forbidden",
          message: "Stop after checking the request.",
        },
      },
      { status: 403 },
    );
  });
  const open = (types) =>
    openView(target, undefined, undefined, undefined, { fileTypes: types });
  await assert.rejects(open(fileTypes), { code: "forbidden" });
  regular = true;
  await assert.rejects(open(fileTypes), { code: "forbidden" });
  await assert.rejects(open(fileTypes.slice(0, 1)), { code: "forbidden" });
  assert.deepEqual(checks, ["folder", "file", undefined]);
});
