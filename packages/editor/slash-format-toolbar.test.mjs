import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { Editor } from "@tiptap/core";
import {
  Details,
  DetailsContent,
  DetailsSummary,
} from "@tiptap/extension-details";
import { Schema } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { StarterKit } from "@tiptap/starter-kit";
import {
  canOpenFilePicker,
  getActiveTurnIntoBlockId,
  getSlashBlockCommandSpecs,
  getTurnIntoCommandSpecs,
  hasContextFilePicker,
} from "./src/block-commands.ts";
import {
  getSelectionToolbarState,
  isFocusToolbarShortcut,
  matchFormatShortcut,
  nextToolbarItemIndex,
} from "./src/selection-toolbar.ts";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    codeBlock: { group: "block", content: "text*", marks: "", code: true },
    horizontalRule: { group: "block" },
    text: { group: "inline" },
  },
  marks: {
    bold: {},
    italic: {},
    strike: {},
    code: {},
    link: { attrs: { href: {} } },
  },
});

function createMockEditor(docNode, options = {}) {
  let state = EditorState.create({ schema, doc: docNode });
  if (options.selection) {
    state = state.apply(state.tr.setSelection(options.selection(state.doc)));
  }
  const activeNodes = new Set(options.activeNodes ?? []);
  const attrs = options.attrs ?? {};
  return {
    state,
    isDestroyed: false,
    isEditable: options.editable ?? true,
    view: { composing: options.composing ?? false },
    isActive(name, expectedAttrs) {
      if (!activeNodes.has(name)) return false;
      if (!expectedAttrs) return true;
      return Object.entries(expectedAttrs).every(
        ([key, value]) => attrs[name]?.[key] === value,
      );
    },
    getAttributes(name) {
      return attrs[name] ?? {};
    },
  };
}

function createRecordingChain() {
  const calls = [];
  const chain = {
    calls,
    unsetDetails() {
      calls.push(["unsetDetails"]);
      return chain;
    },
    clearNodes() {
      calls.push(["clearNodes"]);
      return chain;
    },
    setParagraph() {
      calls.push(["setParagraph"]);
      return chain;
    },
    setHeading(attrs) {
      calls.push(["setHeading", attrs]);
      return chain;
    },
    toggleBulletList() {
      calls.push(["toggleBulletList"]);
      return chain;
    },
    toggleOrderedList() {
      calls.push(["toggleOrderedList"]);
      return chain;
    },
    toggleTaskList() {
      calls.push(["toggleTaskList"]);
      return chain;
    },
    setBlockquote() {
      calls.push(["setBlockquote"]);
      return chain;
    },
    toggleBlockquote() {
      calls.push(["toggleBlockquote"]);
      return chain;
    },
    setDetails() {
      calls.push(["setDetails"]);
      return chain;
    },
    updateAttributes(name, attrs) {
      calls.push(["updateAttributes", name, attrs]);
      return chain;
    },
    setCodeBlock() {
      calls.push(["setCodeBlock"]);
      return chain;
    },
    toggleCodeBlock() {
      calls.push(["toggleCodeBlock"]);
      return chain;
    },
    insertTable(attrs) {
      calls.push(["insertTable", attrs]);
      return chain;
    },
    setHorizontalRule() {
      calls.push(["setHorizontalRule"]);
      return chain;
    },
  };
  return chain;
}

test("slash menu includes all M-05 stage 1 blocks and toggles Link to file by host file picker availability", () => {
  const withFile = getSlashBlockCommandSpecs(true).map((spec) => spec.label);
  const withoutFile = getSlashBlockCommandSpecs(false).map(
    (spec) => spec.label,
  );

  const stageOneRequired = [
    "Heading 1",
    "Heading 2",
    "Heading 3",
    "Bulleted list",
    "Numbered list",
    "To-do list",
    "Quote",
    "Code block",
    "Table",
    "Divider",
    "Image",
    "Link to file",
  ];
  for (const label of stageOneRequired) {
    assert.ok(
      withFile.includes(label),
      `expected "${label}" in slash block list`,
    );
  }
  assert.equal(withFile.at(-2), "Image");
  assert.equal(withFile.at(-1), "Link to file");

  assert.equal(withoutFile.includes("Link to file"), false);
  assert.equal(withoutFile.at(-1), "Image");
});

