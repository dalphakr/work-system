import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("plugin file output", async (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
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
  ])
    globalThis[key] = dom.window[key];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(async () => {
    await vite.close();
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { act } = await import("react");
  const { presentOutput } = await vite.ssrLoadModule(
    "/src/features/plugins/file-output.tsx",
  );
  const bytes = Buffer.from([0, 127, 128, 255]);
  const file = new File([bytes], "export/사본.pdf");
  const source = { projectId: "p", path: "Reports/Budget.xlsx" };
  const view = {
    hostContext: { file: source, member: { id: "m" }, workspace: { id: "w" } },
  };
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:4000",
      token: "fixture",
    }),
  };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const input = JSON.parse(init.body);
    requests.push([url.pathname, input, init.signal]);
    return Response.json({ path: input.path });
  });
  const button = (name) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === name,
    );
  const dialog = () => document.querySelector('[role="dialog"]');
  const input = () => dialog().querySelector("input");
  await t.test(
    "a pinned or non-project source cannot present an export",
    async () => {
      for (const original of [
        undefined,
        { attachment: true },
        { ...source, ref: "fixed" },
      ]) {
        await assert.rejects(
          presentOutput({
            view: { hostContext: { ...view.hostContext, file: original } },
            file,
            project: true,
            signal: new AbortController().signal,
            check() {},
            async verify() {},
          }),
          { code: "forbidden" },
        );
        assert.equal(dialog(), null);
        assert.deepEqual(requests, []);
      }
    },
  );

  const open = async (t, options = {}) => {
    requests.length = 0;
    const controller = new AbortController();
    const request = {
      view,
      file,
      project: true,
      signal: controller.signal,
      check: t.mock.fn(),
      verify: t.mock.fn(async () => {}),
      download: t.mock.fn(),
      ...options,
    };
    let result;
    await act(async () => {
      result = presentOutput(request);
    });
    t.after(async () => {
      await act(async () => controller.abort());
      assert.equal(dialog(), null);
    });
    assert.match(dialog().textContent, /Export file/);
    assert.doesNotMatch(dialog().textContent, /Install|Open in|Get .*Craft/i);
    assert.equal(dialog().querySelector("a"), null);
    return { request, result, controller };
  };

  await t.test(
    "project confirmation rechecks access and submits one separate copy",
    async (t) => {
      const { request, result } = await open(t);
      assert.equal(input().value, "Reports/사본.pdf");
      assert.equal(requests.length, 0);
      const save = button("Save to project");
      await act(async () => {
        save.click();
        save.click();
      });
      assert.equal(request.verify.mock.callCount(), 1);
      assert.equal(request.check.mock.callCount(), 2);
      assert.deepEqual(requests, [
        [
          "/api/commands/local.files.export",
          {
            projectId: "p",
            expectedMemberId: "m",
            expectedWorkspaceId: "w",
            sourcePath: source.path,
            path: "Reports/사본.pdf",
            blob: bytes.toString("base64"),
          },
          request.signal,
        ],
      ]);
      assert.equal(request.download.mock.callCount(), 0);
      assert.deepEqual(await result, { accepted: true });
    },
  );

  await t.test(
    "download uses the leaf name without a local write",
    async (t) => {
      const { request, result } = await open(t, { project: false });
      assert.equal(button("Save to project"), undefined);
      assert.equal(input().value, "사본.pdf");
      await act(async () => button("Download").click());
      assert.deepEqual(request.download.mock.calls[0].arguments, [
        file,
        "사본.pdf",
      ]);
      assert.equal(request.verify.mock.callCount(), 0);
      assert.deepEqual(requests, []);
      assert.deepEqual(await result, { accepted: true });
    },
  );

  await t.test(
    "a failed grant check leaves the dialog open without a fallback",
    async (t) => {
      const { request, result } = await open(t, {
        verify: async () => {
          throw new Error("Access revoked.");
        },
      });
      await act(async () => button("Save to project").click());
      assert.equal(
        dialog().querySelector('[role="alert"]').textContent,
        "Access revoked.",
      );
      assert.equal(request.download.mock.callCount(), 0);
      assert.deepEqual(requests, []);
      assert.equal(dialog().querySelector("a"), null);
      await act(async () => button("Cancel").click());
      assert.deepEqual(await result, { accepted: false });
    },
  );

  await t.test(
    "same path leaves the original intact and cancel declines the export",
    async (t) => {
      const { request, result } = await open(t, {
        file: new File([bytes], "Budget.xlsx"),
      });
      await act(async () => button("Save to project").click());
      assert.match(
        dialog().querySelector('[role="alert"]').textContent,
        /different name/,
      );
      await act(async () => button("Cancel").click());
      assert.deepEqual(await result, { accepted: false });
      assert.equal(request.download.mock.callCount(), 0);
      assert.deepEqual(requests, []);
    },
  );

  await t.test(
    "aborting during verification cancels a pending save",
    async (t) => {
      const grant = Promise.withResolvers();
      const { controller, result } = await open(t, {
        verify: () => grant.promise,
      });
      await act(async () => button("Save to project").click());
      assert.ok(button("Save to project").disabled);
      await act(async () => controller.abort());
      assert.deepEqual(await result, { accepted: false });
      await act(async () => grant.resolve());
      assert.deepEqual(requests, []);
    },
  );
});
