import {
  type Editor,
  Extension,
  InputRule,
  Mark,
  markInputRule,
  mergeAttributes,
  Node,
} from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import {
  Details,
  DetailsContent,
  DetailsSummary,
} from "@tiptap/extension-details";
import { Image, type ImageOptions } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { lowlight } from "@work-system/markdown/highlight";
import {
  tableCellHtmlWidth,
  tableCellRenderStyle,
  tableCellStyle,
  tableCellWidth,
} from "@work-system/markdown/html-table";
import {
  agentReference,
  markdownProjectIssues,
  markdownTags,
  memberReference,
  obsidianHighlightEmoji,
  parseMarkdownColorValue,
  parseObsidianHighlightColor,
  parseObsidianHighlightOpen,
  parseStyleParagraphOpen,
  parseStyleSpanOpen,
  preservedLinkAddress,
  readHtmlInlineColors,
  safeUrl,
  threadReference,
  writeHtmlInlineColors,
} from "@work-system/markdown/syntax";
import { isCustomTaskStatus } from "@work-system/markdown/task-checkbox";
import {
  type TeamMention,
  teamMentionKeys,
  teamMentionMatches,
} from "@work-system/markdown/team-mentions";
import {
  evidenceDetailsInitialOpen,
  readEvidenceDisclosureOpening,
} from "@work-system/markdown/toggle";
import { Callout, CalloutTitle } from "./callout-node";
import { type PickedFile, sourceOrderedMarks } from "./document";
import { FileNodeView } from "./file-node-view";
import {
  FileDocumentBlockView,
  FileQueryCodeView,
} from "./file-query-code-view";
import { FormattedList, FormattedListItem } from "./formatted-list";
import { ParagraphChildren } from "./paragraph-children";
import { PropertiesNodeView } from "./properties-node-view";
import { ComposerSkill } from "./skill-chip";
import { SourcePreviewNodeView } from "./source-preview-node-view";
import { TaskItemView } from "./task-item-view";
import { linkWithThreadReferences } from "./thread-reference-mark";

export const placeholderChanged = "work-system:placeholder-changed";
export const inlineReferencesChanged = "work-system:inline-references-changed";

const EditorPlaceholder = Placeholder.extend({
  addProseMirrorPlugins() {
    return (this.parent?.() ?? []).map((plugin) => {
      const field = plugin.spec.state;
      if (!field) return plugin;
      return new Plugin({
        ...plugin.spec,
        state: {
          ...field,
          apply(tr, value, previous, next) {
            // Tiptap caches empty-block decorations across content-neutral transactions.
            if (tr.getMeta(placeholderChanged))
              return field.init.call(this, {}, next);
            return field.apply.call(this, tr, value, previous, next);
          },
        },
      });
    });
  },
});

function inlineReferenceDecorations(
  doc: ProseMirrorNode,
  issueLinks: ReadonlySet<string> | undefined,
  teams: readonly TeamMention[],
) {
  const decorations: Decoration[] = [];
  const knownTeams = teamMentionKeys(teams);
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (
      !node.text ||
      node.marks.some(
        ({ type }) =>
          type.spec.code ||
          ["link", "mention", "preservedAddress"].includes(type.name),
      )
    )
      return;
    for (const { 0: team, index } of teamMentionMatches(
      node.text,
      knownTeams,
    )) {
      decorations.push(
        Decoration.inline(pos + index, pos + index + team.length, {
          class: "work-markdown-mention",
          "data-team-mention": "",
        }),
      );
    }
    for (const { 0: tag, index } of markdownTags(node.text)) {
      decorations.push(
        Decoration.inline(pos + index, pos + index + tag.length, {
          "data-markdown-tag": tag.slice(1),
        }),
      );
    }
    for (const { 0: issue, index } of markdownProjectIssues(node.text)) {
      const identifier = issue.toUpperCase();
      decorations.push(
        Decoration.inline(pos + index, pos + index + issue.length, {
          "data-markdown-project-issue": identifier,
          ...(issueLinks?.has(identifier) && {
            "data-markdown-host-target": `issue://${identifier}`,
            role: "link",
            tabindex: "0",
          }),
        }),
      );
    }
  });
  return DecorationSet.create(doc, decorations);
}