test("Turn into includes only text-block conversions with Text and excludes non-conversion items", () => {
  const labels = getTurnIntoCommandSpecs().map((spec) => spec.label);
  assert.deepEqual(labels, [
    "Text",
    "Heading 1",
    "Heading 2",
    "Heading 3",
    "Bulleted list",
    "Numbered list",
    "To-do list",
    "Toggle",
    "Toggle heading 1",
    "Toggle heading 2",
    "Toggle heading 3",
    "Quote",
    "Code block",
  ]);
  for (const excluded of ["Table", "Divider", "Image", "Link to file"]) {
    assert.equal(labels.includes(excluded), false);
  }
});

test("canOpenFilePicker matches [[ file picker availability across composer, edit/share dialogs, and Markdown plugin", () => {
  const hostPicker = () => ({
    result: Promise.resolve(null),
    update() {},
    key() {},
  });

  // Composer / thread edit / share dialog wrapped in ConversationFileMentions
  assert.equal(
    canOpenFilePicker({
      files: { pickerState: "ready", files: ["README.md"] },
      hostPicker,
      hostPickerScope: "app",
    }),
    true,
  );
  assert.equal(
    canOpenFilePicker({
      files: { pickerState: "loading" },
    }),
    true,
  );
  // Markdown plugin File screen (hostPicker with default scope "all")
  assert.equal(
    canOpenFilePicker({
      files: {},
      hostPicker,
    }),
    true,
  );
  // Markdown plugin during source-changed (no hostPicker and empty reference context)
  assert.equal(hasContextFilePicker({}), false);
  assert.equal(
    canOpenFilePicker({
      files: { renderReference: () => null },
    }),
    false,
  );
  // Standalone editor without file list (e.g. Storybook or private review)
  assert.equal(canOpenFilePicker({}), false);
  assert.equal(
    canOpenFilePicker({
      hostPicker,
      hostPickerScope: "app",
    }),
    false,
  );
});

