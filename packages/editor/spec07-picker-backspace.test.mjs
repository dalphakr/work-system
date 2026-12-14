import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { bindHostPicker } from "./src/host-picker.ts";

globalThis.cancelAnimationFrame = clearTimeout;

test("PB-12: host-picker forwards Backspace key to active app picker", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*" },
      text: {},
    },
    marks: { link: { attrs: { href: {} } } },
  });
  const editor = Object.assign(new EventEmitter(), {
    state: EditorState.create({ schema }),
    isActive: () => false,
    view: {
      dom: new EventTarget(),
      hasFocus: () => true,
      coordsAtPos: () => ({ left: 0, right: 0, top: 0, bottom: 16 }),
    },
    commands: { insertContentAt() {} },
  });
  function change(transaction) {
    editor.state = editor.state.apply(transaction);
    editor.emit("transaction", { transaction });
  }
  const keys = [];
  let inSubmenu = true;
  const picker = bindHostPicker(
    editor,
    () => ({
      result: new Promise(() => {}),
      update() {},
      key: (k) => {
        keys.push(k);
        if (k === "Backspace" && inSubmenu) {
          inSubmenu = false;
          return true;
        }
        return false;
      },
    }),
    "app",
  );
  try {
    change(editor.state.tr.insertText("$", 1, 1));
    assert.equal(
      picker.key({ key: "Backspace", isTrusted: true, preventDefault() {} }),
      true,
    );
    assert.equal(
      picker.key({ key: "Backspace", isTrusted: true, preventDefault() {} }),
      false,
    );
    assert.deepEqual(keys, ["Backspace", "Backspace"]);
  } finally {
    picker.destroy();
  }
});
