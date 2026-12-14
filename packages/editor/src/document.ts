import type { JSONContent } from "@tiptap/core";
import type { Mark, Node } from "@tiptap/pm/model";
import { readCallout, remarkCallouts } from "@work-system/markdown/callout";
import { markdownProperties } from "@work-system/markdown/frontmatter";
import {
  positionedCellParagraph,
  readHtmlTable,
  tableAlignment,
  tableCellHtmlWidth,
  tableCellStyle,
  tableCellWidth,
  tableScope,
  tableSection,
  tableSpan,
} from "@work-system/markdown/html-table";
import { remarkWorkMath } from "@work-system/markdown/math-syntax";
import {
  readHtmlOrderedList,
  writeHtmlOrderedList,
} from "@work-system/markdown/ordered-list";
import {
  type ParagraphColorData,
  remarkMarkdownContainers,
} from "@work-system/markdown/paragraph-children";
import {
  groupPictureInlines,
  readMarkdownPicture,
  recognizedPicture,
} from "@work-system/markdown/picture";
import type {
  FileReference,
  RawInlineNode,
} from "@work-system/markdown/syntax";
import {
  agentReference,
  attachmentReference,
  displayBlock,
  groupRawInlines,
  inlineParts,
  isColorParagraphClose,
  isInlineColorSpanClose,
  isRawBlock,
  mapInlineHtmlMarks,
  memberReference,
  obsidianHighlightEmoji,
  parseColorParagraphOpen,
  parseInlineColorSpanOpen,
  parseMarkdownColorValue,
  parseObsidianHighlightColor,
  parseObsidianHighlightOpen,
  parseStyleParagraphOpen,
  parseStyleSpanOpen,
  preservedLinkAddress,
  rawInline,
  skillReference,
  skillReferenceUrl,
  sourceOf,
} from "@work-system/markdown/syntax";
import {
  type CustomTaskStatus,
  isCustomTaskStatus,
  readCustomTaskItem,
  taskCheckboxOffset,
} from "@work-system/markdown/task-checkbox";
import {
  groupMarkdownToggles,
  readEvidenceAccordion,
  readEvidenceDisclosureOpening,
  readMarkdownToggle,
} from "@work-system/markdown/toggle";
import type {
  BlockContent,
  Definition,
  DefinitionContent,
  Image,
  ListItem,
  PhrasingContent,
  Root,
  RootContent,
  TableCell,
} from "mdast";
import { defaultHandlers } from "mdast-util-to-markdown";
import { toString as nodeText } from "mdast-util-to-string";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

const markdownParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkWorkMath)
  .use(remarkCallouts)
  .use(remarkMarkdownContainers);

declare module "mdast" {
  interface ListData {
    orderedDelimiter?: "." | ")";
  }
  interface ListItemData {
    sourceNumber?: string;
    taskMarker?: CustomTaskStatus | "X";
  }
}

// Math blocks and inline math serialize as raw HTML nodes; omit remarkWorkMath here
// so literal `$` characters (such as `[$CRM](app://crm)`) are not escaped.
const markdownSerializer = unified()
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkStringify, {
    handlers: {
      list(node, parent, state, info) {
        if (node.data?.htmlOrdered) return writeHtmlOrderedList(node);
        const previous = state.options.bulletOrdered;
        state.options.bulletOrdered = node.data?.orderedDelimiter ?? ".";
        try {
          return defaultHandlers.list(node, parent, state, info);
        } finally {
          state.options.bulletOrdered = previous;
        }
      },
      listItem(node, parent, state, info) {
        const marker = node.data?.taskMarker;
        const serialize = (list: typeof parent) => {
          const value = defaultHandlers.listItem(node, list, state, info);
          if (!marker) return value;
          const result = value.replace(
            /^((?:[-+*]|\d+[.)])[ \t]+\[)[ x](?=\])/u,
            `$1${marker}`,
          );
          const first = node.children[0];
          return isCustomTaskStatus(marker) &&
            first?.type === "paragraph" &&
            !first.children.length
            ? result.replace(
                /^([-+*]|\d+[.)])([ \t]+\[[?-]\]) &#x20;(?=\n|$)/u,
                "$1$2",
              )
            : result;
        };
        const digits = node.data?.sourceNumber;
        if (
          !digits ||
          !/^\d{1,9}$/.test(digits) ||
          parent?.type !== "list" ||
          !parent.ordered ||
          (parent.children[0] === node && Number(digits) !== parent.start)
        ) {
          return serialize(parent);
        }
        // Only the first number controls display. Keep subsequent source numbers
        // (including repeated 1s), letting remark indent continuation lines.
        const single = { ...parent, start: Number(digits), children: [node] };
        const value = serialize(single);
        const padding = digits.length - String(single.start).length;
        if (!padding) return value;
        return value
          .replace(/^\d+/, digits)
          .replace(/\n(?=.)/g, `\n${" ".repeat(padding)}`);
      },
    },
    bullet: "-",
    fences: true,
    emphasis: "*",
    rule: "-",
  });

export type PickedFile = Pick<FileReference, "path" | "line"> & {
  projectId: string;
};

interface ParseContext {
  calloutNames?: number[];
  projectPictures?: boolean;
  selections?: ReadonlyMap<number, PickedFile>;
  source: string;
  definitions: Map<string, Definition>;
}

export function readPreviewBlock(source: string) {
  const [node, trailing] = markdownParser.parse(source).children;
  if (node && !trailing) return displayBlock(node, source);
}

type Marks = NonNullable<JSONContent["marks"]>;

const htmlEditorMarks = {
  u: "underline",
  ins: "underline",
  mark: "highlight",
  sup: "superscript",
  sub: "subscript",
  kbd: "kbd",
} as const;

