import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import {
  bindSource,
  imageReferenceMarkdown,
  readDocument,
  writeDocument,
} from "./src/document.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: {
      content: "inline*",
      attrs: { sourceBlock: { default: null } },
    },
    text: { group: "inline" },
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

for (const spelling of [
  "![](assets/flow.png)",
  "![안내서](attachment://d65dc702-68ab-4b07-ba46-111413f52572#page=3)",
  '![](assets/flow.png "")',
  "![배포](<assets/flow.png> '원본')",
  "![v1](assets/flow\\(1\\).png)",
]) {
  test(`edited paragraph and reopened embed retain ${spelling}`, () => {
    const source = readDocument(spelling);
    const doc = schema.nodeFromJSON(source.content);
    bindSource(source, doc);
    const image = doc.firstChild.firstChild;
    assert.equal(imageReferenceMarkdown(image), spelling);
    const paragraph = doc.firstChild.copy(
      doc.firstChild.content.addToStart(schema.text("before ")),
    );
    const saved = writeDocument(source, schema.node("doc", null, paragraph));
    assert.equal(saved, `before ${spelling}`);
    const reopened = schema.nodeFromJSON(readDocument(saved).content);
    assert.equal(
      imageReferenceMarkdown(reopened.firstChild.lastChild),
      spelling,
    );
  });
}

test("new and retargeted images send the spelling written into the document", () => {
  const source = readDocument("![old](<old.png> 'title')");
  const doc = schema.nodeFromJSON(source.content);
  bindSource(source, doc);
  for (const original of [doc.firstChild.firstChild.attrs, {}]) {
    const image = schema.node("image", {
      ...original,
      src: "new path.png",
      alt: "new [image]",
    });
    const changed = schema.node(
      "doc",
      null,
      schema.node("paragraph", null, image),
    );
    const saved = writeDocument(source, changed);
    assert.equal(imageReferenceMarkdown(image), saved);
    assert.equal(
      schema.nodeFromJSON(readDocument(saved).content).firstChild.firstChild
        .attrs.src,
      "new path.png",
    );
  }
});