const MarkdownInlineReferences = Extension.create<{
  issueLinks: () => ReadonlySet<string> | undefined;
  teams: () => readonly TeamMention[];
}>({
  name: "markdownInlineReferences",
  addOptions: () => ({ issueLinks: () => undefined, teams: () => [] }),
  addProseMirrorPlugins() {
    const { issueLinks, teams } = this.options;
    return [
      new Plugin<DecorationSet>({
        state: {
          init: (_, state) =>
            inlineReferenceDecorations(state.doc, issueLinks(), teams()),
          apply: (tr, previous) =>
            tr.docChanged || tr.getMeta(inlineReferencesChanged)
              ? inlineReferenceDecorations(tr.doc, issueLinks(), teams())
              : previous,
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  },
});

const MarkdownMention = Mark.create<{
  isSelf: (id: string) => boolean;
}>({
  name: "mention",
  inclusive: false,
  excludes: "mention link preservedAddress",
  addOptions: () => ({ isSelf: () => false }),
  addAttributes: () => ({
    href: { default: "", rendered: false },
    title: { default: null, rendered: false },
  }),
  parseHTML() {
    return ["span[data-mention-href]", "a[href]"].map((tag) => ({
      tag,
      priority: 60,
      getAttrs: (element: HTMLElement) => {
        const href =
          element.getAttribute("data-mention-href") ??
          element.getAttribute("href");
        if (!href || (!memberReference(href) && !agentReference(href)))
          return false;
        return { href, title: element.getAttribute("title") };
      },
    }));
  },
  renderHTML({ mark }) {
    const href = typeof mark.attrs.href === "string" ? mark.attrs.href : "";
    const member = memberReference(href);
    const agent = agentReference(href);
    return [
      "span",
      {
        class: "work-markdown-mention",
        "data-mention-href": href,
        "data-member-mention": member?.id,
        "data-member-mention-self":
          member && this.options.isSelf(member.id) ? "" : undefined,
        "data-agent-mention": agent?.id,
        title: mark.attrs.title,
      },
      0,
    ];
  },
});

const MarkdownPreservedAddress = Mark.create({
  name: "preservedAddress",
  inclusive: false,
  excludes: "preservedAddress link mention",
  addAttributes: () => ({
    href: { default: "", rendered: false },
    title: { default: null, rendered: false },
  }),
  parseHTML() {
    return ["span[data-markdown-address]", "a[href]"].map((tag) => ({
      tag,
      priority: 55,
      getAttrs: (element: HTMLElement) => {
        const href =
          element.getAttribute("data-markdown-address") ??
          element.getAttribute("href");
        if (!href || !preservedLinkAddress(href)) return false;
        return {
          href,
          title:
            element.getAttribute("data-address-title") ??
            (tag === "a[href]" ? element.getAttribute("title") : null),
        };
      },
    }));
  },
  renderHTML({ mark }) {
    return [
      "span",
      {
        "data-markdown-address": mark.attrs.href,
        "data-address-title": mark.attrs.title,
        title: mark.attrs.href,
      },
      0,
    ];
  },
});

const SourceBlock = Extension.create({
  name: "sourceBlock",
  addGlobalAttributes() {
    return [
      {
        types: ["blockquote"],
        attributes: {
          htmlQuote: {
            default: false,
            parseHTML: (el) => el.hasAttribute("data-html-quote"),
            renderHTML: (attrs) =>
              attrs.htmlQuote ? { "data-html-quote": "" } : {},
          },
        },
      },
      {
        types: ["orderedList", "bulletList", "taskList"],
        attributes: {
          orderedDelimiter: { default: ".", rendered: false },
          sourceSpread: { default: null, rendered: false, keepOnSplit: false },
        },
      },
      {
        types: ["listItem", "taskItem"],
        attributes: {
          sourceSpread: { default: null, rendered: false, keepOnSplit: false },
          sourceNumber: { default: null, rendered: false, keepOnSplit: false },
        },
      },
      {
        types: ["table"],
        attributes: { htmlTable: { default: false, rendered: false } },
      },
      {
        types: ["tableRow"],
        attributes: { htmlSection: { default: null, rendered: false } },
      },
      {
        types: ["tableHeader"],
        attributes: { scope: { default: null } },
      },
      {
        types: ["tableCell", "tableHeader"],
        attributes: {
          dataWidth: {
            default: null,
            parseHTML: (el) => tableCellWidth(el.getAttribute("data-width")),
            renderHTML: (attrs) => {
              const width = tableCellWidth(attrs.dataWidth);
              return width === undefined ? {} : { "data-width": width };
            },
          },
          htmlWidth: {
            default: null,
            parseHTML: (el) => tableCellHtmlWidth(el.getAttribute("width")),
            renderHTML: (attrs) => {
              const width = tableCellHtmlWidth(attrs.htmlWidth);
              return width === undefined ? {} : { width };
            },
          },
          htmlStyle: {
            default: null,
            parseHTML: (el) => tableCellStyle(el.getAttribute("style")),
            renderHTML: (attrs) => {
              const style = tableCellRenderStyle(attrs);
              return style ? { style } : {};
            },
          },
        },
      },
      {
        types: ["paragraph", "paragraphChildren"],
        attributes: {
          paragraphColor: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el) => {
              const text = parseMarkdownColorValue(
                el.getAttribute("data-markdown-color") ?? "",
              );
              if (text?.role === "text") return text.color;
              const bg = parseMarkdownColorValue(
                `${el.getAttribute("data-markdown-bg") ?? ""}_bg`,
              );
              if (bg?.role === "background") return bg.color;
              if (el.tagName === "P" && el.attributes.length === 1) {
                return (
                  parseMarkdownColorValue(el.getAttribute("color") ?? "")
                    ?.color ?? null
                );
              }
              return null;
            },
            renderHTML: (attrs) => {
              const css =
                typeof attrs.paragraphColorOpen === "string"
                  ? parseStyleParagraphOpen(attrs.paragraphColorOpen)
                  : undefined;
              if (css) return { style: writeHtmlInlineColors(css) };
              const color =
                typeof attrs.paragraphColor === "string"
                  ? attrs.paragraphColor
                  : "";
              if (!color) return {};
              return attrs.paragraphColorRole === "background"
                ? { "data-markdown-bg": color }
                : { "data-markdown-color": color };
            },
          },
          paragraphColorRole: {
            default: null,
            rendered: false,
            keepOnSplit: false,
            parseHTML: (el) => {
              const text = parseMarkdownColorValue(
                el.getAttribute("data-markdown-color") ?? "",
              );
              if (text?.role === "text") return "text";
              const bg = parseMarkdownColorValue(
                `${el.getAttribute("data-markdown-bg") ?? ""}_bg`,
              );
              if (bg?.role === "background") return "background";
              if (el.tagName === "P" && el.attributes.length === 1) {
                return (
                  parseMarkdownColorValue(el.getAttribute("color") ?? "")
                    ?.role ?? null
                );
              }
              return null;
            },
          },
          paragraphColorOpen: {
            default: null,
            rendered: false,
            keepOnSplit: false,
            parseHTML: (el) => {
              if (
                !(el.tagName === "P" && el.attributes.length === 1) &&
                !el.matches("div[data-paragraph-children]")
              )
                return null;
              const colors = readHtmlInlineColors(
                el.getAttribute("style") ?? "",
              );
              return colors
                ? `<p style="${writeHtmlInlineColors(colors)}">`
                : null;
            },
          },
          paragraphColorClose: {
            default: null,
            rendered: false,
            keepOnSplit: false,
          },
          paragraphColorOpenSuffix: {
            default: null,
            rendered: false,
            keepOnSplit: false,
          },
          paragraphColorClosePrefix: {
            default: null,
            rendered: false,
            keepOnSplit: false,
          },
        },
      },
      {
        types: [
          "paragraph",
          "paragraphChildren",
          "heading",
          "blockquote",
          "callout",
          "orderedList",
          "bulletList",
          "taskList",
          "codeBlock",
          "table",
          "horizontalRule",
          "rawBlock",
          "propertiesBlock",
          "mathBlock",
          "mermaidBlock",
          "details",
          "evidenceAccordion",
        ],
        attributes: {
          sourceBlock: { default: null, rendered: false, keepOnSplit: false },
        },
      },
    ];
  },
});

function sourceTagAttributes(open: string | null, close: string | null) {
  return {
    open: { default: open, rendered: false },
    close: { default: close, rendered: false },
    offset: { default: null, rendered: false },
    depth: { default: 0, rendered: false },
  };
}

const MarkdownUnderline = Mark.create({
  name: "underline",
  excludes: "",
  addAttributes: () => sourceTagAttributes("<u>", "</u>"),
  parseHTML() {
    return ["u", "ins"].map((tag) => ({
      tag,
      getAttrs: () => ({ open: `<${tag}>`, close: `</${tag}>` }),
    }));
  },
  renderHTML({ mark }) {
    return [/^<ins[ \t]*>$/iu.test(mark.attrs.open) ? "ins" : "u", 0];
  },
});

const MarkdownHighlight = Mark.create({
  name: "highlight",
  excludes: "",
  addAttributes() {
    return {
      color: { default: null, rendered: false },
      ...sourceTagAttributes(null, null),
    };
  },
  parseHTML() {
    return [
      {
        tag: "mark[data-markdown-bg]",
        getAttrs: (el) => {
          const color = parseObsidianHighlightColor(
            el.getAttribute("data-markdown-bg") ?? "",
          );
          if (!color) return false;
          return {
            color,
            open: `==${obsidianHighlightEmoji(color)}`,
            close: "==",
          };
        },
      },
      { tag: "mark" },
    ];
  },
  renderHTML({ mark }) {
    const color =
      typeof mark.attrs.color === "string"
        ? parseObsidianHighlightColor(mark.attrs.color)
        : undefined;
    return color ? ["mark", { "data-markdown-bg": color }, 0] : ["mark", 0];
  },
  addInputRules() {
    return [
      new InputRule({
        find: /(?<![=\\])==(🔴|🟠|🟡|🟢|🔵|🟣)( ?)([^=\n]+)==$/u,
        handler: ({ state, range, match }) => {
          const emoji = match[1] ?? "";
          const space = match[2] ?? "";
          const body = match[3] ?? "";
          if (!body.trim()) return null;
          const open = `==${emoji}${space}`;
          const parsed = parseObsidianHighlightOpen(open);
          if (!parsed) return null;
          const textStart = range.from + open.length;
          const textEnd = range.to - 2;
          if (textEnd <= textStart) return null;
          const { tr } = state;
          tr.delete(textEnd, range.to);
          tr.delete(range.from, textStart);
          tr.addMark(
            range.from,
            range.from + body.length,
            this.type.create({ color: parsed.color, open, close: "==" }),
          );
          tr.removeStoredMark(this.type);
        },
      }),
      markInputRule({ find: /(?<![=\\])==([^=\n]+)==$/u, type: this.type }),
    ];
  },
  addProseMirrorPlugins() {
    // ProseMirror orders distinct mark types by schema rank (inlineColor outside highlight).
    // When source nesting places a background inlineColor inside highlight, mirror the inner
    // background on the text range so the innermost background color still wins visually.
    return [
      new Plugin({
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (!node.isText || node.marks.length < 2) return;
              if (!node.marks.some((mark) => mark.type.name === "highlight"))
                return;
              if (!node.marks.some((mark) => mark.type.name === "inlineColor"))
                return;
              const ordered = sourceOrderedMarks(node);
              let innermostBg: Record<string, string> | undefined;
              let highlightIndex = -1;
              let bgIndex = -1;
              for (let i = 0; i < ordered.length; i++) {
                const mark = ordered[i];
                if (mark?.type.name === "highlight") highlightIndex = i;
                if (mark?.type.name !== "inlineColor") continue;
                const css =
                  typeof mark.attrs.open === "string"
                    ? parseStyleSpanOpen(mark.attrs.open)
                    : undefined;
                if (css?.backgroundColor) {
                  bgIndex = i;
                  innermostBg = {
                    style: writeHtmlInlineColors({
                      backgroundColor: css.backgroundColor,
                    }),
                  };
                } else if (
                  mark.attrs.role === "background" &&
                  typeof mark.attrs.color === "string"
                ) {
                  bgIndex = i;
                  innermostBg = { "data-markdown-bg": mark.attrs.color };
                }
              }
              if (bgIndex > highlightIndex && innermostBg) {
                decorations.push(
                  Decoration.inline(pos, pos + node.nodeSize, innermostBg),
                );
              }
            });
            return decorations.length
              ? DecorationSet.create(state.doc, decorations)
              : null;
          },
        },
      }),
    ];
  },
});