function readInline(
  nodes: PhrasingContent[],
  ctx: ParseContext,
  marks: Marks = [],
): JSONContent[] {
  return mapInlineHtmlMarks<JSONContent>(
    groupRawInlines(
      groupPictureInlines(
        nodes,
        ctx.source,
        ctx.projectPictures ? recognizedPicture : readMarkdownPicture,
      ),
      ctx.source,
    ),
    readInlineItem,
    (
      { tag, open, close, offset, color, highlightColor, styleColors },
      children,
    ) => {
      if (tag === "span") {
        if (!color && !styleColors) return children;
        return children.map((child) => ({
          ...child,
          marks: [
            {
              type: "inlineColor",
              attrs: {
                ...(color && { color: color.color, role: color.role }),
                open,
                close,
                offset,
                depth: marks.length,
              },
            },
            ...(child.marks ?? []),
          ],
        }));
      }
      if (tag === "mark") {
        return children.map((child) => ({
          ...child,
          marks: [
            {
              type: "highlight",
              attrs: {
                color: highlightColor ?? null,
                open,
                close,
                offset,
                depth: marks.length,
              },
            },
            ...(child.marks ?? []),
          ],
        }));
      }
      return children.map((child) => ({
        ...child,
        marks: [
          {
            type: htmlEditorMarks[tag],
            attrs: { open, close, offset, depth: marks.length },
          },
          ...(child.marks ?? []),
        ],
      }));
    },
    ctx.source,
  );

  function readInlineItem(
    item: PhrasingContent | RawInlineNode,
  ): JSONContent[] {
    if ("kind" in item) {
      return [
        {
          type: "rawInline",
          attrs: {
            raw: item.raw,
            label: item.label,
            ...(item.anchor && { anchor: item.anchor }),
          },
          marks,
        },
      ];
    }
    const node = item;
    if (
      node.type === "html" &&
      (ctx.projectPictures ? recognizedPicture : readMarkdownPicture)(
        node.value,
      )
    )
      return [
        {
          type: "rawInline",
          attrs: { raw: node.value, label: node.value, picture: true },
          marks,
        },
      ];
    if (node.type === "html" && /^<br\s*\/?>$/i.test(node.value))
      return [{ type: "hardBreak" }];
    const raw = rawInline(node, ctx.source);
    if (raw !== undefined)
      return [{ type: "rawInline", attrs: { raw, label: raw }, marks }];
    const offset = node.position?.start.offset;
    const selectedFile =
      offset === undefined ? undefined : ctx.selections?.get(offset);
    if (selectedFile && (node.type === "link" || node.type === "image")) {
      return [
        {
          type: "rawInline",
          attrs: {
            raw: sourceOf(ctx.source, node),
            path: node.url,
            label: nodeText(node),
            image: node.type === "image",
            selectedFile,
            sourceOffset: offset,
          },
          marks,
        },
      ];
    }
    switch (node.type) {
      case "text":
        return inlineParts(
          node,
          ctx.source,
          !marks.some(({ type }) =>
            ["link", "mention", "preservedAddress"].includes(type),
          ),
        ).flatMap((part): JSONContent[] => {
          if (typeof part === "string")
            return part
              .split(/\r?\n/)
              .flatMap((text, index) => [
                ...(index ? [{ type: "hardBreak" }] : []),
                ...(text ? [{ type: "text", text, marks }] : []),
              ]);
          if (part.kind === "tag" || part.kind === "projectIssue")
            return [{ type: "text", text: part.text, marks }];
          const picked =
            part.start === undefined
              ? undefined
              : ctx.selections?.get(part.start);
          return [
            {
              type: "rawInline",
              attrs:
                part.kind === "literal"
                  ? {
                      raw: part.raw,
                      label: part.text,
                      ...(picked && {
                        path: picked.path,
                        selectedFile: picked,
                        sourceOffset: part.start,
                      }),
                    }
                  : {
                      ...part,
                      wiki: true,
                      ...(picked && {
                        selectedFile: picked,
                        sourceOffset: part.start,
                      }),
                    },
              marks,
            },
          ];
        });
      case "break":
        return [{ type: "hardBreak" }];
      case "strong":
      case "emphasis":
      case "delete":
        return readInline(node.children, ctx, [
          ...marks,
          {
            type: { strong: "bold", emphasis: "italic", delete: "strike" }[
              node.type
            ],
          },
        ]);
      case "inlineCode":
        return [
          {
            type: "text",
            text: node.value,
            marks: [...marks, { type: "code" }],
          },
        ];
      case "link":
      case "linkReference": {
        const target =
          node.type === "link" ? node : ctx.definitions.get(node.identifier);
        if (node.type === "link" && attachmentReference(node.url))
          return [
            {
              type: "rawInline",
              attrs: {
                raw: sourceOf(ctx.source, node),
                label: nodeText(node),
                path: node.url,
              },
              marks,
            },
          ];
        const skill = skillReference(target?.url);
        if (skill) return [{ type: "composerSkill", attrs: { ...skill } }];
        return readInline(
          node.children,
          ctx,
          target
            ? [
                ...marks,
                {
                  type:
                    memberReference(target.url) || agentReference(target.url)
                      ? "mention"
                      : preservedLinkAddress(target.url)
                        ? "preservedAddress"
                        : "link",
                  attrs: { href: target.url, title: target.title ?? null },
                },
              ]
            : marks,
        );
      }
      case "image":
      case "imageReference": {
        const target =
          node.type === "image" ? node : ctx.definitions.get(node.identifier);
        return target
          ? [
              {
                type: "image",
                attrs: {
                  src: target.url,
                  alt: node.alt ?? "",
                  title: target.title ?? null,
                  ...(node.type === "image" && {
                    sourceImage: {
                      raw: sourceOf(ctx.source, node),
                      url: node.url,
                      alt: node.alt ?? "",
                      title: node.title ?? null,
                    },
                  }),
                },
                marks,
              },
            ]
          : [];
      }
      default:
        return [];
    }
  }
}

function readBlocks(nodes: RootContent[], ctx: ParseContext) {
  return groupMarkdownToggles(nodes, ctx.source).flatMap((child) =>
    readBlock(child, ctx),
  );
}

function readItem(
  node: ListItem,
  ctx: ParseContext,
  task: boolean,
  taskMarker: CustomTaskStatus | "X" | undefined,
  sourceNumber?: string,
): JSONContent {
  const content = readBlocks(node.children, ctx);
  if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph" });
  return {
    type: task ? "taskItem" : "listItem",
    attrs: {
      checked: task ? node.checked === true : node.checked,
      taskMarker,
      sourceNumber,
      sourceSpread: node.spread,
    },
    content,
  };
}

function readPreviewSource(node: RootContent, source: string) {
  const raw = sourceOf(source, node).replace(/\r\n/g, "\n");
  if (
    (node.type !== "code" && node.type !== "math") ||
    (node.position?.start.column ?? 1) === 1
  )
    return raw;

  // Use the parsed body to remove container markers, retaining the original fences.
  const [opening, ...lines] = raw.split("\n");
  const marker = opening?.match(/^(?:`{3,}|~{3,}|\${2,})/u)?.[0];
  if (!opening || !marker) return raw;
  const closing = lines
    .at(-1)
    ?.match(/^[\t >]*((?:`{3,}|~{3,}|\${2,})[ \t]*)$/u)?.[1];
  if (closing?.startsWith(marker)) {
    return [opening, ...(lines.length > 1 ? [node.value] : []), closing].join(
      "\n",
    );
  }
  return [opening, ...(lines.length ? [node.value] : [])].join("\n");
}

