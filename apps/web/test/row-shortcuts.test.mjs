import assert from "node:assert/strict";
import test from "node:test";
import {
  isEditableShortcutTarget,
  singleKeyRowAction,
} from "../src/features/conversations/row-shortcuts.ts";

function fakeElement({
  tag = "div",
  contentEditable = false,
  matches = [],
} = {}) {
  const matched = new Set([tag, ...matches]);
  return {
    isContentEditable: contentEditable,
    closest(selector) {
      const parts = selector.split(",").map((s) => s.trim());
      return parts.some((part) => matched.has(part)) ? this : null;
    },
  };
}

test("05 F/A/C single-key shortcuts fire only on non-editable focused rows", () => {
  const row = fakeElement({ tag: "div" });
  const button = fakeElement({ tag: "button" });
  const input = fakeElement({ tag: "input" });
  const textarea = fakeElement({ tag: "textarea" });
  const proseMirror = fakeElement({
    tag: "div",
    contentEditable: true,
    matches: [".ProseMirror"],
  });
  const menu = fakeElement({ tag: "div", matches: ["[role='menu']"] });

  assert.equal(isEditableShortcutTarget(row), false);
  assert.equal(isEditableShortcutTarget(button), false);
  assert.equal(isEditableShortcutTarget(input), true);
  assert.equal(isEditableShortcutTarget(textarea), true);
  assert.equal(isEditableShortcutTarget(proseMirror), true);
  assert.equal(isEditableShortcutTarget(menu), true);

  // Follow (F) and Save for later (A) on any thread row.
  assert.equal(singleKeyRowAction({ key: "f", target: row }), "follow");
  assert.equal(singleKeyRowAction({ key: "F", target: button }), "follow");
  assert.equal(singleKeyRowAction({ key: "a", target: row }), "later");
  assert.equal(singleKeyRowAction({ key: "A", target: button }), "later");

  // Complete (C) fires only on Later rows.
  assert.equal(singleKeyRowAction({ key: "c", target: row }), null);
  assert.equal(
    singleKeyRowAction({ key: "c", target: row }, { hasLaterCompletion: true }),
    "complete",
  );
  assert.equal(
    singleKeyRowAction({ key: "C", target: row }, { hasLaterCompletion: true }),
    "complete",
  );

  // Modifiers, IME composition, and editable targets block single-key shortcuts.
  assert.equal(
    singleKeyRowAction({ key: "f", metaKey: true, target: row }),
    null,
  );
  assert.equal(
    singleKeyRowAction({ key: "a", ctrlKey: true, target: row }),
    null,
  );
  assert.equal(
    singleKeyRowAction({ key: "f", altKey: true, target: row }),
    null,
  );
  assert.equal(
    singleKeyRowAction({ key: "f", isComposing: true, target: row }),
    null,
  );
  assert.equal(singleKeyRowAction({ key: "f", target: input }), null);
  assert.equal(singleKeyRowAction({ key: "a", target: textarea }), null);
  assert.equal(
    singleKeyRowAction(
      { key: "c", target: proseMirror },
      { hasLaterCompletion: true },
    ),
    null,
  );
  assert.equal(singleKeyRowAction({ key: "f", target: menu }), null);
});