function htmlTagMark(name: string, tag: "sup" | "sub" | "kbd") {
  return Mark.create({
    name,
    excludes: "",
    addAttributes: () => sourceTagAttributes(`<${tag}>`, `</${tag}>`),
    parseHTML: () => [{ tag }],
    renderHTML: () => [tag, 0],
  });
}

const MarkdownSuperscript = htmlTagMark("superscript", "sup");
const MarkdownSubscript = htmlTagMark("subscript", "sub");
const MarkdownKbd = htmlTagMark("kbd", "kbd");

const MarkdownInlineColor = Mark.create({
  name: "inlineColor",
  excludes: "",
  addAttributes() {
    return {
      color: { default: null, rendered: false },
      role: { default: "text", rendered: false },
      ...sourceTagAttributes(null, null),
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-markdown-color]",
        getAttrs: (el) => {
          const parsed = parseMarkdownColorValue(
            el.getAttribute("data-markdown-color") ?? "",
          );
          return parsed?.role === "text"
            ? {
                color: parsed.color,
                role: "text",
                open: `<span color="${parsed.color}">`,
                close: "</span>",
              }
            : false;
        },
      },
      {
        tag: "span[data-markdown-bg]",
        getAttrs: (el) => {
          const parsed = parseMarkdownColorValue(
            `${el.getAttribute("data-markdown-bg") ?? ""}_bg`,
          );
          return parsed?.role === "background"
            ? {
                color: parsed.color,
                role: "background",
                open: `<span color="${parsed.color}_bg">`,
                close: "</span>",
              }
            : false;
        },
      },
      {
        tag: "span[color]",
        getAttrs: (el) => {
          if (el.attributes.length !== 1) return false;
          const parsed = parseMarkdownColorValue(
            el.getAttribute("color") ?? "",
          );
          return parsed
            ? {
                color: parsed.color,
                role: parsed.role,
                open: `<span color="${parsed.role === "background" ? `${parsed.color}_bg` : parsed.color}">`,
                close: "</span>",
              }
            : false;
        },
      },
      {
        tag: "span[style]",
        getAttrs: (el) => {
          if (el.attributes.length !== 1) return false;
          const colors = readHtmlInlineColors(el.getAttribute("style") ?? "");
          return colors
            ? {
                open: `<span style="${writeHtmlInlineColors(colors)}">`,
                close: "</span>",
              }
            : false;
        },
      },
    ];
  },
  renderHTML({ mark }) {
    const css =
      typeof mark.attrs.open === "string"
        ? parseStyleSpanOpen(mark.attrs.open)
        : undefined;
    if (css) return ["span", { style: writeHtmlInlineColors(css) }, 0];
    const color = typeof mark.attrs.color === "string" ? mark.attrs.color : "";
    if (!color) return ["span", 0];
    return [
      "span",
      mark.attrs.role === "background"
        ? { "data-markdown-bg": color }
        : { "data-markdown-color": color },
      0,
    ];
  },
});