function readBlock(node: RootContent, ctx: ParseContext): JSONContent[] {
  if (node.type === "html") {
    if (
      (ctx.projectPictures ? recognizedPicture : readMarkdownPicture)(
        node.value,
      )
    )
      return [
        {
          type: "paragraph",
          content: readInline([node], ctx),
        },
      ];
    const accordion = readEvidenceAccordion(node.value);
    if (accordion) {
      return [
        {
          type: "evidenceAccordion",
          attrs: {
            evidenceOpening: accordion.opening,
            evidenceClosing: accordion.closing,
          },
          content: accordion.items.map((item) => {
            const body = readBlocks(markdownParser.parse(item.body).children, {
              ...ctx,
              source: item.body,
              selections: undefined,
            });
            return {
              type: "details",
              attrs: { open: item.open },
              content: [
                {
                  type: "detailsSummary",
                  attrs: {
                    evidenceOpening: item.opening,
                    evidenceClosing: item.closing,
                  },
                  content: item.title
                    ? [{ type: "text", text: item.title }]
                    : [],
                },
                {
                  type: "detailsContent",
                  content: body.length ? body : [{ type: "paragraph" }],
                },
              ],
            };
          }),
        },
      ];
    }
    const table = readHtmlTable(node.value);
    if (table) {
      const start = node.position?.start.offset ?? 0;
      return [
        {
          type: "table",
          attrs: { htmlTable: true },
          content: table.flatMap(({ section, rows }) =>
            rows.map((row) => ({
              type: "tableRow",
              attrs: { htmlSection: section },
              content: row.map((cell) => ({
                type: cell.header ? "tableHeader" : "tableCell",
                attrs: {
                  align: cell.align,
                  scope: cell.scope,
                  colspan: cell.colspan ?? 1,
                  rowspan: cell.rowspan ?? 1,
                  dataWidth: cell.dataWidth,
                  htmlWidth: cell.htmlWidth,
                  htmlStyle: cell.htmlStyle,
                },
                content: [
                  {
                    type: "paragraph",
                    content: readInline(
                      positionedCellParagraph(cell, start).children,
                      ctx,
                    ),
                  },
                ],
              })),
            })),
          ),
        },
      ];
    }
    const list = readHtmlOrderedList(node.value);
    if (list)
      return readBlock(list, {
        ...ctx,
        source: node.value,
        selections: undefined,
      });
    const toggle = readMarkdownToggle(node.value);
    if (toggle) {
      const summary = markdownParser.parse(toggle.summary).children[0];
      const local = { ...ctx, source: toggle.body, selections: undefined };
      const body = readBlocks(
        markdownParser.parse(toggle.body).children,
        local,
      );
      return [
        {
          type: "details",
          attrs: { open: toggle.open },
          content: [
            {
              type: "detailsSummary",
              attrs: {
                level: toggle.level,
                ...(toggle.evidence && {
                  evidenceOpening: toggle.evidence.opening,
                  evidenceClosing: toggle.evidence.closing,
                }),
              },
              content:
                !toggle.evidence && summary?.type === "paragraph"
                  ? readInline(summary.children, {
                      ...ctx,
                      source: toggle.summary,
                      selections: undefined,
                    })
                  : toggle.summary
                    ? [{ type: "text", text: toggle.summary }]
                    : [],
            },
            {
              type: "detailsContent",
              content: body.length ? body : [{ type: "paragraph" }],
            },
          ],
        },
      ];
    }
  }
  const preview = displayBlock(node, ctx.source);
  if (preview) {
    return [
      {
        type: preview.kind === "math" ? "mathBlock" : "mermaidBlock",
        content: [{ type: "text", text: readPreviewSource(node, ctx.source) }],
      },
    ];
  }
  if (node.type === "yaml") {
    const raw = sourceOf(ctx.source, node);
    if (markdownProperties(raw))
      return [{ type: "propertiesBlock", attrs: { raw } }];
  }
  if (isRawBlock(node, ctx.source)) {
    const text =
      node.type === "html"
        ? node.value
        : node.type === "code"
          ? readPreviewSource(node, ctx.source)
          : sourceOf(ctx.source, node);
    return [
      {
        type: "rawBlock",
        content: text ? [{ type: "text", text }] : [],
      },
    ];
  }
  switch (node.type) {
    case "paragraph":
      return [
        {
          type: "paragraph",
          attrs: paragraphColorAttrs(node.data?.paragraphColor),
          content: readInline(node.children, ctx),
        },
      ];
    case "heading":
      return [
        {
          type: "heading",
          attrs: { level: node.depth },
          content: readInline(node.children, ctx),
        },
      ];
    case "blockquote": {
      if (node.data?.paragraphChildren)
        return [
          {
            type: "paragraphChildren",
            attrs: paragraphColorAttrs(node.data.paragraphColor),
            content: readBlocks(node.children, ctx),
          },
        ];
      const callout = node.data?.htmlQuote
        ? undefined
        : readCallout(node, ctx.source);
      if (callout) {
        const start = node.position?.start.offset;
        if (start !== undefined && ctx.calloutNames)
          ctx.calloutNames.push(ctx.source.indexOf("[!", start) + 2);
        const content = readBlocks(callout.body, ctx);
        return [
          {
            type: "callout",
            attrs: { name: callout.name, fold: callout.fold },
            content: [
              {
                type: "calloutTitle",
                attrs: { name: callout.name },
                content: readInline(callout.title, ctx),
              },
              ...(content.length ? content : [{ type: "paragraph" }]),
            ],
          },
        ];
      }
      return [
        {
          type: "blockquote",
          attrs: { htmlQuote: node.data?.htmlQuote ?? false },
          content: readBlocks(node.children, ctx),
        },
      ];
    }
    case "thematicBreak":
      return [{ type: "horizontalRule" }];
    case "code":
      return [
        {
          type: "codeBlock",
          attrs: { language: node.lang, meta: node.meta },
          content: node.value ? [{ type: "text", text: node.value }] : [],
        },
      ];
    case "list": {
      const lists: JSONContent[] = [];
      for (const [index, item] of node.children.entries()) {
        const custom = readCustomTaskItem(ctx.source, item);
        const task = !!custom || typeof item.checked === "boolean";
        const checkbox = taskCheckboxOffset(ctx.source, item);
        const taskMarker =
          custom?.status ??
          (checkbox !== undefined && ctx.source[checkbox] === "X"
            ? "X"
            : undefined);
        const type = task
          ? "taskList"
          : node.ordered
            ? "orderedList"
            : "bulletList";
        const offset = item.position?.start.offset;
        const marker =
          node.ordered && offset !== undefined
            ? /^(\d{1,9})([.)])/.exec(ctx.source.slice(offset, offset + 10))
            : null;
        const parsed = readItem(
          custom
            ? {
                ...item,
                children: [custom.paragraph, ...item.children.slice(1)],
              }
            : item,
          ctx,
          task,
          taskMarker,
          marker?.[1],
        );
        const previous = lists.at(-1);
        if (previous?.type === type) {
          previous.content?.push(parsed);
        } else {
          lists.push({
            type,
            attrs: {
              start: (node.start ?? 1) + index,
              ordered: node.ordered ?? false,
              orderedDelimiter: marker?.[2],
              ...(node.data?.htmlOrdered && {
                htmlOrdered: true,
                type: node.data.hProperties?.type,
                hangul: node.data.hProperties?.dataFormat === "hangul",
                explicitStart: node.data.hProperties?.start !== undefined,
              }),
              sourceSpread: node.spread,
            },
            content: [parsed],
          });
        }
      }
      return lists;
    }
    case "table":
      return [
        {
          type: "table",
          content: node.children.map((row, rowIndex) => ({
            type: "tableRow",
            content: row.children.map((cell, column) => ({
              type: rowIndex ? "tableCell" : "tableHeader",
              attrs: { align: node.align?.[column] ?? null },
              content: [
                { type: "paragraph", content: readInline(cell.children, ctx) },
              ],
            })),
          })),
        },
      ];
    case "definition":
      return [
        {
          type: "rawBlock",
          content: [{ type: "text", text: sourceOf(ctx.source, node) }],
        },
      ];
    default:
      return [];
  }
}

interface SourceBlock {
  calloutNames?: number[];
  gfmCells?: ReturnType<typeof gfmCellRange>[][];
  start: number;
  id: number;
  raw: string;
  gap: string;
  lines?: { start: number; end: number };
  nodes: Node[];
}