test("selection formatting toolbar visibility follows selection, editable state, overlays, dismissal, and code blocks", () => {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("Hello world")]),
    schema.node("codeBlock", null, [schema.text("const x = 1;")]),
    schema.node("horizontalRule"),
  ]);

  // Empty caret -> hidden
  const caretEditor = createMockEditor(doc, {
    selection: (d) => TextSelection.create(d, 2, 2),
  });
  assert.equal(
    getSelectionToolbarState(caretEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
    }),
    null,
  );

  // Non-empty text selection -> full toolbar
  const selectedEditor = createMockEditor(doc, {
    selection: (d) => TextSelection.create(d, 1, 6),
  });
  assert.deepEqual(
    getSelectionToolbarState(selectedEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
    }),
    { mode: "full", from: 1, to: 6 },
  );

  // Hidden while link input or picker is open, or dismissed for same range, or read-only, or composing
  assert.equal(
    getSelectionToolbarState(selectedEditor, {
      linkInputOpen: true,
      pickerOpen: false,
      hasCommentAction: false,
    }),
    null,
  );
  assert.equal(
    getSelectionToolbarState(selectedEditor, {
      linkInputOpen: false,
      pickerOpen: true,
      hasCommentAction: false,
    }),
    null,
  );
  assert.equal(
    getSelectionToolbarState(selectedEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
      dismissed: { from: 1, to: 6 },
    }),
    null,
  );
  // Different range after dismissal -> visible again
  assert.deepEqual(
    getSelectionToolbarState(selectedEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
      dismissed: { from: 2, to: 5 },
    }),
    { mode: "full", from: 1, to: 6 },
  );

  const readOnlyEditor = createMockEditor(doc, {
    editable: false,
    selection: (d) => TextSelection.create(d, 1, 6),
  });
  assert.equal(
    getSelectionToolbarState(readOnlyEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: true,
    }),
    null,
  );

  const composingEditor = createMockEditor(doc, {
    composing: true,
    selection: (d) => TextSelection.create(d, 1, 6),
  });
  assert.equal(
    getSelectionToolbarState(composingEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
    }),
    null,
  );

  // NodeSelection on horizontal rule -> hidden
  const hrPos = doc.child(0).nodeSize + doc.child(1).nodeSize;
  const nodeSelectedEditor = createMockEditor(doc, {
    selection: (d) => NodeSelection.create(d, hrPos),
  });
  assert.equal(
    getSelectionToolbarState(nodeSelectedEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
    }),
    null,
  );

  // Inside code block -> hidden in composer, comment-only in Markdown file with comment action
  const codeStart = doc.child(0).nodeSize + 1;
  const codeEditor = createMockEditor(doc, {
    activeNodes: ["codeBlock"],
    selection: (d) => TextSelection.create(d, codeStart, codeStart + 5),
  });
  assert.equal(
    getSelectionToolbarState(codeEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: false,
    }),
    null,
  );
  assert.deepEqual(
    getSelectionToolbarState(codeEditor, {
      linkInputOpen: false,
      pickerOpen: false,
      hasCommentAction: true,
    }),
    { mode: "comment-only", from: codeStart, to: codeStart + 5 },
  );
});

test("formatting and toolbar keyboard shortcuts match 01 M-02 and ARIA toolbar navigation", () => {
  // 01 M-02: Cmd/Ctrl+Shift+X for strikethrough, Cmd/Ctrl+Shift+U for link
  assert.equal(
    matchFormatShortcut({
      key: "X",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
    }),
    "strike",
  );
  assert.equal(
    matchFormatShortcut({
      key: "x",
      metaKey: false,
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
    }),
    "strike",
  );
  assert.equal(
    matchFormatShortcut({
      key: "U",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
    }),
    "link",
  );
  assert.equal(
    matchFormatShortcut({
      key: "k",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    }),
    "link",
  );
  assert.equal(
    matchFormatShortcut({
      key: "x",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    }),
    null,
  );

  // Alt+F10 moves keyboard focus into the floating formatting toolbar
  assert.equal(
    isFocusToolbarShortcut({
      key: "F10",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: true,
    }),
    true,
  );
  assert.equal(
    isFocusToolbarShortcut({
      key: "F10",
      metaKey: false,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
    }),
    false,
  );

  // Roving toolbar navigation wraps cleanly
  assert.equal(nextToolbarItemIndex(0, 6, "ArrowRight"), 1);
  assert.equal(nextToolbarItemIndex(5, 6, "ArrowRight"), 0);
  assert.equal(nextToolbarItemIndex(0, 6, "ArrowLeft"), 5);
  assert.equal(nextToolbarItemIndex(3, 6, "Home"), 0);
  assert.equal(nextToolbarItemIndex(1, 6, "End"), 5);
  assert.equal(nextToolbarItemIndex(1, 6, "Enter"), null);
});

