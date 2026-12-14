import assert from "node:assert/strict";
import test from "node:test";
import {
  pluginBridge,
  pluginBridgeResults,
  pluginCommands,
} from "../src/plugins.ts";

test("PB-13: work-system/links.resolve allows conversation: true on inaccessible conversation misses", () => {
  const result = pluginBridgeResults["work-system/links.resolve"];
  assert.deepEqual(
    result.parse({ items: [{ found: false, conversation: true }] }),
    { items: [{ found: false, conversation: true }] },
  );
  assert.equal(
    result.safeParse({ items: [{ found: false, conversation: false }] }).success,
    false,
  );
});

test("PB-11: work-system/open and work-system/contextMenu allow element: 'button'", () => {
  assert.deepEqual(
    pluginBridge["work-system/open"].parse({
      target: "https://example.test",
      element: "button",
      gesture: "click",
    }),
    {
      target: "https://example.test",
      element: "button",
      gesture: "click",
    },
  );
  assert.deepEqual(
    pluginBridge["work-system/contextMenu"].parse({
      target: "https://example.test",
      element: "button",
      x: 10,
      y: 20,
    }),
    {
      target: "https://example.test",
      element: "button",
      x: 10,
      y: 20,
    },
  );
});

test("PB-12: work-system/picker.key accepts Backspace and mention search accepts viewId for file views", () => {
  assert.deepEqual(
    pluginBridge["work-system/picker.key"].parse({
      pickerId: "p1",
      key: "Backspace",
    }),
    { pickerId: "p1", key: "Backspace" },
  );
  const viewId = "11111111-1111-4111-8111-111111111111";
  const pluginId = "22222222-2222-4222-8222-222222222222";
  const releaseId = "33333333-3333-4333-8333-333333333333";
  assert.deepEqual(
    pluginCommands.getMentionSource.input.parse({ viewId, pluginId, releaseId }),
    { viewId, pluginId, releaseId },
  );
  assert.deepEqual(
    pluginCommands.searchMentions.input.parse({
      viewId,
      pluginId,
      releaseId,
      query: "acme",
    }),
    { viewId, pluginId, releaseId, query: "acme" },
  );
});