export function readDocument(
  source: string,
  selections?: ReadonlyMap<number, PickedFile>,
  projectPictures = false,
) {
  // remark-parse strips a leading UTF-8 BOM before computing offsets.
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = bom ? source.slice(1) : source;
  const tree = markdownParser.parse(body);
  const definitions = new Map<string, Definition>();
  for (const node of tree.children) {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
  }

  const ctx = { source: body, definitions, selections, projectPictures };
  const blocks: SourceBlock[] = [];
  const content: JSONContent[] = [];
  const nodes = groupMarkdownToggles(tree.children, body);
  const prefixEnd = nodes[0]?.position?.start.offset ?? 0;
  let end = prefixEnd;
  for (const node of nodes) {
    const start = node.position?.start.offset ?? end;
    const blockEnd = node.position?.end.offset ?? start;
    const id = blocks.length;
    const calloutNames: number[] = [];
    const parsed = readBlock(node, { ...ctx, calloutNames });
    blocks.push({
      start: start + bom.length,
      calloutNames: calloutNames.length
        ? calloutNames.map((offset) => offset - start)
        : undefined,
      id,
      raw: body.slice(start, blockEnd),
      gfmCells:
        node.type === "table"
          ? node.children.map((row) =>
              row.children.map((cell) => gfmCellRange(cell, body, start)),
            )
          : undefined,
      gap: body.slice(end, start),
      lines: node.position && {
        start: node.position.start.line,
        end: node.position.end.line,
      },
      nodes: [],
    });
    content.push(
      ...parsed.map((item) => ({
        ...item,
        attrs: { ...item.attrs, sourceBlock: id },
      })),
    );
    end = blockEnd;
  }
  if (!content.length) content.push({ type: "paragraph" });
  return {
    content: { type: "doc", content },
    blocks,
    prefix: bom + body.slice(0, prefixEnd),
    suffix: body.slice(end),
    newline: body.includes("\r\n") ? "\r\n" : "\n",
  };
}

type SourceDocument = ReturnType<typeof readDocument>;

function sourceId(node: Node): number | undefined {
  const id: unknown = node.attrs.sourceBlock;
  if (typeof id === "number") return id;
}

export function bindSource(document: SourceDocument, doc: Node): void {
  for (const block of document.blocks) block.nodes = [];
  doc.forEach((node) => {
    const id = sourceId(node);
    if (id !== undefined) document.blocks[id]?.nodes.push(node);
  });
}

function writeMarked(
  content: PhrasingContent[],
  mark: Mark,
): PhrasingContent[] {
  switch (mark.type.name) {
    case "bold":
      return [{ type: "strong", children: content }];
    case "italic":
      return [{ type: "emphasis", children: content }];
    case "strike":
      return [{ type: "delete", children: content }];
    case "superscript":
    case "subscript":
    case "kbd":
    case "underline": {
      const open = stringAttr(mark, "open");
      const close = stringAttr(mark, "close");
      const fallback =
        mark.type.name === "underline"
          ? "u"
          : mark.type.name === "superscript"
            ? "sup"
            : mark.type.name === "subscript"
              ? "sub"
              : "kbd";
      const name = /^<(u|ins|sup|sub|kbd)[ \t]*>$/iu
        .exec(open)?.[1]
        ?.toLowerCase();
      const valid =
        (name === fallback || (fallback === "u" && name === "ins")) &&
        /^<\/(u|ins|sup|sub|kbd)[ \t]*>$/iu.exec(close)?.[1]?.toLowerCase() ===
          name;
      return [
        { type: "html", value: valid ? open : `<${fallback}>` },
        ...content,
        { type: "html", value: valid ? close : `</${fallback}>` },
      ];
    }
    case "highlight": {
      const color = parseObsidianHighlightColor(stringAttr(mark, "color"));
      const open = stringAttr(mark, "open");
      const close = stringAttr(mark, "close");
      if (color) {
        const parsedOpen = parseObsidianHighlightOpen(open);
        const valid = parsedOpen?.color === color && close === "==";
        return [
          {
            type: "html",
            value: valid ? open : `==${obsidianHighlightEmoji(color)}`,
          },
          ...content,
          { type: "html", value: "==" },
        ];
      }
      const html =
        /^<mark[ \t]*>$/iu.test(open) && /^<\/mark[ \t]*>$/iu.test(close);
      return [
        { type: "html", value: html ? open : "==" },
        ...content,
        { type: "html", value: html ? close : "==" },
      ];
    }
    case "inlineColor": {
      const open = stringAttr(mark, "open");
      const close = stringAttr(mark, "close");
      if (parseStyleSpanOpen(open) && isInlineColorSpanClose(close)) {
        return [
          { type: "html", value: open },
          ...content,
          { type: "html", value: close },
        ];
      }
      const color = stringAttr(mark, "color");
      const role = mark.attrs.role === "background" ? "background" : "text";
      const parsedColor = parseMarkdownColorValue(
        role === "background" ? `${color}_bg` : color,
      );
      if (!parsedColor) return content;
      const fallbackValue =
        parsedColor.role === "background"
          ? `${parsedColor.color}_bg`
          : parsedColor.color;
      const parsedOpen = parseInlineColorSpanOpen(open);
      const valid =
        parsedOpen?.color === parsedColor.color &&
        parsedOpen.role === parsedColor.role &&
        isInlineColorSpanClose(close);
      return [
        {
          type: "html",
          value: valid ? open : `<span color="${fallbackValue}">`,
        },
        ...content,
        { type: "html", value: valid ? close : "</span>" },
      ];
    }
    case "mention":
    case "preservedAddress":
    case "link":
      return [
        {
          type: "link",
          url: stringAttr(mark, "href"),
          title: stringAttr(mark, "title") || undefined,
          children: content,
        },
      ];
    default:
      return content;
  }
}

function stringAttr(node: Node | Mark, name: string): string {
  const value: unknown = node.attrs[name];
  return typeof value === "string" ? value : "";
}

function imageMarkup(node: Node): { image: Image; raw?: string } {
  const image: Image = {
    type: "image",
    url: stringAttr(node, "src"),
    alt: stringAttr(node, "alt"),
    title: typeof node.attrs.title === "string" ? node.attrs.title : null,
  };
  const original: unknown = node.attrs.sourceImage;
  if (
    original &&
    typeof original === "object" &&
    "raw" in original &&
    typeof original.raw === "string" &&
    "url" in original &&
    original.url === image.url &&
    "alt" in original &&
    original.alt === image.alt &&
    "title" in original &&
    original.title === image.title
  )
    return { image, raw: original.raw };
  return { image };
}

export function imageReferenceMarkdown(node: Node): string {
  const { raw, image } = imageMarkup(node);
  return raw ?? stringify([{ type: "paragraph", children: [image] }]);
}

// ProseMirror orders marks by schema rank. Restore the source nesting when a
// paragraph contains both HTML tags and Markdown delimiters.
export function sourceOrderedMarks(node: Node) {
  const marks = node.marks.filter((mark) => mark.type.name !== "code");
  const isHtmlMark = (mark: Mark) =>
    mark.type.name === "underline" ||
    mark.type.name === "superscript" ||
    mark.type.name === "subscript" ||
    mark.type.name === "kbd" ||
    mark.type.name === "inlineColor" ||
    (mark.type.name === "highlight" && mark.attrs.open != null);
  if (!marks.some(isHtmlMark)) return marks;
  const ordered = marks.filter((mark) => !isHtmlMark(mark));
  const htmlMarks = marks
    .map((mark, index) => ({ mark, index }))
    .filter(({ mark }) => isHtmlMark(mark))
    .sort((a, b) => {
      const depthDiff = b.mark.attrs.depth - a.mark.attrs.depth;
      if (depthDiff) return depthDiff;
      if (a.mark.attrs.offset != null && b.mark.attrs.offset != null)
        return b.mark.attrs.offset - a.mark.attrs.offset;
      return b.index - a.index;
    });
  for (const { mark } of htmlMarks) ordered.splice(mark.attrs.depth, 0, mark);
  return ordered;
}