test("Turn into marks the active block type, converts to Text, and keeps already-active blocks unchanged", () => {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("Item")]),
  ]);
  const specs = new Map(
    getTurnIntoCommandSpecs().map((spec) => [spec.label, spec]),
  );

  // Active block detection distinguishes plain Text from paragraphs inside list/quote/toggle containers
  const textEditor = createMockEditor(doc, { activeNodes: ["paragraph"] });
  assert.equal(getActiveTurnIntoBlockId(textEditor), specs.get("Text").id);

  const bulletEditor = createMockEditor(doc, {
    activeNodes: ["bulletList", "paragraph"],
  });
  assert.equal(
    getActiveTurnIntoBlockId(bulletEditor),
    specs.get("Bulleted list").id,
  );

  const h1Editor = createMockEditor(doc, {
    activeNodes: ["heading"],
    attrs: { heading: { level: 1 } },
  });
  assert.equal(getActiveTurnIntoBlockId(h1Editor), specs.get("Heading 1").id);

  const quoteEditor = createMockEditor(doc, {
    activeNodes: ["blockquote", "paragraph"],
  });
  assert.equal(getActiveTurnIntoBlockId(quoteEditor), specs.get("Quote").id);

  const toggleEditor = createMockEditor(doc, {
    activeNodes: ["details", "paragraph"],
    attrs: { detailsSummary: { level: null } },
  });
  assert.equal(getActiveTurnIntoBlockId(toggleEditor), specs.get("Toggle").id);

  const th2Editor = createMockEditor(doc, {
    activeNodes: ["details", "detailsSummary"],
    attrs: { detailsSummary: { level: 2 } },
  });
  assert.equal(
    getActiveTurnIntoBlockId(th2Editor),
    specs.get("Toggle heading 2").id,
  );

  const codeEditor = createMockEditor(doc, { activeNodes: ["codeBlock"] });
  assert.equal(
    getActiveTurnIntoBlockId(codeEditor),
    specs.get("Code block").id,
  );

  // Bullet list -> Heading 1 resets list first
  const h1FromBullet = createRecordingChain();
  specs.get("Heading 1").turnInto(bulletEditor, h1FromBullet);
  assert.deepEqual(h1FromBullet.calls, [
    ["clearNodes"],
    ["setHeading", { level: 1 }],
  ]);

  // Active Heading 1 -> Heading 1 stays Heading 1 (no-op; use Text to convert back)
  const keepH1 = createRecordingChain();
  specs.get("Heading 1").turnInto(h1Editor, keepH1);
  assert.deepEqual(keepH1.calls, []);

  // Heading 1 -> Text converts back to paragraph
  const textFromH1 = createRecordingChain();
  specs.get("Text").turnInto(h1Editor, textFromH1);
  assert.deepEqual(textFromH1.calls, [["clearNodes"], ["setParagraph"]]);

  // Active Text -> Text is a no-op
  const keepText = createRecordingChain();
  specs.get("Text").turnInto(textEditor, keepText);
  assert.deepEqual(keepText.calls, []);

  // Active Bulleted list -> Bulleted list stays Bulleted list; -> Text resets to paragraph
  const keepBullet = createRecordingChain();
  specs.get("Bulleted list").turnInto(bulletEditor, keepBullet);
  assert.deepEqual(keepBullet.calls, []);

  const textFromBullet = createRecordingChain();
  specs.get("Text").turnInto(bulletEditor, textFromBullet);
  assert.deepEqual(textFromBullet.calls, [["clearNodes"], ["setParagraph"]]);

  // Bullet list -> Numbered list switches directly
  const olFromBullet = createRecordingChain();
  specs.get("Numbered list").turnInto(bulletEditor, olFromBullet);
  assert.deepEqual(olFromBullet.calls, [["toggleOrderedList"]]);

  // Active Quote / Code block stay unchanged when re-selected
  const keepQuote = createRecordingChain();
  specs.get("Quote").turnInto(quoteEditor, keepQuote);
  assert.deepEqual(keepQuote.calls, []);

  const keepCode = createRecordingChain();
  specs.get("Code block").turnInto(codeEditor, keepCode);
  assert.deepEqual(keepCode.calls, []);

  // Toggle -> Toggle heading 2 updates summary level in place
  const th2FromToggle = createRecordingChain();
  specs.get("Toggle heading 2").turnInto(toggleEditor, th2FromToggle);
  assert.deepEqual(th2FromToggle.calls, [
    ["updateAttributes", "detailsSummary", { level: 2 }],
  ]);

  // Toggle heading 2 -> Toggle clears summary level in place
  const toggleFromTh2 = createRecordingChain();
  specs.get("Toggle").turnInto(th2Editor, toggleFromTh2);
  assert.deepEqual(toggleFromTh2.calls, [
    ["updateAttributes", "detailsSummary", { level: null }],
  ]);

  // Active Toggle heading 2 -> Toggle heading 2 stays Toggle heading 2; -> Text unsets details
  const keepTh2 = createRecordingChain();
  specs.get("Toggle heading 2").turnInto(th2Editor, keepTh2);
  assert.deepEqual(keepTh2.calls, []);

  const textFromTh2 = createRecordingChain();
  specs.get("Text").turnInto(th2Editor, textFromTh2);
  assert.deepEqual(textFromTh2.calls, [
    ["unsetDetails"],
    ["clearNodes"],
    ["setParagraph"],
  ]);
});

