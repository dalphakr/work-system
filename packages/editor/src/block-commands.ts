import type { ChainedCommands, Editor } from "@tiptap/core";
import { Fragment, type Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { MarkdownFileContext } from "@work-system/markdown";
import type { HostPickerScope, MarkdownHostPicker } from "./host-picker.ts";

export type HeadingLevel = 1 | 2 | 3;
export type ToggleHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface SlashBlockCommandSpec {
  id: string;
  label: string;
  kind: "command" | "image" | "file";
  slash?: (chain: ChainedCommands) => ChainedCommands;
}

export interface TurnIntoCommandSpec {
  id: string;
  label: string;
  isActive: (editor: Editor) => boolean;
  turnInto: (editor: Editor, chain: ChainedCommands) => ChainedCommands;
}

export function hasContextFilePicker(
  files: MarkdownFileContext | undefined,
): boolean {
  return Boolean(
    files &&
      (files.pickerState !== undefined ||
        files.files !== undefined ||
        files.options !== undefined ||
        files.recents !== undefined),
  );
}

export function canOpenFilePicker(input: {
  files?: MarkdownFileContext;
  hostPicker?: MarkdownHostPicker;
  hostPickerScope?: HostPickerScope;
}): boolean {
  const scope = input.hostPickerScope ?? "all";
  return Boolean(
    (input.hostPicker && scope === "all") || hasContextFilePicker(input.files),
  );
}

function detailsSummaryLevel(editor: Editor): number | null {
  const level: unknown = editor.getAttributes("detailsSummary").level;
  return typeof level === "number" && Number.isInteger(level) ? level : null;
}

function isPlainParagraph(editor: Editor): boolean {
  return (
    editor.isActive("paragraph") &&
    !editor.isActive("bulletList") &&
    !editor.isActive("orderedList") &&
    !editor.isActive("taskList") &&
    !editor.isActive("blockquote") &&
    !editor.isActive("details")
  );
}

function resetBlock(editor: Editor, chain: ChainedCommands): ChainedCommands {
  let next = chain;
  if (editor.isActive("details")) next = next.unsetDetails();
  return next.clearNodes();
}

function sectionHeadingLevel(node: Node): number | undefined {
  const level: unknown =
    node.type.name === "heading"
      ? node.attrs.level
      : node.type.name === "details"
        ? node.firstChild?.attrs.level
        : undefined;
  return typeof level === "number" ? level : undefined;
}

function wrapHeadingSection(chain: ChainedCommands, level: HeadingLevel) {
  return chain.command(({ tr, dispatch }) => {
    const { $from, $to } = tr.selection;
    if (!$from.sameParent($to) || $from.parent.type.name !== "heading")
      return false;
    const heading = $from.parent;
    const originalLevel = sectionHeadingLevel(heading);
    if (originalLevel === undefined) return false;
    const parent = $from.node(-1);
    const index = $from.index(-1);
    const start = $from.before();
    let end = $from.after();
    let next = index + 1;
    const children: Node[] = [];
    for (; next < parent.childCount; next++) {
      const sibling = parent.child(next);
      const boundary = sectionHeadingLevel(sibling);
      if (boundary !== undefined && boundary <= originalLevel) break;
      children.push(sibling);
      end += sibling.nodeSize;
    }
    const { details, detailsSummary, detailsContent } =
      tr.doc.type.schema.nodes;
    if (!details || !detailsSummary || !detailsContent) return false;
    const content = detailsContent.createAndFill(null, children);
    if (!content) return false;
    const wrapper = details.create(null, [
      detailsSummary.create({ level }, heading.content),
      content,
    ]);
    if (!parent.canReplace(index, next, Fragment.from(wrapper))) return false;
    if (dispatch) {
      const { anchor, head } = tr.selection;
      tr.replaceWith(start, end, wrapper);
      tr.setSelection(TextSelection.create(tr.doc, anchor + 1, head + 1));
    }
    return true;
  });
}

function unwrapHeadingSection(chain: ChainedCommands, level: HeadingLevel) {
  return chain.command(({ tr, dispatch }) => {
    const { $from, $to } = tr.selection;
    if (!$from.sameParent($to) || $from.parent.type.name !== "detailsSummary")
      return false;
    const summary = $from.parent;
    const wrapper = $from.node(-1);
    const body = wrapper.lastChild;
    if (!body || sectionHeadingLevel(wrapper) === undefined) return false;
    const heading = tr.doc.type.schema.nodes.heading?.create(
      { level },
      summary.content,
    );
    if (!heading) return false;
    const empty =
      body.childCount === 1 &&
      body.firstChild?.type.name === "paragraph" &&
      !body.firstChild.content.size;
    const blocks = Fragment.from(heading).append(
      empty ? Fragment.empty : body.content,
    );
    const index = $from.index(-2);
    if (!$from.node(-2).canReplace(index, index + 1, blocks)) return false;
    if (dispatch) {
      const { anchor, head } = tr.selection;
      tr.replaceWith($from.before(-1), $from.after(-1), blocks);
      tr.setSelection(TextSelection.create(tr.doc, anchor - 1, head - 1));
    }
    return true;
  });
}

function slashHeadingCommand(level: HeadingLevel): SlashBlockCommandSpec {
  return {
    id: `block:Heading ${level}`,
    label: `Heading ${level}`,
    kind: "command",
    slash: (chain) => chain.setHeading({ level }),
  };
}

function slashToggleHeadingCommand(
  level: ToggleHeadingLevel,
): SlashBlockCommandSpec {
  return {
    id: `block:Toggle heading ${level}`,
    label: `Toggle heading ${level}`,
    kind: "command",
    slash: (chain) =>
      chain.setDetails().updateAttributes("detailsSummary", { level }),
  };
}

const staticSlashBlockCommands: readonly SlashBlockCommandSpec[] = [
  slashHeadingCommand(1),
  slashHeadingCommand(2),
  slashHeadingCommand(3),
  {
    id: "block:Bulleted list",
    label: "Bulleted list",
    kind: "command",
    slash: (chain) => chain.toggleBulletList(),
  },
  {
    id: "block:Numbered list",
    label: "Numbered list",
    kind: "command",
    slash: (chain) => chain.toggleOrderedList(),
  },
  {
    id: "block:To-do list",
    label: "To-do list",
    kind: "command",
    slash: (chain) => chain.toggleTaskList(),
  },
  {
    id: "block:Quote",
    label: "Quote",
    kind: "command",
    slash: (chain) => chain.setBlockquote(),
  },
  {
    id: "block:Callout",
    label: "Callout",
    kind: "command",
    slash: (chain) =>
      chain.insertContent({
        type: "callout",
        content: [{ type: "calloutTitle" }, { type: "paragraph" }],
      }),
  },
  {
    id: "block:Toggle",
    label: "Toggle",
    kind: "command",
    slash: (chain) => chain.setDetails(),
  },
  slashToggleHeadingCommand(1),
  slashToggleHeadingCommand(2),
  slashToggleHeadingCommand(3),
  slashToggleHeadingCommand(4),
  slashToggleHeadingCommand(5),
  slashToggleHeadingCommand(6),
  {
    id: "block:Code block",
    label: "Code block",
    kind: "command",
    slash: (chain) => chain.setCodeBlock(),
  },
  {
    id: "block:Table",
    label: "Table",
    kind: "command",
    slash: (chain) =>
      chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  },
  {
    id: "block:Divider",
    label: "Divider",
    kind: "command",
    slash: (chain) => chain.setHorizontalRule(),
  },
  {
    id: "block:image",
    label: "Image",
    kind: "image",
  },
];

const linkToFileSlashCommand: SlashBlockCommandSpec = {
  id: "block:link-to-file",
  label: "Link to file",
  kind: "file",
};

/** Returns the block list for the slash menu (01 M-05, 06 559). */
export function getSlashBlockCommandSpecs(
  canLinkFile: boolean,
): readonly SlashBlockCommandSpec[] {
  return canLinkFile
    ? [...staticSlashBlockCommands, linkToFileSlashCommand]
    : staticSlashBlockCommands;
}

function turnIntoHeadingCommand(level: HeadingLevel): TurnIntoCommandSpec {
  return {
    id: `turn-into:Heading ${level}`,
    label: `Heading ${level}`,
    isActive: (editor) => editor.isActive("heading", { level }),
    turnInto: (editor, chain) => {
      if (editor.isActive("detailsSummary") && detailsSummaryLevel(editor))
        return unwrapHeadingSection(chain, level);
      return editor.isActive("heading", { level })
        ? chain
        : resetBlock(editor, chain).setHeading({ level });
    },
  };
}

function turnIntoToggleHeadingCommand(
  level: HeadingLevel,
): TurnIntoCommandSpec {
  return {
    id: `turn-into:Toggle heading ${level}`,
    label: `Toggle heading ${level}`,
    isActive: (editor) =>
      editor.isActive("detailsSummary") &&
      detailsSummaryLevel(editor) === level,
    turnInto: (editor, chain) => {
      const { $from, $to } = editor.state.selection;
      if ($from.sameParent($to) && $from.parent.type.name === "heading")
        return wrapHeadingSection(chain, level);
      if (editor.isActive("details")) {
        return detailsSummaryLevel(editor) === level
          ? chain
          : chain.updateAttributes("detailsSummary", { level });
      }
      return resetBlock(editor, chain)
        .setDetails()
        .updateAttributes("detailsSummary", { level });
    },
  };
}

const turnIntoCommands: readonly TurnIntoCommandSpec[] = [
  {
    id: "turn-into:Text",
    label: "Text",
    isActive: isPlainParagraph,
    turnInto: (editor, chain) =>
      isPlainParagraph(editor)
        ? chain
        : resetBlock(editor, chain).setParagraph(),
  },
  turnIntoHeadingCommand(1),
  turnIntoHeadingCommand(2),
  turnIntoHeadingCommand(3),
  {
    id: "turn-into:Bulleted list",
    label: "Bulleted list",
    isActive: (editor) => editor.isActive("bulletList"),
    turnInto: (editor, chain) => {
      if (editor.isActive("bulletList")) return chain;
      return editor.isActive("orderedList") || editor.isActive("taskList")
        ? chain.toggleBulletList()
        : resetBlock(editor, chain).toggleBulletList();
    },
  },
  {
    id: "turn-into:Numbered list",
    label: "Numbered list",
    isActive: (editor) => editor.isActive("orderedList"),
    turnInto: (editor, chain) => {
      if (editor.isActive("orderedList")) return chain;
      return editor.isActive("bulletList") || editor.isActive("taskList")
        ? chain.toggleOrderedList()
        : resetBlock(editor, chain).toggleOrderedList();
    },
  },
  {
    id: "turn-into:To-do list",
    label: "To-do list",
    isActive: (editor) => editor.isActive("taskList"),
    turnInto: (editor, chain) => {
      if (editor.isActive("taskList")) return chain;
      return editor.isActive("bulletList") || editor.isActive("orderedList")
        ? chain.toggleTaskList()
        : resetBlock(editor, chain).toggleTaskList();
    },
  },
  {
    id: "turn-into:Toggle",
    label: "Toggle",
    isActive: (editor) =>
      editor.isActive("details") && detailsSummaryLevel(editor) === null,
    turnInto: (editor, chain) => {
      if (editor.isActive("details")) {
        return detailsSummaryLevel(editor) === null
          ? chain
          : chain.updateAttributes("detailsSummary", { level: null });
      }
      return resetBlock(editor, chain).setDetails();
    },
  },
  turnIntoToggleHeadingCommand(1),
  turnIntoToggleHeadingCommand(2),
  turnIntoToggleHeadingCommand(3),
  {
    id: "turn-into:Quote",
    label: "Quote",
    isActive: (editor) => editor.isActive("blockquote"),
    turnInto: (editor, chain) =>
      editor.isActive("blockquote")
        ? chain
        : resetBlock(editor, chain).setBlockquote(),
  },
  {
    id: "turn-into:Code block",
    label: "Code block",
    isActive: (editor) => editor.isActive("codeBlock"),
    turnInto: (editor, chain) =>
      editor.isActive("codeBlock")
        ? chain
        : resetBlock(editor, chain).setCodeBlock(),
  },
];

/** Returns text-block conversion commands for the selection toolbar Turn into menu. */
export function getTurnIntoCommandSpecs(): readonly TurnIntoCommandSpec[] {
  return turnIntoCommands;
}

/** Returns the active Turn into block command ID for the current editor selection. */
export function getActiveTurnIntoBlockId(editor: Editor): string | null {
  return turnIntoCommands.find((spec) => spec.isActive(editor))?.id ?? null;
}