function writeInline(parent: Node, tableCell = false): PhrasingContent[] {
  // Each open mark collects adjacent runs before the Markdown delimiters are written.
  const stack: { mark: Mark; content: PhrasingContent[] }[] = [];
  const output: PhrasingContent[] = [];
  const append = (content: PhrasingContent[]) =>
    (stack.at(-1)?.content ?? output).push(...content);
  const close = () => {
    const last = stack.pop();
    if (last) append(writeMarked(last.content, last.mark));
  };

  const children: Node[] = [];
  let hasUpload = false;
  parent.forEach((child) => {
    children.push(child);
    if (child.type.name === "attachmentUpload") hasUpload = true;
  });
  const visible: Node[] = [];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child || child.type.name === "attachmentUpload") continue;
    if (hasUpload && child.type.name === "hardBreak") {
      const adjacentUpload =
        children[i - 1]?.type.name === "attachmentUpload" ||
        children[i + 1]?.type.name === "attachmentUpload";
      if (adjacentUpload) {
        const hasVisibleAfter = children
          .slice(i + 1)
          .some(
            (next) =>
              next.type.name !== "attachmentUpload" &&
              next.type.name !== "hardBreak",
          );
        if (
          !visible.length ||
          !hasVisibleAfter ||
          visible.at(-1)?.type.name === "hardBreak"
        )
          continue;
      }
    }
    visible.push(child);
  }

  for (const node of visible) {
    const marks = sourceOrderedMarks(node);
    let shared = 0;
    for (const mark of marks) {
      if (!stack[shared]?.mark.eq(mark)) break;
      shared++;
    }
    while (stack.length > shared) close();
    for (const mark of marks.slice(shared)) stack.push({ mark, content: [] });

    switch (node.type.name) {
      case "composerSkill": {
        const harness = stringAttr(node, "harness");
        const name = stringAttr(node, "name");
        if (
          name &&
          (harness === "codex" ||
            harness === "claude" ||
            harness === "work-system")
        ) {
          append([
            {
              type: "link",
              url: skillReferenceUrl({ harness, name }),
              children: [{ type: "text", value: `/${name}` }],
            },
          ]);
        }
        break;
      }
      case "hardBreak":
        append(
          tableCell
            ? [{ type: "html", value: "<br>" }]
            : [{ type: "text", value: "\n" }],
        );
        break;
      case "rawInline":
        append([{ type: "html", value: stringAttr(node, "raw") }]);
        break;
      case "image": {
        const { raw, image } = imageMarkup(node);
        // Multiline source slices can include surrounding list or quote markers.
        append([
          raw && !/[\r\n]/u.test(raw) ? { type: "html", value: raw } : image,
        ]);
        break;
      }
      default:
        if (node.text) {
          const code = node.marks.some((mark) => mark.type.name === "code");
          append([
            code
              ? { type: "inlineCode", value: node.text }
              : { type: "text", value: node.text },
          ]);
        }
    }
  }

  while (stack.length) close();
  return output;
}

function writeChildren(node: Node): (BlockContent | DefinitionContent)[] {
  const children: (BlockContent | DefinitionContent)[] = [];
  node.forEach((child) => {
    const block = writeBlock(child);
    if (block) children.push(block);
  });
  return children;
}

function paragraphColorAttrs(color: ParagraphColorData | undefined) {
  if (!color) return undefined;
  return {
    ...("color" in color && {
      paragraphColor: color.color,
      paragraphColorRole: color.role,
    }),
    paragraphColorOpen: color.open,
    paragraphColorClose: color.close,
    ...(color.openSuffix !== undefined && {
      paragraphColorOpenSuffix: color.openSuffix,
    }),
    ...(color.closePrefix !== undefined && {
      paragraphColorClosePrefix: color.closePrefix,
    }),
  };
}

function paragraphColorTags(node: Node) {
  const open = stringAttr(node, "paragraphColorOpen");
  const close = stringAttr(node, "paragraphColorClose");
  if (parseStyleParagraphOpen(open))
    return { open, close: isColorParagraphClose(close) ? close : "</p>" };
  const color = stringAttr(node, "paragraphColor");
  if (!color) return;
  const role =
    node.attrs.paragraphColorRole === "background" ? "background" : "text";
  const parsedColor = parseMarkdownColorValue(
    role === "background" ? `${color}_bg` : color,
  );
  if (!parsedColor) return;
  const fallbackValue =
    parsedColor.role === "background"
      ? `${parsedColor.color}_bg`
      : parsedColor.color;
  const parsedOpen = parseColorParagraphOpen(open);
  const valid =
    parsedOpen?.color === parsedColor.color &&
    parsedOpen.role === parsedColor.role &&
    isColorParagraphClose(close);
  return {
    open: valid ? open : `<p color="${fallbackValue}">`,
    close: valid ? close : "</p>",
  };
}