test("turn into moves only sibling blocks in the heading section and restores them in place", () => {
  const Summary = DetailsSummary.extend({
    addAttributes: () => ({ level: { default: null } }),
  });
  const heading = (text, level) => ({
    type: "heading",
    attrs: { level },
    content: [{ type: "text", text }],
  });
  const paragraph = (text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, Details, Summary, DetailsContent],
    content: {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            heading("Section", 2),
            paragraph("Summary"),
            heading("Topic", 3),
            paragraph("Examples"),
            heading("Next", 1),
          ],
        },
        paragraph("Outside the quote"),
      ],
    },
  });
  try {
    const before = editor.getJSON();
    editor.commands.setTextSelection({ from: 2, to: 9 });
    const options = getTurnIntoCommandSpecs();
    const toggle = options.find(({ label }) => label === "Toggle heading 2");
    assert.equal(toggle.turnInto(editor, editor.chain()).run(), true);
    const quote = editor.state.doc.firstChild;
    assert.equal(quote.firstChild.type.name, "details");
    assert.equal(quote.firstChild.firstChild.attrs.level, 2);
    assert.deepEqual(
      quote.firstChild.lastChild.children.map((n) => n.textContent),
      ["Summary", "Topic", "Examples"],
    );
    assert.equal(quote.lastChild.textContent, "Next");
    assert.equal(editor.state.doc.lastChild.textContent, "Outside the quote");
    const restore = options.find(({ label }) => label === "Heading 2");
    assert.equal(restore.turnInto(editor, editor.chain()).run(), true);
    assert.deepEqual(editor.getJSON(), before);
    assert.deepEqual(
      [editor.state.selection.from, editor.state.selection.to],
      [2, 9],
    );
  } finally {
    editor.destroy();
  }
});

test("format toolbar popover surface uses DropdownMenuContent tokens and preserves available-height clamping", () => {
  const overlaySource = fs.readFileSync(
    new URL("./src/editor-overlay.tsx", import.meta.url),
    "utf8",
  );
  const toolbarSource = fs.readFileSync(
    new URL("./src/format-toolbar.tsx", import.meta.url),
    "utf8",
  );
  const stylesSource = fs.readFileSync(
    new URL("./src/styles.css", import.meta.url),
    "utf8",
  );

  for (const token of [
    "rounded-lg",
    "bg-popover",
    "text-popover-foreground",
    "shadow-md",
    "ring-1",
    "ring-border",
    "p-1",
  ]) {
    assert.ok(
      overlaySource.includes(token) || toolbarSource.includes(token),
      `expected popover surface token "${token}" on editor overlay or format toolbar`,
    );
  }
  assert.equal(
    stylesSource.includes("var(--shadow-md)"),
    false,
    "styles.css must not use undefined var(--shadow-md) that drops box-shadow",
  );
  assert.equal(
    toolbarSource.includes("max-h-64"),
    false,
    "Turn into DropdownMenuContent must not override max-h-(--available-height) with max-h-64",
  );
});