const PropertiesBlock = Node.create({
  name: "propertiesBlock",
  group: "block",
  atom: true,
  addAttributes() {
    return { raw: { default: "", rendered: false } };
  },
  parseHTML() {
    return [
      {
        tag: "pre[data-markdown-properties]",
        getAttrs: (el) => ({ raw: el.textContent }),
      },
    ];
  },
  renderHTML({ node }) {
    return ["pre", { "data-markdown-properties": "" }, node.attrs.raw];
  },
  renderText({ node }) {
    return node.attrs.raw;
  },
  addNodeView() {
    return ReactNodeViewRenderer(PropertiesNodeView);
  },
});
const RawBlock = Node.create({
  name: "rawBlock",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML() {
    return [{ tag: "pre[data-raw-markdown]", preserveWhitespace: "full" }];
  },
  renderHTML() {
    return [
      "pre",
      { "data-raw-markdown": "", class: "work-markdown-raw" },
      ["code", 0],
    ];
  },
  addKeyboardShortcuts() {
    return { "Mod-Enter": () => this.editor.commands.exitCode() };
  },
});

// StarterKit's undo history without its Mod-y redo. ⌘Y opens History in the
// app (S-81), so it must reach the host whether or not there is anything to
// redo. Redo stays on Shift-Mod-z.
const MarkdownUndoRedo = Extension.create({
  name: "undoRedo",
  addProseMirrorPlugins() {
    return [
      history(),
      // A paste is a single edit, independent of adjacent keystrokes on
      // either side. This also covers native plain text and block transfers.
      new Plugin({
        filterTransaction(tr) {
          if (tr.docChanged && tr.getMeta("paste")) closeHistory(tr);
          return true;
        },
        appendTransaction(transactions, _old, state) {
          if (transactions.some((tr) => tr.docChanged && tr.getMeta("paste")))
            return closeHistory(state.tr);
        },
      }),
    ];
  },
  addKeyboardShortcuts() {
    const run = (command: typeof undo) => () =>
      command(this.editor.state, this.editor.view.dispatch);
    return {
      "Mod-z": run(undo),
      "Shift-Mod-z": run(redo),
      "Mod-я": run(undo),
      "Shift-Mod-я": run(redo),
    };
  },
});