function writeBlock(node: Node): BlockContent | DefinitionContent | undefined {
  switch (node.type.name) {
    case "paragraph": {
      const inline = writeInline(node);
      const tags = paragraphColorTags(node);
      if (tags && inline.length > 0) {
        const body = stringify([{ type: "paragraph", children: inline }]);
        if (body.trim()) {
          const openSuffix = stringAttr(
            node,
            "paragraphColorOpenSuffix",
          ).replace(/\r\n/g, "\n");
          const closePrefix = stringAttr(
            node,
            "paragraphColorClosePrefix",
          ).replace(/\r\n/g, "\n");
          return {
            type: "html",
            value: `${tags.open}${openSuffix}${body}${closePrefix}${tags.close}`,
          };
        }
      }
      return { type: "paragraph", children: inline };
    }
    case "heading": {
      const level: unknown = node.attrs.level;
      const depth =
        level === 1 || level === 2 || level === 3 || level === 4 || level === 5
          ? level
          : 6;
      return { type: "heading", depth, children: writeInline(node) };
    }
    case "horizontalRule":
      return { type: "thematicBreak" };
    case "codeBlock":
      return {
        type: "code",
        lang: stringAttr(node, "language") || undefined,
        meta: stringAttr(node, "meta") || undefined,
        value: node.textContent,
      };
    case "paragraphChildren": {
      const [head, ...children] = writeChildren(node);
      if (head) {
        // A CommonMark HTML block consumes nonblank lines after its own closing tag.
        const last = children.at(-1);
        const gap =
          last?.type === "html" && !/<\/(?:p[ \t]*|quote)>$/iu.test(last.value)
            ? "\n\n"
            : "\n";
        const tags = paragraphColorTags(node);
        const open = tags?.open ?? "<p>";
        const close = tags?.close ?? "</p>";
        return {
          type: "html",
          value: `${open}\n${stringify([head])}\n\n${stringify(children)}${gap}${close}`,
        };
      }
      return;
    }
    case "propertiesBlock":
      return { type: "html", value: stringAttr(node, "raw") };
    case "mathBlock":
    case "mermaidBlock":
    case "rawBlock":
      return { type: "html", value: node.textContent };
    case "evidenceAccordion":
      return {
        type: "html",
        value: [
          stringAttr(node, "evidenceOpening"),
          stringify(writeChildren(node)),
          stringAttr(node, "evidenceClosing"),
        ].join("\n\n"),
      };
    case "details": {
      const summary = node.firstChild;
      const body = node.lastChild;
      if (!summary || !body) return;
      const level: unknown = summary.attrs.level;
      const evidence =
        level === null &&
        readEvidenceDisclosureOpening(stringAttr(summary, "evidenceOpening"));
      if (evidence) {
        const title = summary.textContent;
        const opening =
          title === evidence.title
            ? evidence.source
            : evidence.source.slice(0, evidence.titleStart) +
              JSON.stringify(title) +
              evidence.source.slice(evidence.titleEnd);
        const contents = stringify(writeChildren(body));
        return {
          type: "html",
          value: [
            opening.replace(/\r\n/g, "\n"),
            contents,
            stringAttr(summary, "evidenceClosing"),
          ]
            .filter(Boolean)
            .join("\n\n"),
        };
      }
      const label = stringify([
        { type: "paragraph", children: writeInline(summary) },
      ]);
      const title =
        typeof level === "number" && level >= 1 && level <= 6
          ? `<h${level}>${label}</h${level}>`
          : label;
      const open = node.attrs.open === true ? " open" : "";
      return {
        type: "html",
        value: `<details${open}>\n<summary>${title}</summary>\n\n${stringify(writeChildren(body))}\n\n</details>`,
      };
    }
    case "callout": {
      const title = node.firstChild;
      if (!title) return;
      const marker = `[!${stringAttr(node, "name")}]${stringAttr(node, "fold")}`;
      const heading = stringify([
        { type: "paragraph", children: writeInline(title) },
      ]);
      const body = stringify(writeChildren(node));
      const value =
        marker + (heading ? ` ${heading}` : "") + (body ? `\n${body}` : "");
      return { type: "blockquote", children: [{ type: "html", value }] };
    }
    case "blockquote": {
      const children = writeChildren(node);
      if (node.attrs.htmlQuote) {
        const [head, ...rest] = children;
        const body = stringify(rest);
        const last = rest.at(-1);
        const gap =
          last?.type === "html" && !/<\/(?:p|quote)>$/u.test(last.value)
            ? "\n\n"
            : "\n";
        return {
          type: "html",
          value: `<quote>\n${head ? stringify([head]) : ""}\n\n${body ? body + gap : ""}</quote>`,
        };
      }
      return { type: "blockquote", children };
    }
    case "orderedList":
    case "bulletList":
    case "taskList": {
      const items: ListItem[] = [];
      node.forEach((item) => {
        const marker: unknown = item.attrs.taskMarker;
        const checked =
          item.type.name === "taskItem"
            ? item.attrs.checked === true
            : undefined;
        items.push({
          type: "listItem",
          checked,
          spread:
            typeof item.attrs.sourceSpread === "boolean"
              ? item.attrs.sourceSpread
              : undefined,
          data: {
            sourceNumber: stringAttr(item, "sourceNumber"),
            taskMarker:
              isCustomTaskStatus(marker) || (checked && marker === "X")
                ? marker
                : undefined,
          },
          children: writeChildren(item),
        });
      });
      const start: unknown = node.attrs.start;
      return {
        type: "list",
        ordered:
          node.type.name === "orderedList" || node.attrs.ordered === true,
        start: typeof start === "number" ? start : undefined,
        spread:
          typeof node.attrs.sourceSpread === "boolean"
            ? node.attrs.sourceSpread
            : undefined,
        data: {
          orderedDelimiter: node.attrs.orderedDelimiter === ")" ? ")" : ".",
          ...(node.type.name === "orderedList" &&
            (node.attrs.htmlOrdered ||
              node.attrs.type ||
              node.attrs.hangul) && {
              htmlOrdered: true,
              hProperties: {
                ...(node.attrs.type && { type: node.attrs.type }),
                ...(node.attrs.hangul && { dataFormat: "hangul" }),
                ...((node.attrs.explicitStart || start !== 1) &&
                  typeof start === "number" && { start }),
              },
            }),
        },
        children: items,
      };
    }
    case "table": {
      if (node.attrs.htmlTable)
        return { type: "html", value: writeHtmlTable(node) };
      const rows: { type: "tableRow"; children: TableCell[] }[] = [];
      const align: ("left" | "right" | "center" | null)[] = [];
      node.forEach((row, _offset, rowIndex) => {
        const cells: TableCell[] = [];
        row.forEach((cell) => {
          const alignment: unknown = cell.attrs.align;
          if (rowIndex === 0)
            align.push(
              alignment === "left" ||
                alignment === "right" ||
                alignment === "center"
                ? alignment
                : null,
            );
          cells.push(writeGfmCell(cell));
        });
        rows.push({ type: "tableRow", children: cells });
      });
      return { type: "table", align, children: rows };
    }
  }
}

function stringify(children: RootContent[]): string {
  const tree: Root = { type: "root", children };
  return markdownSerializer.stringify(tree).replace(/\n$/, "");
}

function writeHtmlCell(cell: Node) {
  const children: PhrasingContent[] = [];
  cell.forEach((paragraph, _offset, index) => {
    if (index) children.push({ type: "html", value: "<br>" });
    children.push(...writeInline(paragraph, true));
  });
  return stringify([{ type: "paragraph", children }]).replace(
    /\\<|<(?!br>)/gu,
    "&lt;",
  );
}

function writeHtmlTable(table: Node) {
  let section: ReturnType<typeof tableSection>;
  let html = "<table>\n";
  for (const row of table.children) {
    const next = tableSection(row.attrs.htmlSection) ?? "tbody";
    if (next !== section) {
      if (section) html += `</${section}>\n`;
      html += `<${next}>\n`;
      section = next;
    }
    html += "<tr>";
    for (const cell of row.children) {
      const tag = cell.type.name === "tableHeader" ? "th" : "td";
      const align = tableAlignment(cell.attrs.align);
      const scope = tag === "th" ? tableScope(cell.attrs.scope) : undefined;
      const colspan = tableSpan(cell.attrs.colspan) ?? 1;
      const rowspan = tableSpan(cell.attrs.rowspan) ?? 1;
      const dataWidth = tableCellWidth(cell.attrs.dataWidth);
      const htmlWidth = tableCellHtmlWidth(cell.attrs.htmlWidth);
      const htmlStyle = tableCellStyle(cell.attrs.htmlStyle);
      const attributes = [
        align && `align="${align}"`,
        scope && `scope="${scope}"`,
        colspan > 1 && `colspan="${colspan}"`,
        rowspan > 1 && `rowspan="${rowspan}"`,
        dataWidth && `data-width="${dataWidth}"`,
        htmlWidth && `width="${htmlWidth}"`,
        htmlStyle && `style="${htmlStyle}"`,
      ].filter(Boolean);
      const opening = [tag, ...attributes].join(" ");
      html += `<${opening}>${writeHtmlCell(cell)}</${tag}>`;
    }
    html += "</tr>\n";
  }
  return `${html}${section ? `</${section}>\n` : ""}</table>`;
}

