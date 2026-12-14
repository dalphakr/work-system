import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { bindSource } from "./src/document.ts";
import { openFileMentions, writeFileMentions } from "./src/file-mentions.ts";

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
      attrs: { sourceBlock: { default: null }, language: { default: null } },
    },
    text: { group: "inline" },
    image: {
      group: "inline",
      inline: true,
      attrs: { src: {}, alt: { default: "" }, sourceImage: { default: null } },
    },
    rawInline: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: Object.fromEntries(
        [
          "raw",
          "path",
          "label",
          "wiki",
          "image",
          "selectedFile",
          "sourceOffset",
        ].map((key) => [key, { default: null }]),
      ),
    },
  },
  marks: { code: {}, link: { attrs: { href: {} } } },
});
const context = {
  origin: "https://workspace.test",
  currentProjectId: "project",
  files: ["b/same.md", "typed.md"],
};
const pick = (ordinal, path, line) => ({
  ordinal,
  projectId: "project",
  path,
  ...(line && { line }),
});
function open(body, picks, current = context) {
  const source = openFileMentions(body, picks, context.origin);
  const doc = schema.nodeFromJSON(source.content);
  bindSource(source, doc);
  return { doc, save: (next) => writeFileMentions(source, next, current) };
}
test("two identical Wiki atoms retain different paths across reorder, edit, delete and undo", () => {
  const body = "`[[ignored]]` [[same]] / [[same]]";
  const first = pick(0, "drafts/same.md"),
    second = pick(1, "published/same.md");
  const { doc, save } = open(body, [first, second]);
  assert.deepEqual(save(doc), { body, mentions: [first, second] });
  const children = doc.firstChild.children;
  const chips = children.filter((n) => n.type.name === "rawInline");
  const swapped = schema.node(
    "doc",
    null,
    schema.node("paragraph", doc.firstChild.attrs, [
      ...children.slice(0, 2),
      chips[1],
      schema.text(" / "),
      chips[0],
    ]),
  );
  assert.deepEqual(save(swapped), {
    body,
    mentions: [pick(0, second.path), pick(1, first.path)],
  });
  const one = schema.node(
    "doc",
    null,
    schema.node("paragraph", null, [schema.text("앞 "), chips[1]]),
  );
  assert.deepEqual(save(one), {
    body: "앞 [[same]]",
    mentions: [pick(0, second.path)],
  });
  assert.deepEqual(save(schema.node("doc", null, schema.node("paragraph"))), {
    body: "",
    mentions: [],
  });
  assert.deepEqual(save(doc).mentions, [first, second]);
});
test("ordinals follow the emitted Markdown, with offsets through CRLF, attachment, line citation, and pasted links", () => {
  const file = "[[same|표시]]";
  const id = "d65dc702-68ab-4b07-ba46-111413f52572";
  const body = `\`[[ignored]]\` ![image](attachment://${id}) [out](https://outside.test/x)\r\n\r\n【F:src/a.ts†L12-L18】 [typed](typed.md) ${file}`;
  const picks = [pick(0, "src/a.ts", 12), pick(2, "drafts/same.md")];
  const { doc, save } = open(body, picks);
  assert.deepEqual(save(doc), {
    body,
    mentions: [picks[0], pick(1, "typed.md"), picks[1]],
  });
  const paragraph = doc.lastChild;
  const next = schema.node(
    "doc",
    null,
    schema.node("paragraph", null, [...paragraph.children, schema.text(" 뒤")]),
  );
  assert.deepEqual(save(next).mentions, [
    picks[0],
    pick(1, "typed.md"),
    picks[1],
  ]);
});
test("same-origin picked links keep their file and line in a workspace conversation", () => {
  const body =
    "[선택](<https://workspace.test/projects/TEST/files/new/draft.md#L9>)";
  const selected = pick(0, "new/draft.md", 9);
  const { doc, save } = open(body, [selected]);
  assert.deepEqual(save(doc), { body, mentions: [selected] });
  const next = schema.node(
    "doc",
    null,
    schema.node("paragraph", null, [
      schema.text("앞 "),
      doc.firstChild.firstChild,
    ]),
  );
  assert.deepEqual(save(next), { body: `앞 ${body}`, mentions: [selected] });
});

test("editing on another device keeps the saved alias target after its aliases change", () => {
  const alias = "[[배포|운영 지침]]";
  const body = `머리 ${alias} / ${alias}`;
  const saved = [pick(0, "docs/ship.md", 12), pick(1, "drafts/prior.markdown")];
  const otherDevice = {
    ...context,
    files: ["docs/new.md"],
    aliasesByPath: new Map([["docs/new.md", ["배포"]]]),
  };
  const { doc, save } = open(body, saved, otherDevice);
  assert.deepEqual(save(doc), { body, mentions: saved });
  const survivor = doc.firstChild.lastChild;
  const changed = schema.node(
    "doc",
    null,
    schema.node("paragraph", null, [schema.text("수정 "), survivor]),
  );
  const result = { body: `수정 ${alias}`, mentions: [pick(0, saved[1].path)] };
  assert.deepEqual(save(changed), result);
  const reopened = open(result.body, result.mentions, otherDevice);
  assert.deepEqual(reopened.save(reopened.doc), result);
});