const FileDocumentBlock = RawBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(FileDocumentBlockView, {
      contentDOMElementTag: "code",
    });
  },
});

function previewBlock(name: string, sourceAttribute: string) {
  return RawBlock.extend({
    name,
    parseHTML() {
      return [{ tag: `pre[${sourceAttribute}]`, preserveWhitespace: "full" }];
    },
    renderHTML() {
      return [
        "pre",
        { [sourceAttribute]: "", class: "work-markdown-raw" },
        ["code", 0],
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(SourcePreviewNodeView, {
        contentDOMElementTag: "code",
      });
    },
  });
}

const MathBlock = previewBlock("mathBlock", "data-math-markdown");
const MermaidBlock = previewBlock("mermaidBlock", "data-mermaid-markdown");

interface ImageSourceOption {
  resolveSource: (url: string) => string | undefined;
}

type WikiSelection = (raw: string) => PickedFile | undefined;

const stopButtonEvent = ({ event }: { event: Event }) =>
  event.target instanceof Element && Boolean(event.target.closest("button"));

const AttachmentUpload = Node.create({
  name: "attachmentUpload",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  marks: "",
  addAttributes() {
    return {
      id: { default: "", rendered: false },
      label: { default: "", rendered: false },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(FileNodeView, { stopEvent: stopButtonEvent });
  },
  renderHTML({ node }) {
    const id: unknown = node.attrs.id;
    const label: unknown = node.attrs.label;
    return [
      "span",
      { "data-attachment-upload": typeof id === "string" ? id : "" },
      typeof label === "string" ? label : "",
    ];
  },
});

const RawInline = Node.create<
  ImageSourceOption & { resolveSelection?: WikiSelection }
>({
  name: "rawInline",
  addOptions() {
    return { resolveSource: (url) => safeUrl(url, true) };
  },
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      raw: { default: "", rendered: false },
      label: { default: "", rendered: false },
      image: { default: false, rendered: false },
      path: { default: "", rendered: false },
      alias: { default: null, rendered: false },
      wiki: { default: false, rendered: false },
      picture: { default: false, rendered: false },
      anchor: { default: null, rendered: false },
      selectedFile: { default: null, rendered: false },
      sourceOffset: { default: null, rendered: false },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(FileNodeView, { stopEvent: stopButtonEvent });
  },
  addInputRules() {
    return [
      new InputRule({
        find: /(?<!\\)(!?)\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]$/,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(
            range.from,
            range.to,
            this.type.create({
              raw: match[0],
              selectedFile: this.options.resolveSelection?.(match[0]) ?? null,
              path: match[2]?.trim(),
              label: match[3]?.trim() || match[2]?.trim(),
              alias: match[3]?.trim(),
              image: match[1] === "!",
              wiki: true,
            }),
          );
        },
      }),
    ];
  },
  renderHTML({ node }) {
    const path: unknown = node.attrs.path;
    const label: unknown = node.attrs.label;
    const src =
      typeof path === "string" && node.attrs.image === true
        ? this.options.resolveSource(path)
        : undefined;
    return src
      ? [
          "img",
          { src, alt: typeof label === "string" ? label : "", loading: "lazy" },
        ]
      : [
          "span",
          { "data-wiki-link": path || undefined },
          typeof label === "string" ? label : "",
        ];
  },
});

