import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  listDevWidgets,
  openDevWidget,
} from "../src/features/plugins/dev-widget-source.ts";

const scope = {
  threadId: "thread-1",
  answerId: "answer-1",
  expectedMemberId: "member-1",
};
const widget = {
  id: randomUUID(),
  pluginId: randomUUID(),
  releaseId: randomUUID(),
  pluginName: "slides",
  toolName: "layout",
  resource: "ui://slides/layout",
};
const payload = {
  ...widget,
  resource: {
    uri: widget.resource,
    mimeType: "text/html",
    text: "<p>Local card</p>",
  },
  input: { slide: 1 },
  result: { content: [], _meta: { private: "for the child only" } },
  csp: { resourceDomains: [], connectDomains: [], frameDomains: [] },
};
test("reply metadata never contains the widget payload and open addresses the exact local answer", async () => {
  const signal = new AbortController().signal;
  const descriptors = await listDevWidgets(
    scope,
    signal,
    async (name, input) => {
      assert.equal(name, "local.plugin.listDevWidgets");
      assert.deepEqual(input, scope);
      return {
        widgets: [{ ...widget, input: payload.input, result: payload.result }],
      };
    },
  );
  assert.deepEqual(descriptors, [widget]);
  const opened = await openDevWidget(
    scope,
    widget,
    signal,
    async (name, input) => {
      assert.equal(name, "local.plugin.openDevWidget");
      assert.deepEqual(input, { ...scope, id: widget.id });
      return payload;
    },
  );
  assert.deepEqual(opened.result, payload.result);
  for (const changed of [
    { id: randomUUID() },
    { pluginId: randomUUID() },
    { releaseId: randomUUID() },
    { toolName: "differentTool" },
    { pluginName: "differentPlugin" },
    { resource: { ...payload.resource, uri: "ui://slides/other" } },
  ])
    await assert.rejects(
      openDevWidget(scope, widget, signal, async () => ({
        ...payload,
        ...changed,
      })),
      /no longer available/,
    );
});
test("an unloaded or late result cannot reach a new device or reply", async () => {
  const lifetime = new AbortController();
  const pending = Promise.withResolvers();
  const result = openDevWidget(
    scope,
    widget,
    lifetime.signal,
    () => pending.promise,
  );
  lifetime.abort();
  pending.resolve(payload);
  await assert.rejects(result, { name: "AbortError" });
  await assert.rejects(
    openDevWidget(scope, widget, new AbortController().signal, async () => {
      throw Error("not_found");
    }),
    /not_found/,
  );
});
