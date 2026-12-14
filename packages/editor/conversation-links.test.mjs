import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  applyConversationLink,
  dropConversationLink,
  isAllowedLinkUrl,
  pasteMarkdownOrConversationLink,
} from "./src/conversation-links.ts";
import { readDocument, writeDocument } from "./src/document.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: { sourceBlock: { default: null } },
    },
    codeBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      attrs: {
        sourceBlock: { default: null },
        language: { default: null },
        meta: { default: null },
      },
    },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true, selectable: false },
  },
  marks: {
    bold: {},
    italic: {},
    code: {},
    link: {
      attrs: { href: {}, title: { default: null } },
    },
  },
});

function createEditor(initialMarkdown = "") {
  const source = readDocument(initialMarkdown);
  const doc = schema.nodeFromJSON(source.content);
  const emitter = new EventEmitter();

  const editor = Object.assign(emitter, {
    schema,
    state: EditorState.create({ schema, doc }),
    isDestroyed: false,
    isActive(name) {
      const { $from, empty, from, to } = editor.state.selection;
      if (schema.nodes[name]) return $from.parent.type.name === name;
      if (schema.marks[name]) {
        if (empty) {
          return (editor.state.storedMarks ?? $from.marks()).some(
            (mark) => mark.type.name === name,
          );
        }
        return editor.state.doc.rangeHasMark(from, to, schema.marks[name]);
      }
      return false;
    },
    view: {
      dispatch(tr) {
        editor.state = editor.state.apply(tr);
        emitter.emit("transaction", {
          transaction: tr,
          appendedTransactions: [],
        });
      },
    },
    commands: {
      setLink({ href }) {
        const { from, to } = editor.state.selection;
        const tr = editor.state.tr.addMark(
          from,
          to,
          schema.marks.link.create({ href, title: null }),
        );
        editor.view.dispatch(tr);
        return true;
      },
    },
    destroy() {
      editor.isDestroyed = true;
      emitter.emit("destroy");
    },
    markdown() {
      return writeDocument(readDocument(""), editor.state.doc);
    },
    select(from, to = from) {
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, from, to),
        ),
      );
    },
  });
  return editor;
}