const MarkdownImage = Image.extend<ImageOptions & ImageSourceOption>({
  addOptions() {
    return {
      ...(this.parent?.() ?? Image.options),
      resolveSource: (url) => safeUrl(url, true),
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      sourceImage: { default: null, rendered: false, parseHTML: () => null },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(FileNodeView, { stopEvent: stopButtonEvent });
  },
  renderHTML({ HTMLAttributes }) {
    const src: unknown = HTMLAttributes.src;
    return [
      "img",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        src:
          typeof src === "string"
            ? (this.options.resolveSource(src) ?? null)
            : null,
        loading: "lazy",
      }),
    ];
  },
}).configure({ inline: true });

// Keep the range mapped through one transaction so that repeated Tab and
// Shift-Tab operate on the same lines, even for a backwards selection.
function indentCode(editor: Editor, outdent: boolean) {
  const { state, view } = editor;
  const { $from, $to, empty } = state.selection;
  if (
    view.composing ||
    $from.parent.type.name !== "codeBlock" ||
    !$from.sameParent($to)
  )
    return false;

  const tr = state.tr;
  const indent = "    ";
  if (empty && !outdent) {
    tr.insertText(indent);
  } else {
    const text = $from.parent.textContent;
    const start = $from.start();
    // Exclude the last line if the selection ends at its start.
    let end = $to.parentOffset - (empty ? 0 : 1);
    while (end >= $from.parentOffset) {
      const line = end === 0 ? 0 : text.lastIndexOf("\n", end - 1) + 1;
      const pos = start + line;
      if (outdent) {
        const width = /^(?:\t| {1,4})/.exec(text.slice(line))?.[0].length;
        if (width) tr.delete(pos, pos + width);
      } else {
        tr.insertText(indent, pos);
      }
      end = line - 1;
    }
  }
  if (tr.docChanged) view.dispatch(tr.scrollIntoView());
  return true;
}

