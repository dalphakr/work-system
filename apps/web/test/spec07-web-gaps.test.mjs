import assert from "node:assert/strict";
import test from "node:test";
import { rowInput } from "../src/features/plugins/file-row.ts";
import {
  classify,
  resolveLinkMetadata,
} from "../src/features/plugins/link-metadata.ts";

test("PB-13: classify and resolveLinkMetadata return { found: false, conversation: true } for inaccessible conversation URLs", async () => {
  const origin = "https://workspace.test";
  // Thread URL that server says not found -> conversation: true
  const resolved = await resolveLinkMetadata(
    {
      targets: [
        "thread://00000000-0000-4000-8000-000000000001",
        `${origin}/#/thread/00000000-0000-4000-8000-000000000002`,
        `${origin}/#/channel/00000000-0000-4000-8000-000000000003`,
        `${origin}/threads/00000000-0000-4000-8000-000000000004`,
        `${origin}/channels/00000000-0000-4000-8000-000000000005`,
      ],
    },
    "11111111-1111-4111-8111-111111111111",
    origin,
    new AbortController().signal,
    async () => ({ found: false }),
    async (targets) => ({ items: targets.map(() => ({ found: false })) }),
  );
  assert.deepEqual(resolved.items, [
    { found: false, conversation: true },
    { found: false, conversation: true },
    { found: false, conversation: true },
    { found: false, conversation: true },
    { found: false, conversation: true },
  ]);
  // Malformed thread:// URL is still a conversation miss
  assert.deepEqual(classify("thread://", origin), {
    found: false,
    conversation: true,
  });
});

test("PB-11: rowInput supports element: 'button' and fileRow right-click contextMenu", () => {
  const inputs = rowInput(() => 100);
  // element: "button"
  const btn = { target: "https://example.test", element: "button" };
  inputs.observe("click", null, btn);
  assert.equal(
    inputs.consumeReference(
      "work-system/open",
      { ...btn, gesture: "click" },
      true,
    ).target,
    "https://example.test",
  );

  // fileRow contextMenu
  const location = {
    type: "file",
    projectId: "11111111-1111-4111-8111-111111111111",
    path: "docs/plan.md",
    source: "local",
  };
  inputs.observe("contextMenu", JSON.stringify(location), null, 45, 72);
  // Chromium may emit release right after contextmenu before postMessage arrives
  inputs.observe("release", null);
  assert.equal(typeof inputs.consumeFileRowMenu, "function");
  const consumed = inputs.consumeFileRowMenu(
    { target: location, element: "fileRow", x: 45, y: 72 },
    true,
  );
  assert.deepEqual(consumed.target, location);
  assert.deepEqual(consumed.point, { x: 45, y: 72 });
});