function transfer(data) {
  return {
    getData(type) {
      return data[type] ?? "";
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const PUBLIC_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const DM_CHANNEL_ID = "33333333-3333-4333-8333-333333333333";
const PUBLIC_CHANNEL_ID = "44444444-4444-4444-8444-444444444444";

test("isAllowedLinkUrl accepts valid thread references for links but rejects them for images", () => {
  assert.equal(isAllowedLinkUrl(`thread://${PUBLIC_ID}`), true);
  assert.equal(isAllowedLinkUrl(`thread://${PUBLIC_ID}`, true), false);
  assert.equal(isAllowedLinkUrl("thread://not-a-uuid"), false);
  assert.equal(isAllowedLinkUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedLinkUrl("https://workspace.test/threads/1"), true);
});

test("pasting a thread URL stores Private conversation until resolved, then updates to the first line", async () => {
  const editor = createEditor();
  const deferred = Promise.withResolvers();
  const resolver = (target) => {
    if (target === `https://workspace.test/threads/${PUBLIC_ID}`) {
      return {
        href: `thread://${PUBLIC_ID}`,
        placeholder: "Private conversation",
        resolve: () => deferred.promise,
      };
    }
  };

  const handled = pasteMarkdownOrConversationLink(
    editor,
    transfer({ "text/plain": `https://workspace.test/threads/${PUBLIC_ID}` }),
    resolver,
  );
  assert.equal(handled, true);
  assert.equal(
    editor.markdown(),
    `[Private conversation](thread://${PUBLIC_ID})`,
  );

  deferred.resolve("Release checklist");
  await flush();
  assert.equal(editor.markdown(), `[Release checklist](thread://${PUBLIC_ID})`);
});

test("editing or deleting the pending link cancels the async label update, while surrounding edits still update it", async () => {
  const edited = createEditor();
  const d1 = Promise.withResolvers();
  let aborted1 = false;
  const resolve1 = () => ({
    href: `thread://${PUBLIC_ID}`,
    placeholder: "Private conversation",
    resolve: (signal) => {
      signal.addEventListener("abort", () => {
        aborted1 = true;
      });
      return d1.promise;
    },
  });
  pasteMarkdownOrConversationLink(
    edited,
    transfer({ "text/plain": `https://workspace.test/threads/${PUBLIC_ID}` }),
    resolve1,
  );
  // User selects part of the link text and types a custom label before resolution arrives.
  edited.select(8, 21);
  edited.view.dispatch(edited.state.tr.insertText(" note"));
  assert.equal(aborted1, true);
  d1.resolve("Public title");
  await flush();
  assert.equal(edited.markdown(), `[Private note](thread://${PUBLIC_ID})`);

  const deleted = createEditor();
  const d2 = Promise.withResolvers();
  pasteMarkdownOrConversationLink(
    deleted,
    transfer({ "text/plain": `https://workspace.test/threads/${PUBLIC_ID}` }),
    () => ({
      href: `thread://${PUBLIC_ID}`,
      placeholder: "Private conversation",
      resolve: () => d2.promise,
    }),
  );
  deleted.view.dispatch(deleted.state.tr.delete(1, 21));
  d2.resolve("Public title");
  await flush();
  assert.equal(deleted.markdown(), "");

  const shifted = createEditor();
  const d3 = Promise.withResolvers();
  pasteMarkdownOrConversationLink(
    shifted,
    transfer({ "text/plain": `https://workspace.test/threads/${PUBLIC_ID}` }),
    () => ({
      href: `thread://${PUBLIC_ID}`,
      placeholder: "Private conversation",
      resolve: () => d3.promise,
    }),
  );
  // User inserts plain text before and after the link (outside the link mark).
  shifted.view.dispatch(shifted.state.tr.insertText("See ", 1));
  shifted.view.dispatch(
    shifted.state.tr.insert(
      shifted.state.doc.content.size - 1,
      schema.text("!"),
    ),
  );
  d3.resolve("Public title");
  await flush();
  assert.equal(
    shifted.markdown(),
    `See [Public title](thread://${PUBLIC_ID})!`,
  );

  // Extending the link mark's own text at its right boundary also cancels the update.
  const extended = createEditor();
  const d4 = Promise.withResolvers();
  pasteMarkdownOrConversationLink(
    extended,
    transfer({ "text/plain": `https://workspace.test/threads/${PUBLIC_ID}` }),
    () => ({
      href: `thread://${PUBLIC_ID}`,
      placeholder: "Private conversation",
      resolve: () => d4.promise,
    }),
  );
  extended.select(21);
  extended.view.dispatch(extended.state.tr.insertText("!"));
  d4.resolve("Public title");
  await flush();
  assert.equal(
    extended.markdown(),
    `[Private conversation!](thread://${PUBLIC_ID})`,
  );
});

test("dropping and link-command insertion apply the same rules and handle multiple out-of-order resolutions", async () => {
  const editor = createEditor("before  after");
  const d1 = Promise.withResolvers();
  const d2 = Promise.withResolvers();
  const resolver = (target) => {
    if (target.endsWith(PUBLIC_ID)) {
      return {
        href: `thread://${PUBLIC_ID}`,
        placeholder: "Private conversation",
        resolve: () => d1.promise,
      };
    }
    if (target.endsWith(OTHER_ID)) {
      return {
        href: `thread://${OTHER_ID}`,
        placeholder: "Private conversation",
        resolve: () => d2.promise,
      };
    }
    if (target.endsWith(DM_CHANNEL_ID)) {
      return {
        href: target,
        placeholder: "Private conversation",
        resolve: async () => undefined,
      };
    }
    if (target.endsWith(PUBLIC_CHANNEL_ID)) {
      return {
        href: target,
        placeholder: "Private conversation",
        resolve: async () => null,
      };
    }
  };

  // Drop between "before " (pos 8) and " after"
  const dropped = dropConversationLink(
    editor,
    transfer({
      "text/uri-list": `https://workspace.test/threads/${PUBLIC_ID}\r\n`,
    }),
    8,
    resolver,
  );
  assert.equal(dropped, true);
  assert.equal(
    editor.markdown(),
    `before [Private conversation](thread://${PUBLIC_ID}) after`,
  );

  // Paste two links at the end and resolve out of order.
  const multi = createEditor();
  pasteMarkdownOrConversationLink(
    multi,
    transfer({
      "text/plain": `First thread://${PUBLIC_ID} and second https://workspace.test/#/thread/${OTHER_ID}`,
    }),
    resolver,
  );
  assert.equal(
    multi.markdown(),
    `First [Private conversation](thread://${PUBLIC_ID}) and second [Private conversation](thread://${OTHER_ID})`,
  );
  d2.resolve("Second line");
  await flush();
  d1.resolve("First line");
  await flush();
  assert.equal(
    multi.markdown(),
    `First [First line](thread://${PUBLIC_ID}) and second [Second line](thread://${OTHER_ID})`,
  );
  assert.equal(
    editor.markdown(),
    `before [First line](thread://${PUBLIC_ID}) after`,
  );

  // Link command (Mod-K) with selected text for DM vs public channel.
  const cmd = createEditor("general");
  cmd.select(1, 8);
  assert.equal(
    applyConversationLink(
      cmd,
      `https://workspace.test/#/channel/${PUBLIC_CHANNEL_ID}`,
      "",
      resolver,
    ),
    true,
  );
  assert.equal(
    cmd.markdown(),
    `[Private conversation](https://workspace.test/#/channel/${PUBLIC_CHANNEL_ID})`,
  );
  await flush();
  assert.equal(
    cmd.markdown(),
    `[general](https://workspace.test/#/channel/${PUBLIC_CHANNEL_ID})`,
  );

  const dmCmd = createEditor("secret");
  dmCmd.select(1, 7);
  assert.equal(
    applyConversationLink(
      dmCmd,
      `https://workspace.test/#/channel/${DM_CHANNEL_ID}`,
      "",
      resolver,
    ),
    true,
  );
  await flush();
  assert.equal(
    dmCmd.markdown(),
    `[Private conversation](https://workspace.test/#/channel/${DM_CHANNEL_ID})`,
  );
});

test("external links and code blocks remain unchanged on paste and drop", () => {
  const editor = createEditor();
  const resolver = () => undefined;

  assert.equal(
    pasteMarkdownOrConversationLink(
      editor,
      transfer({ "text/plain": "https://example.com/threads/123" }),
      resolver,
    ),
    true,
  );
  assert.equal(editor.markdown(), "<https://example.com/threads/123>");

  assert.equal(
    dropConversationLink(
      editor,
      transfer({ "text/plain": "https://example.com/threads/123" }),
      1,
      resolver,
    ),
    false,
  );

  const codeEditor = createEditor("```\nhello\n```");
  codeEditor.select(2);
  assert.equal(
    pasteMarkdownOrConversationLink(
      codeEditor,
      transfer({ "text/plain": `https://workspace.test/threads/${PUBLIC_ID}` }),
      () => ({
        href: `thread://${PUBLIC_ID}`,
        placeholder: "Private conversation",
        resolve: async () => "Should not apply",
      }),
    ),
    false,
  );
});

test("marked block paste inserts the mapped Markdown once at the original cursor and ignores a changed source", async () => {
  const { takeTransferredBlocks } = await import("./src/block-transfer.ts");
  const editor = createEditor("");
  editor.isEditable = true;
  let source = readDocument("");
  const event = { preventDefault() {} };
  const getSource = () => source;
  const insert = (value) =>
    takeTransferredBlocks(
      editor,
      event,
      { read: () => value },
      getSource,
      false,
    );
  assert.equal(insert(undefined), false);
  const url = "/projects/FLOW/files/docs/a.md?ref=1234";
  const text = `[*Read*](<${url}> 'Go')`;
  assert.equal(insert(Promise.resolve(text)), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writeDocument(source, editor.state.doc), text);
  assert.equal(insert(Promise.resolve("stale text")), true);
  source = readDocument("another source");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(editor.state.doc.textContent, "Read");
});