const MarkdownCode = CodeBlockLowlight.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => indentCode(this.editor, false),
      "Shift-Tab": () => indentCode(this.editor, true),
    };
  },
  addAttributes() {
    return { ...this.parent?.(), meta: { default: null, rendered: false } };
  },
}).configure({ lowlight });

const FileQueryCode = MarkdownCode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(FileQueryCodeView, {
      contentDOMElementTag: "span",
    });
  },
});

const MarkdownTaskList = TaskList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ordered: { default: false, rendered: false },
      start: { default: 1, rendered: false },
    };
  },
});

const MarkdownTaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      taskMarker: {
        default: null,
        keepOnSplit: false,
        parseHTML: (element) => element.getAttribute("data-task-status"),
        renderHTML: (attrs) =>
          isCustomTaskStatus(attrs.taskMarker) || attrs.taskMarker === "X"
            ? { "data-task-status": attrs.taskMarker }
            : {},
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(TaskItemView);
  },
}).configure({ nested: true });

const MarkdownDetailsSummary = DetailsSummary.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      level: {
        default: null,
        renderHTML: (attributes) => ({ "data-level": attributes.level }),
      },
      evidenceOpening: { default: null, rendered: false },
      evidenceClosing: { default: null, rendered: false },
    };
  },
});

const EvidenceAccordion = Node.create({
  name: "evidenceAccordion",
  group: "block",
  content: "details+",
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      evidenceOpening: {
        default: "{% accordion single=true %}",
        rendered: false,
      },
      evidenceClosing: { default: "{% /accordion %}", rendered: false },
    };
  },
  renderHTML() {
    return ["div", { "data-type": this.name }, 0];
  },
});

function evidenceDetails(node: ProseMirrorNode) {
  const summary = node.firstChild;
  const opening: unknown = summary?.attrs.evidenceOpening;
  return summary?.attrs.level === null && typeof opening === "string"
    ? readEvidenceDisclosureOpening(opening)
    : undefined;
}

