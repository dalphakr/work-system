import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { readDocument, writeDocument } from "./src/document.ts";
import {
  removeAttachmentNodes,
  reserveAttachmentUploads,
} from "./src/media-insertion.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: {
      content: "inline*",
      attrs: { sourceBlock: { default: null } },
    },
    text: { group: "inline" },
    hardBreak: { inline: true, group: "inline", selectable: false },
    attachmentUpload: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: {
        id: { default: "" },
        label: { default: "" },
      },
    },
    rawInline: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: {
        raw: { default: "" },
        label: { default: "" },
        path: { default: "" },
        wiki: { default: false },
      },
    },
    image: {
      inline: true,
      group: "inline",
      attrs: {
        src: {},
        alt: { default: "" },
        title: { default: null },
        sourceImage: { default: null },
      },
    },
  },
});

function createFakeEditor(doc) {
  let state = EditorState.create({ doc });
  const listeners = new Map();
  const emit = (event, payload) => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  };
  const editor = {
    isDestroyed: false,
    isEditable: true,
    schema,
    get state() {
      return state;
    },
    view: {
      dispatch(tr) {
        state = state.apply(tr);
        emit("transaction", { transaction: tr, appendedTransactions: [] });
      },
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    chain() {
      let addToHistory = true;
      return {
        setMeta(key, value) {
          if (key === "addToHistory") addToHistory = value;
          return this;
        },
        insertContentAt(selection, content) {
          const from =
            typeof selection === "number" ? selection : selection.from;
          const to = typeof selection === "number" ? selection : selection.to;
          const nodes = content.map((item) => schema.nodeFromJSON(item));
          const tr = state.tr.replaceWith(from, to, nodes);
          if (!addToHistory) tr.setMeta("addToHistory", false);
          return {
            run() {
              editor.view.dispatch(tr);
              return true;
            },
          };
        },
      };
    },
  };
  return editor;
}

test("writeDocument omits in-flight attachmentUpload placeholders and redundant breaks", () => {
  const idA = "0194f000-0000-7000-8000-000000000001";
  const idB = "0194f000-0000-7000-8000-000000000002";
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "attachmentUpload", attrs: { id: idA, label: "first.pdf" } },
          { type: "hardBreak" },
          {
            type: "rawInline",
            attrs: {
              path: `attachment://${idB}`,
              label: "second.md",
              raw: `[second.md](attachment://${idB})`,
            },
          },
        ],
      },
    ],
  });
  assert.equal(
    writeDocument(readDocument(""), doc),
    `[second.md](attachment://${idB})`,
  );

  const onlyUploading = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "attachmentUpload", attrs: { id: idA, label: "first.pdf" } },
          { type: "hardBreak" },
          { type: "attachmentUpload", attrs: { id: idB, label: "second.md" } },
        ],
      },
    ],
  });
  assert.equal(writeDocument(readDocument(""), onlyUploading), "");
});

test("reserveAttachmentUploads preserves order across out-of-order completion and cleans up on cancel", () => {
  const idA = "0194f000-0000-7000-8000-000000000011";
  const idB = "0194f000-0000-7000-8000-000000000012";
  const idC = "0194f000-0000-7000-8000-000000000013";
  const editor = createFakeEditor(
    schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph" }],
    }),
  );
  const placement = reserveAttachmentUploads(editor);
  assert.equal(
    placement.place([
      { id: idA, label: "a.pdf" },
      { id: idB, label: "b.txt" },
      { id: idC, label: "c.png" },
    ]),
    true,
  );
  assert.equal(writeDocument(readDocument(""), editor.state.doc), "");

  // Second file finishes before first.
  assert.equal(
    placement.resolve(idB, {
      kind: "link",
      uri: `attachment://${idB}`,
      label: "b.txt",
    }),
    true,
  );
  assert.equal(
    writeDocument(readDocument(""), editor.state.doc),
    `[b.txt](attachment://${idB})`,
  );

  // Third file is cancelled and removed.
  assert.equal(placement.remove(idC), true);

  // First file finishes later and stays before second with its break preserved.
  assert.equal(
    placement.resolve(idA, {
      kind: "link",
      uri: `attachment://${idA}`,
      label: "a.pdf",
    }),
    true,
  );
  const childTypes = [];
  editor.state.doc.firstChild.forEach((child) => {
    childTypes.push(child.type.name);
  });
  assert.deepEqual(childTypes, ["rawInline", "hardBreak", "rawInline"]);
  assert.equal(
    writeDocument(readDocument(""), editor.state.doc),
    `[a.pdf](attachment://${idA}) [b.txt](attachment://${idB})`,
  );
});

test("removeAttachmentNodes removes expired link and image attachments cleanly", () => {
  const goneLink = "0194f000-0000-7000-8000-000000000021";
  const goneImage = "0194f000-0000-7000-8000-000000000022";
  const editor = createFakeEditor(
    schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Read this first " },
            {
              type: "rawInline",
              attrs: {
                path: `attachment://${goneLink}`,
                label: "gone.txt",
                raw: `[gone.txt](attachment://${goneLink})`,
              },
            },
            { type: "hardBreak" },
            {
              type: "image",
              attrs: {
                src: `attachment://${goneImage}`,
                alt: "gone.png",
              },
            },
          ],
        },
      ],
    }),
  );

  assert.equal(removeAttachmentNodes(editor, goneImage), true);
  assert.equal(
    writeDocument(readDocument(""), editor.state.doc),
    `Read this first [gone.txt](attachment://${goneLink})`,
  );
  assert.equal(removeAttachmentNodes(editor, goneLink), true);
  assert.equal(
    writeDocument(readDocument(""), editor.state.doc),
    "Read this first",
  );
});