// GFM positions include the delimiters and padding. Keep the content ranges
// relative to the original block, including when a block moves to a new file.
function gfmCellRange(cell: TableCell, source: string, base: number) {
  const left = cell.position?.start.offset;
  const right = cell.position?.end.offset;
  if (left === undefined || right === undefined) return;
  const raw = source.slice(left, right);
  const first = cell.children[0]?.position?.start.offset;
  const last = cell.children.at(-1)?.position?.end.offset;
  if (first !== undefined && last !== undefined) {
    return {
      start: first - base,
      end: last - base,
      // Clearing an unbounded outer cell would turn its other separator
      // into the row's optional opening or closing pipe.
      openLeft: !source.slice(left, first).includes("|"),
      openRight: !source.slice(last, right).includes("|"),
    };
  }
  if (cell.children.length) return;
  const start = left - base + (/^\|?[ \t]?/.exec(raw)?.[0].length ?? 0);
  return { start, end: start };
}

function writeGfmCell(cell: Node): TableCell {
  const children: PhrasingContent[] = [];
  cell.forEach((paragraph, _offset, index) => {
    if (index) children.push({ type: "html", value: "<br>" });
    children.push(...writeInline(paragraph, true));
  });
  return { type: "tableCell", children };
}

function editGfmCells(original: SourceBlock, before: Node, next: Node) {
  const rows = original.gfmCells;
  if (
    !rows ||
    before.childCount !== rows.length ||
    next.childCount !== rows.length
  )
    return;
  let cursor = 0;
  const output: string[] = [];
  for (const [y, spans] of rows.entries()) {
    const oldRow = before.child(y);
    const newRow = next.child(y);
    if (oldRow.eq(newRow)) continue;
    if (
      !oldRow.sameMarkup(newRow) ||
      oldRow.childCount !== spans.length ||
      newRow.childCount !== spans.length
    )
      return;
    for (const [x, span] of spans.entries()) {
      const oldCell = oldRow.child(x);
      const newCell = newRow.child(x);
      if (oldCell.eq(newCell)) continue;
      // Column operations and alignment changes must also update the ruler.
      if (!span || !oldCell.sameMarkup(newCell)) return;
      const value = stringify([writeGfmCell(newCell)]);
      const outer =
        (x === 0 && span.openLeft) ||
        (x === spans.length - 1 && span.openRight);
      output.push(
        original.raw.slice(cursor, span.start),
        value || (outer ? "|" : ""),
      );
      cursor = span.end;
    }
  }
  return output.join("") + original.raw.slice(cursor);
}

function editOriginalTable(
  original: SourceBlock | undefined,
  next: Node,
  newline: string,
) {
  const before = original?.nodes[0];
  if (
    original?.nodes.length !== 1 ||
    !before ||
    before.type.name !== "table" ||
    !before.sameMarkup(next)
  )
    return;
  if (!before.attrs.htmlTable) return editGfmCells(original, before, next);
  const groups = readHtmlTable(original.raw);
  const rows = groups?.flatMap((group) => group.rows);
  if (!rows || rows.length !== next.childCount) return;
  const edits: { start: number; end: number; value: string }[] = [];
  for (const [y, row] of rows.entries()) {
    const oldRow = before.child(y);
    const newRow = next.child(y);
    if (!oldRow.sameMarkup(newRow) || row.length !== newRow.childCount) return;
    for (const [x, span] of row.entries()) {
      const oldCell = oldRow.child(x);
      const newCell = newRow.child(x);
      if (!oldCell.sameMarkup(newCell)) return;
      if (oldCell.eq(newCell)) continue;
      const oldParagraph = oldCell.firstChild;
      const newParagraph = newCell.firstChild;
      const exact =
        span.paragraph &&
        oldParagraph &&
        newParagraph &&
        newCell.childCount === 1 &&
        oldCell.childCount === 1
          ? editOriginalText(
              span.content,
              span.paragraph,
              oldParagraph,
              newParagraph,
              (value) =>
                stringify([
                  { type: "paragraph", children: [{ type: "text", value }] },
                ]).replace(/\\?</gu, "&lt;"),
            )
          : undefined;
      edits.push({
        start: span.start,
        end: span.end,
        value: (exact ?? writeHtmlCell(newCell)).replace(/\r?\n/g, newline),
      });
    }
  }
  return edits
    .reverse()
    .reduce(
      (raw, { start, end, value }) =>
        raw.slice(0, start) + value + raw.slice(end),
      original.raw,
    );
}

export function serializeBlock(node: Node, newline: string) {
  if (node.type.name === "propertiesBlock") return stringAttr(node, "raw");
  const block = writeBlock(node);
  return block ? stringify([block]).replace(/\n/g, newline) : "";
}

export type WrittenBlock = {
  offset: number;
  text: string;
  nodes: readonly Node[];
  originalStart?: number;
};

// A text-only edit can reuse the original HTML around each text run, including
// attribute order, entity spelling in untouched runs, and CRLF indentation.
function editOriginalText(
  raw: string,
  parsed: RootContent,
  before: Node,
  next: Node,
  encode: (text: string) => string,
) {
  const runs: { before: string; after: string }[] = [];
  function compare(a: Node, b: Node): boolean {
    if (!a.sameMarkup(b) || a.childCount !== b.childCount) return false;
    if (a.isText && b.isText)
      runs.push({ before: a.textContent, after: b.textContent });
    return a.children.every((child, index) => compare(child, b.child(index)));
  }
  if (!compare(before, next)) return;
  const text: { value: string; position?: RootContent["position"] }[] = [];
  function collect(node: RootContent) {
    if (node.type === "text") text.push(node);
    else if ("children" in node) node.children.forEach(collect);
  }
  collect(parsed);
  if (text.length !== runs.length) return;
  let result = raw;
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    const token = text[i];
    const from = token?.position?.start.offset;
    const to = token?.position?.end.offset;
    if (
      !run ||
      run.before !== token?.value ||
      from === undefined ||
      to === undefined
    )
      return;
    if (run.before !== run.after) {
      result = result.slice(0, from) + encode(run.after) + result.slice(to);
    }
  }
  return result;
}

function editOriginalList(original: SourceBlock | undefined, next: Node) {
  const before = original?.nodes[0];
  if (original?.nodes.length !== 1 || !before?.attrs.htmlOrdered) return;
  const list = readHtmlOrderedList(original.raw);
  if (!list) return;
  return editOriginalText(original.raw, list, before, next, (value) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;"),
  );
}

function listItemSlices(raw: string) {
  const [list] = markdownParser.parse(raw).children;
  if (list?.type !== "list") return;
  const slices: { start: number; end: number; item: ListItem }[] = [];
  for (const item of list.children) {
    const start = item.position?.start.offset;
    const end = item.position?.end.offset;
    if (start === undefined || end === undefined) return;
    slices.push({ start, end, item });
  }
  return slices;
}

function onlyCheckedChanged(before: Node, next: Node) {
  return (
    before.type === next.type &&
    before.attrs.checked !== next.attrs.checked &&
    before.content.eq(next.content) &&
    before.hasMarkup(next.type, {
      ...next.attrs,
      checked: before.attrs.checked,
    })
  );
}

