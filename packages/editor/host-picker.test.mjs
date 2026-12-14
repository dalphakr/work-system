import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { readDocument, writeDocument } from "./src/document.ts";
import { bindHostPicker } from "./src/host-picker.ts";

globalThis.cancelAnimationFrame = clearTimeout;

test("the app-only host leaves member and file pickers alone and replaces the complete CRM trigger", async () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph+" },
      paragraph: { content: "text*" },
      text: {},
    },
    marks: {
      preservedAddress: { attrs: { href: {}, title: { default: null } } },
    },
  });
  const editor = Object.assign(new EventEmitter(), {
    state: EditorState.create({ schema }),
    isActive: () => false,
    view: {
      dom: new EventTarget(),
      hasFocus: () => true,
      coordsAtPos: () => ({ left: 0, right: 0, top: 0, bottom: 16 }),
    },
    commands: {
      insertContentAt({ from, to }, content) {
        change(
          editor.state.tr.replaceWith(
            from,
            to,
            content.map((n) => schema.nodeFromJSON(n)),
          ),
        );
      },
    },
  });
  function change(transaction) {
    editor.state = editor.state.apply(transaction);
    editor.emit("transaction", { transaction });
  }
  const opened = [];
  const queries = [];
  const keys = [];
  const selection = Promise.withResolvers();
  const picker = bindHostPicker(
    editor,
    (input) => {
      opened.push(input.kind);
      return {
        result: selection.promise,
        update: (q) => queries.push(q),
        key: (k) => keys.push(k),
      };
    },
    "app",
  );
  try {
    for (const text of ["@", "[[", "$"]) {
      change(
        editor.state.tr.insertText(text, 1, editor.state.doc.content.size - 1),
      );
    }
    assert.deepEqual(opened, ["app"]);
    function key(name) {
      return picker.key({ key: name, isTrusted: true, preventDefault() {} });
    }
    assert.equal(key("ArrowRight"), true);
    change(editor.state.tr.insertText("한빛"));
    assert.deepEqual(queries, ["한빛"]);
    assert.equal(key("Enter"), true);
    assert.deepEqual(keys, ["ArrowRight", "Enter"]);
    const markdown =
      "[한빛](plugin://crm/company/ws-file%3A%2F%2FFLOW%2Fcompany)";
    selection.resolve(markdown);
    await selection.promise;
    assert.equal(writeDocument(readDocument(""), editor.state.doc), markdown);
    assert.equal(key("Enter"), false);
  } finally {
    picker.destroy();
  }
});