const MarkdownDetails = Details.extend({
  addNodeView() {
    const render = this.parent?.();
    if (!render) return null;
    return (props) => {
      const config = evidenceDetails(props.node);
      if (!config) {
        const view = render(props);
        const update = view.update?.bind(view);
        if (!update) return view;
        let current = props;
        view.dom.addEventListener("work-system:reveal-markdown-anchor", () => {
          const { node, decorations, innerDecorations } = current;
          update(
            node.type.create(
              { ...node.attrs, open: true },
              node.content,
              node.marks,
            ),
            decorations,
            innerDecorations,
          );
        });
        return {
          ...view,
          update(node, decorations, innerDecorations) {
            if (evidenceDetails(node)) return false;
            current = { ...current, node, decorations, innerDecorations };
            return update(node, decorations, innerDecorations);
          },
        };
      }
      const pos = props.getPos();
      const resolved =
        pos === undefined ? undefined : props.editor.state.doc.resolve(pos);
      const item = config.kind === "accordion_item";
      let expanded = item
        ? config.open &&
          resolved?.parent.type.name === "evidenceAccordion" &&
          resolved.parent.children.findIndex(
            (node) => node.attrs.open === true,
          ) === resolved.index()
        : evidenceDetailsInitialOpen(
            config.open,
            config.openMobile,
            globalThis.window,
          );
      const withOpen = (node: typeof props.node) =>
        node.type.create(
          { ...node.attrs, open: expanded },
          node.content,
          node.marks,
        );
      const view = render({ ...props, node: withOpen(props.node) });
      if (!(view.dom instanceof HTMLElement) || !view.update) return view;
      const dom = view.dom;
      const update = view.update.bind(view);
      let current = props;
      const setExpanded = (open: boolean) => {
        expanded = open;
        update(
          withOpen(current.node),
          current.decorations,
          current.innerDecorations,
        );
      };
      const closeItem = "work-system:close-evidence-accordion-item";
      const changeExpansion = (open: boolean) => {
        setExpanded(open);
        const group = dom.parentElement;
        if (item && open && group?.dataset.type === "evidenceAccordion")
          for (const sibling of group.children)
            if (sibling !== dom) sibling.dispatchEvent(new Event(closeItem));
      };
      dom.addEventListener("work-system:reveal-markdown-anchor", () =>
        changeExpansion(true),
      );
      if (item) dom.addEventListener(closeItem, () => setExpanded(false));
      // The body view reads the document's desktop value when it mounts.
      queueMicrotask(() => {
        const body = dom.querySelector<HTMLElement>(
          ":scope > div > [data-type=detailsContent]",
        );
        if (body) body.hidden = !expanded;
      });
      dom.querySelector(":scope > button")?.addEventListener(
        "click",
        (event) => {
          event.stopImmediatePropagation();
          changeExpansion(!expanded);
          current.editor.commands.focus(undefined, { scrollIntoView: false });
        },
        { capture: true },
      );
      return {
        ...view,
        update(node, decorations, innerDecorations) {
          if (evidenceDetails(node)?.kind !== config.kind) return false;
          current = { ...current, node, decorations, innerDecorations };
          return update(withOpen(node), decorations, innerDecorations);
        },
      };
    };
  },
});

export function editorExtensions(
  placeholder: () => string,
  resolveSource?: ImageSourceOption["resolveSource"],
  resolveSelection?: WikiSelection,
  issueLinks?: () => ReadonlySet<string> | undefined,
  fileQueries = false,
  isSelf?: (id: string) => boolean,
  teams?: () => readonly TeamMention[],
  editThreadReference?: (href: string, position: number) => void,
) {
  return [
    StarterKit.configure({
      orderedList: false,
      listItem: false,
      codeBlock: false,
      underline: false,
      undoRedo: false,
      link: false,
    }),
    linkWithThreadReferences(editThreadReference).configure({
      openOnClick: false,
      enableClickSelection: true,
      defaultProtocol: "https",
      // M-08: only text that starts with http://, https:// or www. becomes a
      // link while typing or pasting, like GitHub. File names such as
      // notes.md stay plain text.
      shouldAutoLink: (url) => /^(?:https?:\/\/|www\.)/i.test(url),
      isAllowedUri: (url) =>
        safeUrl(url) !== undefined || threadReference(url) !== undefined,
      HTMLAttributes: { target: null, rel: null },
    }),
    MarkdownUndoRedo,
    ParagraphChildren,
    FormattedList,
    FormattedListItem,
    EditorPlaceholder.configure({ placeholder, showOnlyCurrent: false }),
    TableKit.configure({ table: { allowTableNodeSelection: true } }),
    MarkdownTaskList,
    MarkdownTaskItem,
    resolveSource ? MarkdownImage.configure({ resolveSource }) : MarkdownImage,
    fileQueries ? FileQueryCode : MarkdownCode,
    MarkdownUnderline,
    MarkdownSuperscript,
    MarkdownSubscript,
    MarkdownKbd,
    MarkdownInlineColor,
    MarkdownHighlight,
    isSelf ? MarkdownMention.configure({ isSelf }) : MarkdownMention,
    MarkdownPreservedAddress,
    MarkdownInlineReferences.configure({
      ...(issueLinks && { issueLinks }),
      ...(teams && { teams }),
    }),
    Callout,
    CalloutTitle,
    MarkdownDetails.configure({ persist: true, openWithoutDelay: true }),
    MarkdownDetailsSummary,
    DetailsContent,
    EvidenceAccordion,
    PropertiesBlock,
    fileQueries ? FileDocumentBlock : RawBlock,
    MathBlock,
    MermaidBlock,
    ComposerSkill,
    AttachmentUpload,
    resolveSource
      ? RawInline.configure({ resolveSource, resolveSelection })
      : RawInline,
    SourceBlock,
  ];
}