// 06 FE-06·FE-07: an edit inside a Markdown list rewrites only the edited
// items. Untouched items, the gaps between them and the bullet character keep
// their original bytes, and a checkbox click changes only its [ ] or [x].
function editOriginalListItems(
  original: SourceBlock | undefined,
  next: Node,
  newline: string,
) {
  const before = original?.nodes[0];
  if (
    original?.nodes.length !== 1 ||
    !before ||
    before.type !== next.type ||
    before.attrs.htmlOrdered ||
    !["bulletList", "orderedList", "taskList"].includes(next.type.name)
  )
    return;
  const sourceItems = listItemSlices(original.raw);
  if (sourceItems?.length !== before.childCount) return;
  const written = serializeBlock(next, newline);
  const writtenItems = listItemSlices(written);
  if (writtenItems?.length !== next.childCount) return;
  // The marker and its spacing as the list's first item wrote them, such as
  // "*   ". A new item takes it.
  const marker = before.attrs.ordered
    ? undefined
    : /^[*+-][ \t]+/.exec(original.raw.trimStart())?.[0];

  // Items kept from the source match from both ends, so an inserted or removed
  // item leaves the items around it untouched.
  const sameCount = before.childCount === next.childCount;
  let head = 0;
  while (
    head < before.childCount &&
    head < next.childCount &&
    before.child(head).eq(next.child(head))
  )
    head++;
  let tail = 0;
  while (
    tail < before.childCount - head &&
    tail < next.childCount - head &&
    before
      .child(before.childCount - 1 - tail)
      .eq(next.child(next.childCount - 1 - tail))
  )
    tail++;

  // Each output item records the source item it reuses, if any, so the gap
  // before it can come from the source too.
  const items: { text: string; source?: number }[] = [];
  for (let index = 0; index < next.childCount; index++) {
    const fromTail = index >= next.childCount - tail;
    const source = fromTail
      ? before.childCount - (next.childCount - index)
      : index < head || sameCount
        ? index
        : undefined;
    const slice = source === undefined ? undefined : sourceItems[source];
    const unchanged =
      source !== undefined &&
      (index < head || fromTail || before.child(source).eq(next.child(index)));
    if (slice && unchanged) {
      items.push({ text: original.raw.slice(slice.start, slice.end), source });
      continue;
    }
    const checkbox =
      slice &&
      source !== undefined &&
      onlyCheckedChanged(before.child(source), next.child(index))
        ? taskCheckboxOffset(original.raw, slice.item)
        : undefined;
    if (slice && checkbox !== undefined) {
      const text = original.raw.slice(slice.start, slice.end);
      const at = checkbox - slice.start;
      const mark = next.child(index).attrs.checked ? "x" : " ";
      items.push({
        text: text.slice(0, at) + mark + text.slice(at + 1),
        source,
      });
      continue;
    }
    const item = writtenItems[index];
    if (!item) return;
    let text = written.slice(item.start, item.end);
    // An edited item keeps its own marker. A one-line item can take the whole
    // marker. Longer items keep the serializer's indentation for their
    // continuation lines.
    const ownMarker =
      slice &&
      /^[*+-][ \t]+/.exec(original.raw.slice(slice.start, slice.end))?.[0];
    const itemMarker = marker && (ownMarker || marker);
    if (itemMarker && text.startsWith("- ")) {
      text = text.includes("\n")
        ? itemMarker[0] + text.slice(1)
        : itemMarker + text.slice(2);
    }
    items.push({ text, source });
  }

  const sourceGap = (index: number) => {
    const current = sourceItems[index];
    const following = sourceItems[index + 1];
    return current && following
      ? original.raw.slice(current.end, following.start)
      : undefined;
  };
  const writtenGap = (index: number) => {
    const current = writtenItems[index];
    const following = writtenItems[index + 1];
    return current && following
      ? written.slice(current.end, following.start)
      : newline;
  };
  let output = original.raw.slice(0, sourceItems[0]?.start ?? 0);
  for (const [index, item] of items.entries()) {
    if (index > 0) {
      const previous = items[index - 1]?.source;
      const adjacent =
        previous !== undefined &&
        item.source !== undefined &&
        item.source === previous + 1;
      output +=
        (adjacent ? sourceGap(previous) : undefined) ??
        sourceGap(0) ??
        writtenGap(index - 1);
    }
    output += item.text;
  }
  return output + original.raw.slice(sourceItems.at(-1)?.end ?? 0);
}

// A callout icon is just the name in [!name]. Keep the original title,
// indentation, blank lines and inner Markdown when only the icon changed.
function editCalloutNames(original: SourceBlock | undefined, next: Node) {
  const positions = original?.calloutNames;
  if (!original || !positions || original.nodes.length !== 1) return;
  const before = original.nodes[0];
  if (!before) return;
  let index = 0,
    cursor = 0,
    output = "";
  function compare(a: Node, b: Node): boolean {
    if (a.type !== b.type || a.childCount !== b.childCount) return false;
    if (a.type.name === "callout") {
      const offset = positions?.[index++];
      const oldName = stringAttr(a, "name");
      const name = stringAttr(b, "name");
      if (
        offset === undefined ||
        offset < cursor ||
        original?.raw.slice(offset, offset + oldName.length + 1) !==
          `${oldName}]` ||
        !name ||
        /[\s[\]]/u.test(name)
      )
        return false;
      output += original.raw.slice(cursor, offset) + name;
      cursor = offset + oldName.length;
      if (a.attrs.fold !== b.attrs.fold) return false;
    } else if (a.type.name === "calloutTitle") {
      if (!a.content.eq(b.content)) return false;
    } else if (!a.sameMarkup(b) || (a.isText && !a.eq(b))) return false;
    return a.children.every((child, i) => compare(child, b.child(i)));
  }
  if (compare(before, next) && index === positions.length)
    return output + original.raw.slice(cursor);
}

export function writeDocument(
  document: SourceDocument,
  doc: Node,
  onBlock?: (block: WrittenBlock) => void,
): string {
  if (
    doc.childCount === 1 &&
    doc.firstChild?.type.name === "paragraph" &&
    !doc.firstChild.childCount
  ) {
    return "";
  }

  const output: string[] = [];
  const used = new Set<number>();
  let offset = document.prefix.length;
  const fallbackGap = document.newline + document.newline;
  for (let index = 0; index < doc.childCount; ) {
    const node = doc.child(index);
    const id = sourceId(node);
    const original =
      id === undefined || used.has(id) ? undefined : document.blocks[id];
    index++;
    if (original) {
      used.add(original.id);
      if (
        original.nodes.every((candidate, offset) =>
          doc.maybeChild(index - 1 + offset)?.eq(candidate),
        )
      ) {
        const gap = output.length ? original.gap || fallbackGap : "";
        output.push(gap, original.raw);
        onBlock?.({
          offset: offset + gap.length,
          text: original.raw,
          nodes: original.nodes,
          originalStart: original.start,
        });
        offset += gap.length + original.raw.length;
        index += original.nodes.length - 1;
        continue;
      }
    }
    const value =
      editCalloutNames(original, node) ??
      editOriginalTable(original, node, document.newline) ??
      editOriginalList(original, node) ??
      editOriginalListItems(original, node, document.newline) ??
      serializeBlock(node, document.newline);
    if (!value) continue;
    const gap = original?.gap;
    const separator = output.length
      ? gap && /\n\s*\n/.test(gap)
        ? gap
        : fallbackGap
      : "";
    output.push(separator, value);
    onBlock?.({
      offset: offset + separator.length,
      text: value,
      nodes: [node],
    });
    offset += separator.length + value.length;
  }
  return document.prefix + output.join("") + document.suffix;
}
