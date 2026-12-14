import {
  compileDocumentQuery,
  type DocumentDropdownOption,
  type DocumentMetricBigValue,
  type DocumentQueryBarChart,
  type DocumentQueryBigValue,
  type DocumentQueryBlock,
  type DocumentQueryChart,
  type DocumentQueryInlineValue,
  type DocumentQueryVariables,
  parseDocumentQueries,
  readDocumentMetricBigValue,
  readDocumentQueryBarChart,
  readDocumentQueryBigValue,
  readDocumentQueryChart,
  readDocumentQueryInlineValue,
  readDocumentQueryTable,
} from "./document-queries";
import { readHtmlOrderedList } from "./ordered-list";
import "./styles.css";
import type { SelectedFileMention } from "@work-system/protocol/conversations";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@work-system/ui/components/ui/code-block";
import { EvidenceDropdown } from "@work-system/ui/patterns/structured-data/evidence-components";
import type { ElementContent, Root as HtmlRoot } from "hast";
import type {
  Blockquote,
  FootnoteDefinition,
  FootnoteReference,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
} from "mdast";
import { toString as plainText } from "mdast-util-to-string";
import {
  Children,
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import type { PluggableList, Plugin } from "unified";
import { AppDirectiveCard, readAppDirective } from "./app-directive";
import { MarkdownAttachment } from "./attachments";
import type { MarkdownBlockTransfer } from "./block-links";
import {
  calloutLabel,
  calloutStyle,
  readCallout,
  remarkCallouts,
} from "./callout";
import { CalloutIcon } from "./callout-icon";
import { readEvidenceAccordion } from "./evidence-accordion";
import {
  FileChip,
  MarkdownFileEmbed,
  markdownFileReference,
  useMarkdownFiles,
} from "./file-links";
import { type HighlightNode, highlight } from "./highlight";
import {
  positionedCellParagraph,
  readHtmlTable,
  tableCellRenderStyle,
} from "./html-table";
import { IsolatedFrameBlock, readIsolatedFrame } from "./isolated-frame";
import { MarkdownMath } from "./math-block";
import { remarkWorkMath } from "./math-syntax";
import { revealNamedAnchor } from "./named-anchor";
import { remarkMarkdownContainers } from "./paragraph-children";
import {
  groupPictureInlines,
  readMarkdownPicture,
  readProjectPicture,
  recognizedPicture,
} from "./picture";
import { MarkdownPicture, ProjectPicture } from "./picture-view";
import { markdownHeadingSlug } from "./position";
import { PostedFiles, postedFileScope, usePostedFile } from "./posted-files";
import {
  embeddedView,
  isProjectDocumentEmbed,
  ProjectDocumentEmbed,
} from "./project-document-embed";
import { Properties } from "./properties";
import { selectedRenderedBlocks } from "./selected-blocks";
import { MarkdownSkillChip } from "./skill-chip";
import { MarkdownSourcePreview } from "./source-preview";
import {
  agentReference,
  attachmentReference,
  displayBlock,
  dollarLinkName,
  fileReference,
  githubReferenceParts,
  groupRawInlines,
  type HtmlMarkSource,
  type HtmlMarkTag,
  hideBlockIds,
  htmlCommentTail,
  type InlineFootnoteSource,
  imageUrl,
  inlineFootnoteContent,
  inlineMathFormula,
  inlineParts,
  isDisplayBlockKind,
  isHiddenInlineComment,
  isRawBlock,
  isWidgetBlock,
  mapInlineHtmlMarks,
  memberReference,
  preservedLinkAddress,
  rawInline,
  safeUrl,
  skillReference,
  sourceOf,
  visibleMarkdownBlocks,
  writeHtmlInlineColors,
} from "./syntax";
import {
  isCustomTaskStatus,
  readCustomTaskItem,
  type TaskCheckboxToggle,
  taskCheckboxOffset,
} from "./task-checkbox";
import { remarkTeamMentions, type TeamMention } from "./team-mentions";
import {
  evidenceDetailsInitialOpen,
  groupMarkdownToggles,
  readMarkdownToggle,
} from "./toggle";

interface TaskCheckboxScopeValue {
  offset: number;
  onToggle?: (toggle: TaskCheckboxToggle) => void;
  disabled?: boolean;
}

const TaskCheckboxScope = createContext<TaskCheckboxScopeValue>({ offset: 0 });
const TaskItemOffset = createContext<number | undefined>(undefined);
const RevealLine = createContext<number | undefined>(undefined);
const RevealHeading = createContext<
  ((fragment: string) => boolean) | undefined
>(undefined);

const markdownUrlTransform: NonNullable<
  ComponentProps<typeof ReactMarkdown>["urlTransform"]
> = (url, key) =>
  attachmentReference(url) ||
  (key === "href" &&
    (skillReference(url) || memberReference(url) || agentReference(url)))
    ? url
    : (safeUrl(url, key === "src") ?? "");

type AddInlineFootnote = (span: InlineFootnoteSource) => FootnoteReference;

function rewriteInlineList(
  nodes: PhrasingContent[],
  source: string,
  addInlineFootnote?: AddInlineFootnote,
): PhrasingContent[] {
  return mapInlineHtmlMarks<PhrasingContent>(
    groupRawInlines(
      groupPictureInlines(nodes, source, recognizedPicture),
      source,
    ).filter((item) => !isHiddenInlineComment(item)),
    (item) => {
      if (!("kind" in item))
        return rewriteInline(item, source, addInlineFootnote);
      if (item.inlineFootnote && addInlineFootnote)
        return [addInlineFootnote(item.inlineFootnote)];
      if (inlineMathFormula(item.raw)) return [inlineRawText(item.raw)];
      return [
        {
          type: "text",
          value: item.label,
          ...(item.anchor && {
            data: {
              hName: "span",
              hProperties: { dataMarkdownAnchor: item.anchor },
            },
          }),
          ...(readDocumentQueryInlineValue(item.raw) && {
            data: {
              hName: "span",
              hProperties: { dataMarkdownQueryValue: item.raw },
            },
          }),
        },
      ];
    },
    htmlMarkNode,
    source,
  );
}

// Inline math draws its formula and keeps the source as the fallback text.
function inlineRawText(raw: string): PhrasingContent {
  const formula = inlineMathFormula(raw);
  return formula
    ? {
        type: "text",
        value: raw,
        data: { hName: "span", hProperties: { dataMarkdownMath: formula } },
      }
    : { type: "text", value: raw };
}

function htmlMarkNode(
  { tag, color, highlightColor, styleColors }: HtmlMarkSource<HtmlMarkTag>,
  children: PhrasingContent[],
): PhrasingContent[] {
  if (tag === "span" && styleColors) {
    return [
      {
        type: "emphasis",
        data: {
          hName: "span",
          hProperties: { style: writeHtmlInlineColors(styleColors) },
        },
        children,
      },
    ];
  }
  if (tag === "span" && color) {
    return [
      {
        type: "emphasis",
        data: {
          hName: "span",
          hProperties:
            color.role === "background"
              ? { dataMarkdownBg: color.color }
              : { dataMarkdownColor: color.color },
        },
        children,
      },
    ];
  }
  if (tag === "mark" && highlightColor) {
    return [
      {
        type: "emphasis",
        data: {
          hName: "mark",
          hProperties: { dataMarkdownBg: highlightColor },
        },
        children,
      },
    ];
  }
  return [{ type: "emphasis", data: { hName: tag }, children }];
}

// A link label can contain formatting, but cannot contain another link.
function formatLinkLabel(
  children: PhrasingContent[],
  source: string,
): PhrasingContent[] {
  return mapInlineHtmlMarks<PhrasingContent>(
    groupRawInlines(children, source, true).filter(
      (item) => !isHiddenInlineComment(item),
    ),
    (child) => {
      if ("kind" in child) return [{ type: "text", value: child.label }];
      if ("children" in child)
        child.children = formatLinkLabel(child.children, source);
      return [child];
    },
    htmlMarkNode,
    source,
  );
}

function rewriteInline(
  node: PhrasingContent,
  source: string,
  addInlineFootnote?: AddInlineFootnote,
): PhrasingContent[] {
  if (node.type === "footnoteReference") return [node];
  if (node.type === "html" && recognizedPicture(node.value))
    return [
      {
        type: "text",
        value: "",
        data: {
          hName: "span",
          hProperties: { dataMarkdownPicture: node.value },
        },
      },
    ];
  if (node.type === "html" && /^<br\s*\/?>$/i.test(node.value))
    return [{ type: "break" }];
  const raw = rawInline(node, source);
  if (raw !== undefined) return [inlineRawText(raw)];
  if (node.type === "text") {
    return inlineParts(node, source).flatMap(
      (part): PhrasingContent | PhrasingContent[] => {
        if (typeof part === "string")
          return githubReferenceParts(
            hideBlockIds(part),
            sourceOf(source, node),
          ).map((piece) =>
            typeof piece === "string"
              ? { type: "text", value: piece, position: node.position }
              : {
                  type: "text",
                  value: piece.text,
                  data: {
                    hName: "span",
                    hProperties: {
                      dataGithubReference: piece.text,
                      dataGithubRepository: piece.repository,
                      dataGithubIssue: piece.issue,
                      dataGithubCommit: piece.commit,
                    },
                  },
                },
          );
        if (part.kind === "tag") {
          return {
            type: "text",
            value: part.text,
            data: {
              hName: "span",
              hProperties: { dataMarkdownTag: part.text.slice(1) },
            },
          };
        }
        if (part.kind === "projectIssue") {
          return {
            type: "text",
            value: part.text,
            data: {
              hName: "span",
              hProperties: { dataMarkdownProjectIssue: part.identifier },
            },
          };
        }
        if (part.kind === "literal") {
          if (part.start === undefined)
            return { type: "text", value: part.text };
          return {
            type: "link",
            url: "",
            children: [{ type: "text", value: part.text }],
            data: {
              hProperties: {
                dataCitation: true,
                dataReferenceStart: part.start,
              },
            },
          };
        }
        const data = {
          hProperties: {
            dataWikiTarget: part.path,
            dataReferenceStart: part.start,
            dataWikiAlias: part.alias,
            dataReferenceSource: part.raw,
          },
        };
        return part.image
          ? { type: "image", url: part.path, alt: part.label, data }
          : {
              type: "link",
              url: part.path,
              data,
              children: [{ type: "text", value: part.label }],
            };
      },
    );
  }
  if (node.type === "link" || node.type === "image") {
    if (node.type === "link")
      node.children = formatLinkLabel(node.children, source);
    node.data = {
      ...node.data,
      hProperties: {
        ...node.data?.hProperties,
        dataReferenceSource: sourceOf(source, node),
        dataReferenceTarget: node.url,
        ...(node.type === "link" && {
          dataDollarName: dollarLinkName(plainText(node), node.url),
        }),
      },
    };
    return [node];
  }
  if (node.type === "linkReference") {
    node.children = formatLinkLabel(node.children, source);
    return [node];
  }
  if ("children" in node) {
    node.children = rewriteInlineList(node.children, source, addInlineFootnote);
  }
  return [node];
}

function rewriteNestedBlocks<T extends RootContent>(
  nodes: T[],
  source: string,
  addInlineFootnote?: AddInlineFootnote,
) {
  return visibleMarkdownBlocks(
    groupMarkdownToggles(nodes, source),
    source,
  ).flatMap((child) => {
    const [block] = rewriteBlocks([child], source, addInlineFootnote);
    if (!block) return [];
    return block.type === "code" ||
      block.type === "list" ||
      (block.type === "blockquote" && block.data?.hName === "table") ||
      (block.type === "paragraph" &&
        (child.type === "html" || block.data?.hProperties?.dataMarkdownPicture))
      ? block
      : child;
  });
}

function rewriteBlocks(
  nodes: RootContent[],
  source: string,
  addInlineFootnote?: AddInlineFootnote,
): RootContent[] {
  const visible = visibleMarkdownBlocks(
    groupMarkdownToggles(nodes, source),
    source,
  );
  return visible.map((node) => {
    if (node.type === "footnoteDefinition") {
      node.children = rewriteNestedBlocks(node.children, source);
      return node;
    }
    const preview = displayBlock(node, source);
    if (preview) {
      return {
        type: "code",
        value: sourceOf(source, node),
        position: node.position,
        data: {
          hProperties: {
            dataDisplayKind: preview.kind,
            dataDisplaySource: preview.value,
          },
        },
      };
    }
    if (node.type === "html") {
      const tail = htmlCommentTail(node.value);
      if (tail !== undefined)
        return {
          type: "paragraph",
          position: node.position,
          children: [{ type: "text", value: tail }],
        };
      if (readMarkdownPicture(node.value))
        return {
          type: "paragraph",
          position: node.position,
          data: {
            hName: "span",
            hProperties: { dataMarkdownPicture: node.value },
          },
          children: [],
        };
      const table = readHtmlTable(node.value);
      if (table) {
        const start = node.position?.start.offset ?? 0;
        return {
          type: "blockquote",
          position: node.position,
          data: { hName: "table" },
          children: table.map(
            ({ section, rows }): Blockquote => ({
              type: "blockquote",
              data: { hName: section },
              children: rows.map((row) => ({
                type: "blockquote",
                data: { hName: "tr" },
                children: row.map((cell) => ({
                  type: "paragraph",
                  data: {
                    hName: cell.header ? "th" : "td",
                    hProperties: {
                      align: cell.align,
                      scope: cell.scope,
                      colSpan: cell.colspan,
                      rowSpan: cell.rowspan,
                      dataWidth: cell.dataWidth,
                      width: cell.htmlWidth,
                      style: tableCellRenderStyle(cell),
                    },
                  },
                  children: rewriteInlineList(
                    positionedCellParagraph(cell, start).children,
                    source,
                    addInlineFootnote,
                  ),
                })),
              })),
            }),
          ),
        };
      }
      const list = readHtmlOrderedList(node.value);
      if (list) return { ...list, position: node.position };
    }
    if (
      isRawBlock(node, source) &&
      !(node.type === "paragraph" && sourceOf(source, node).startsWith("%%"))
    ) {
      const raw = sourceOf(source, node);
      const widget = isWidgetBlock(raw);
      const toggle = node.type === "html" && readMarkdownToggle(node.value);
      const accordion =
        node.type === "html" && readEvidenceAccordion(node.value);
      return {
        type: "code",
        value: node.type === "html" && (toggle || accordion) ? node.value : raw,
        position: node.position,
        data: {
          hProperties: {
            ...(node.type === "yaml" ? { dataPropertiesSource: raw } : {}),
            className: [
              accordion
                ? "work-markdown-accordion"
                : toggle
                  ? "work-markdown-toggle"
                  : "work-markdown-raw",
            ],
            ...(widget && { dataWidgetSource: raw }),
          },
        },
      };
    }
    if (node.type === "blockquote") {
      const callout = readCallout(node, source);
      if (callout) {
        node.data = {
          ...node.data,
          hProperties: {
            dataCalloutName: callout.name,
            dataCalloutFold: callout.fold,
          },
        };
        node.children = [
          {
            type: "paragraph",
            data: { hName: "span" },
            children: callout.title.length
              ? rewriteInlineList(callout.title, source, addInlineFootnote)
              : [{ type: "text", value: calloutLabel(callout.name) }],
          },
          ...rewriteNestedBlocks(callout.body, source, addInlineFootnote),
        ];
        return node;
      }
    }
    switch (node.type) {
      case "paragraph":
      case "heading":
      case "tableCell":
        node.children = rewriteInlineList(
          node.children,
          source,
          addInlineFootnote,
        );
        break;
      case "blockquote":
      case "listItem":
        if (node.type === "listItem") {
          const custom = readCustomTaskItem(source, node);
          if (custom) {
            node.children[0] = custom.paragraph;
            node.data = {
              ...node.data,
              hProperties: {
                ...node.data?.hProperties,
                dataTaskStatus: custom.status,
              },
            };
          }
          const checkboxOffset = taskCheckboxOffset(source, node);
          if (checkboxOffset !== undefined) {
            node.data = {
              ...node.data,
              hProperties: {
                ...node.data?.hProperties,
                dataTaskCheckboxOffset: checkboxOffset,
              },
            };
          }
        }
        node.children = rewriteNestedBlocks(
          node.children,
          source,
          addInlineFootnote,
        );
        break;
      case "list":
      case "table":
      case "tableRow":
        rewriteBlocks(node.children, source, addInlineFootnote);
        break;
    }
    return node;
  });
}

const remarkWorkSystem: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file);
  if (!source.includes("^[")) {
    tree.children = rewriteBlocks(tree.children, source);
    return;
  }

  const named = new Set<string>();
  function collectNames(node: Nodes) {
    if (node.type === "footnoteDefinition")
      named.add(node.identifier.toUpperCase());
    if ("children" in node) node.children.forEach(collectNames);
  }
  collectNames(tree);

  const inline: FootnoteDefinition[] = [];
  let index = 0;
  const addInlineFootnote: AddInlineFootnote = (span) => {
    let identifier: string;
    do {
      identifier = `work-system-inline-${++index}`;
    } while (named.has(identifier.toUpperCase()));
    inline.push({
      type: "footnoteDefinition",
      identifier,
      children: [
        {
          type: "paragraph",
          children: rewriteInlineList(
            inlineFootnoteContent(source, span),
            source,
          ),
        },
      ],
    });
    return { type: "footnoteReference", identifier };
  };

  tree.children = [
    ...rewriteBlocks(tree.children, source, addInlineFootnote),
    ...inline,
  ];
};

const MarkdownAnchor: NonNullable<Components["a"]> = ({
  href,
  children,
  title,
  node,
  ...attributes
}) => {
  const context = useMarkdownFiles();
  const selected = usePostedFile(node, href, context?.resolveFileLink);
  if (
    href?.startsWith("#") &&
    (node?.properties.dataFootnoteRef !== undefined ||
      node?.properties.dataFootnoteBackref !== undefined)
  )
    return (
      <a
        {...attributes}
        href={href}
        onClick={(event) => {
          event.preventDefault();
          const target = event.currentTarget.ownerDocument.getElementById(
            href.slice(1),
          );
          if (!target) return;
          revealMarkdownElement(target);
          if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
          target.focus({ preventScroll: true });
        }}
      >
        {children}
      </a>
    );
  const skill = skillReference(href);
  if (skill) return <MarkdownSkillChip name={skill.name} />;
  const dollarName = node?.properties.dataDollarName;
  if (typeof dollarName === "string")
    return <MarkdownSkillChip name={dollarName} />;
  if (node?.properties.dataTeamMention)
    return (
      <MarkdownLink href={href} mention>
        {children}
      </MarkdownLink>
    );
  const rawTarget = node?.properties.dataReferenceTarget;
  const memberTarget = typeof rawTarget === "string" ? rawTarget : href;
  const member = memberReference(memberTarget);
  if (member) {
    const resolved = context?.resolveMemberMention?.(member.id);
    const isSelf = Boolean(resolved?.isSelf);
    return (
      <a
        href={memberTarget}
        className="work-markdown-mention"
        data-member-mention={member.id}
        data-member-mention-self={isSelf ? "" : undefined}
        onClick={(event) => event.preventDefault()}
      >
        {resolved ? `@${resolved.name}` : children}
      </a>
    );
  }
  // A cloud Agent mention looks like a member mention and keeps its posted label (P-249).
  const agent = agentReference(memberTarget);
  if (agent)
    return (
      <a
        href={memberTarget}
        className="work-markdown-mention"
        data-agent-mention={agent.id}
        onClick={(event) => event.preventDefault()}
      >
        {children}
      </a>
    );
  const wiki = node?.properties.dataWikiTarget;
  const alias = node?.properties.dataWikiAlias;
  const source = node?.properties.dataReferenceSource;
  const target =
    typeof wiki === "string"
      ? wiki.startsWith("#")
        ? wiki
        : `[[${wiki}]]`
      : typeof rawTarget === "string"
        ? rawTarget
        : href;
  if (target?.startsWith("#") && !target.startsWith("#^"))
    return (
      <MarkdownLink
        href={target}
        title={title}
        wiki={typeof wiki === "string" ? wiki : undefined}
      >
        {children}
      </MarkdownLink>
    );
  if (selected === null || (node?.properties.dataCitation && !selected))
    return <>{children}</>;
  if (
    !selected &&
    context?.renderReference &&
    target &&
    typeof source === "string"
  ) {
    const rendered = context.renderReference({
      kind: "link",
      target,
      markdown: source,
      label:
        typeof wiki === "string"
          ? typeof alias === "string"
            ? alias
            : undefined
          : children,
    });
    if (rendered !== undefined) return rendered;
  }
  const file =
    selected ??
    (context &&
      markdownFileReference(
        context,
        String(wiki ?? href ?? ""),
        typeof wiki === "string",
      ));
  if (file)
    return (
      <FileChip
        file={file}
        label={
          typeof wiki === "string"
            ? typeof alias === "string"
              ? alias
              : undefined
            : typeof children === "string"
              ? children
              : undefined
        }
      />
    );
  if (typeof wiki === "string" && context) {
    return context.onMissingWikiFile ? (
      <button
        type="button"
        className="text-muted-foreground"
        onClick={() =>
          context.onMissingWikiFile?.(fileReference(wiki)?.path ?? wiki)
        }
      >
        {children}
      </button>
    ) : (
      <span title={wiki} className="text-muted-foreground">
        {children}
      </span>
    );
  }
  if (typeof rawTarget === "string" && preservedLinkAddress(rawTarget))
    return (
      <span title={rawTarget} data-markdown-address={rawTarget}>
        {children}
      </span>
    );
  const link = (
    <MarkdownLink
      href={href}
      title={title}
      wiki={typeof wiki === "string" ? wiki : undefined}
    >
      {children}
    </MarkdownLink>
  );
  return typeof rawTarget === "string" && context?.renderConversationLink
    ? context.renderConversationLink(rawTarget, link)
    : link;
};

function MarkdownLink({
  href,
  title,
  wiki,
  mention,
  children,
}: {
  href?: string;
  title?: string;
  wiki?: string;
  mention?: boolean;
  children: ReactNode;
}) {
  const context = useMarkdownFiles();
  const revealHeading = useContext(RevealHeading);
  if (!href) return <>{children}</>;
  const attachment = attachmentReference(href);
  if (attachment)
    return (
      <MarkdownAttachment
        {...attachment}
        kind="link"
        label={typeof children === "string" ? children : "Attachment"}
        editing={false}
      />
    );
  const onOpenUrl = context?.onOpenUrl;
  const external = /^https?:/i.test(href);
  return (
    <a
      href={href}
      title={title}
      className={mention ? "work-markdown-mention" : undefined}
      data-team-mention={mention ? "" : undefined}
      data-markdown-wiki={wiki}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
      onClick={
        href.startsWith("#") && revealHeading
          ? (event) => {
              if (!event.defaultPrevented && revealHeading(href.slice(1)))
                event.preventDefault();
            }
          : external && onOpenUrl
            ? (event) => {
                event.preventDefault();
                onOpenUrl(href);
              }
            : undefined
      }
    >
      {children}
    </a>
  );
}

const MarkdownImage: NonNullable<Components["img"]> = ({
  src,
  alt,
  title,
  node,
}) => {
  const context = useMarkdownFiles();
  const wiki = node?.properties.dataWikiTarget;
  const source = node?.properties.dataReferenceSource;
  const target = node?.properties.dataReferenceTarget;
  const selected = usePostedFile(node, src, context?.resolveFileLink);
  if (selected === null) return <>{alt}</>;
  // A posted .base or .canvas embed shows the project's current file.
  const documentEmbed = context?.readProjectText
    ? (selected ??
      markdownFileReference(
        context,
        String(wiki ?? src ?? ""),
        typeof wiki === "string",
      ))
    : undefined;
  if (
    documentEmbed &&
    isProjectDocumentEmbed(documentEmbed.path) &&
    context?.files?.includes(documentEmbed.path)
  )
    return (
      <ProjectDocumentEmbed
        file={documentEmbed}
        view={embeddedView(String(wiki ?? src ?? ""))}
        renderText={(text) => (
          <MarkdownView source={text} taskCheckboxesDisabled />
        )}
      />
    );
  if (!selected && context?.renderReference && typeof source === "string") {
    const rendered = context.renderReference({
      kind: "image",
      target:
        typeof wiki === "string"
          ? wiki
          : typeof target === "string"
            ? target
            : (src ?? ""),
      markdown: source,
      label: alt,
    });
    if (rendered !== undefined) return rendered;
  }
  const attachment = attachmentReference(src);
  if (attachment)
    return (
      <MarkdownAttachment
        {...attachment}
        kind="image"
        label={alt ?? ""}
        editing={false}
      />
    );
  const file =
    selected ??
    (context &&
      markdownFileReference(
        context,
        String(wiki ?? src ?? ""),
        typeof wiki === "string",
      ));
  const custom = file && context?.resolveCustomFile?.(file);
  if (file && custom) return <MarkdownFileEmbed file={file} custom={custom} />;
  if (selected) return <FileChip file={selected} label={alt} />;
  // A project PDF needs a host view. Its Wiki path is not a browser image URL.
  if (typeof wiki === "string" && /\.pdf(?:#|$)/i.test(wiki)) return <>{alt}</>;
  const resolved =
    file && typeof wiki === "string" && context?.resolveImage
      ? context.resolveImage(file.path)
      : undefined;
  const safe = resolved
    ? safeUrl(resolved, true)
    : typeof src === "string"
      ? imageUrl(src, context)
      : undefined;
  if (!safe) return <>{alt}</>;
  return <img src={safe} alt={alt ?? ""} title={title} loading="lazy" />;
};

function highlighted(nodes: HighlightNode[], parentKey = ""): ReactNode[] {
  let offset = 0;
  return nodes.map((node) => {
    if (node.type === "text") {
      offset += node.value.length;
      return node.value;
    }
    if (node.type !== "element") return null;
    const key = `${parentKey}.${offset}`;
    const text = highlighted(node.children, key);
    offset += node.children.reduce(
      (length, child) => length + highlightLength(child),
      0,
    );
    return (
      <span key={key} className={node.properties.className?.join(" ")}>
        {text}
      </span>
    );
  });
}

function highlightLength(node: HighlightNode): number {
  if (node.type === "text") return node.value.length;
  if (node.type !== "element") return 0;
  return node.children.reduce(
    (length, child) => length + highlightLength(child),
    0,
  );
}

function HighlightedCode({
  source,
  language,
}: {
  source: string;
  language: string;
}) {
  const code = source.replace(/\n$/, "");
  const tokens = highlight(code, language);
  return (
    <CodeBlock>
      <CodeBlockActions>
        <CodeBlockCopyButton value={code} />
      </CodeBlockActions>
      <CodeBlockContent aria-label={language ? `${language} code` : "Code"}>
        <span>{tokens ? highlighted(tokens) : code}</span>
      </CodeBlockContent>
    </CodeBlock>
  );
}

function EvidenceDisclosure({
  open,
  openMobile,
  children,
}: {
  open: boolean;
  openMobile?: boolean;
  children: ReactNode;
}) {
  const [initial] = useState(() =>
    evidenceDetailsInitialOpen(open, openMobile, globalThis.window),
  );
  return <details open={initial || undefined}>{children}</details>;
}

function EvidenceAccordion({
  items,
  start,
  sameSource,
}: {
  items: NonNullable<ReturnType<typeof readEvidenceAccordion>>["items"];
  start: number;
  sameSource: boolean;
}) {
  const name = useId();
  const firstOpen = items.findIndex((item) => item.open);
  const files = useContext(PostedFiles);
  const tasks = useContext(TaskCheckboxScope);
  return (
    <div data-evidence-accordion="">
      {items.map((item, index) => {
        const offset = sameSource ? item.bodyOffset : undefined;
        return (
          <details
            key={`${index}:${item.title}`}
            name={name}
            open={index === firstOpen || undefined}
          >
            <summary>{item.title}</summary>
            <PostedFiles.Provider
              value={
                files && {
                  ...files,
                  offset:
                    offset === undefined
                      ? files.source.length
                      : files.offset + start + offset,
                }
              }
            >
              <TaskCheckboxScope.Provider
                value={
                  offset === undefined
                    ? { offset: 0, disabled: true }
                    : { ...tasks, offset: tasks.offset + start + offset }
                }
              >
                <MarkdownBody source={item.body} />
              </TaskCheckboxScope.Provider>
            </PostedFiles.Provider>
          </details>
        );
      })}
    </div>
  );
}

type RenderQuery = (
  block: DocumentQueryBlock,
  variables: DocumentQueryVariables,
) => ReactNode;
type RenderQueryDisplay<Display> = (
  block: DocumentQueryBlock,
  variables: DocumentQueryVariables,
  display: Display,
) => ReactNode;

type QueryPresentation =
  | { kind: "query"; render: RenderQuery }
  | {
      kind: "big_value";
      render: RenderQueryDisplay<DocumentQueryBigValue>;
      display: DocumentQueryBigValue;
    }
  | {
      kind: "bar_chart";
      render: RenderQueryDisplay<DocumentQueryBarChart>;
      display: DocumentQueryBarChart;
    }
  | {
      kind: "chart";
      render: RenderQueryDisplay<DocumentQueryChart>;
      display: DocumentQueryChart;
    }
  | {
      kind: "value";
      render: RenderQueryDisplay<DocumentQueryInlineValue>;
      display: DocumentQueryInlineValue;
    };
interface QueryRendering {
  definitions: ReturnType<typeof parseDocumentQueries>;
  document: ReturnType<typeof parseDocumentQueries>;
  variables?: DocumentQueryVariables;
  shared?: ReadonlyMap<string, string>;
  nested?: boolean;
  options?: ReadonlyMap<string, readonly DocumentDropdownOption[]>;
  errors?: ReadonlyMap<string, string>;
  select?: (id: string, option: DocumentDropdownOption) => void;
  render?: RenderQuery;
  renderTable?: RenderQuery;
  renderBigValue?: RenderQueryDisplay<DocumentQueryBigValue>;
  renderMetricBigValue?: (display: DocumentMetricBigValue) => ReactNode;
  renderBarChart?: RenderQueryDisplay<DocumentQueryBarChart>;
  renderChart?: RenderQueryDisplay<DocumentQueryChart>;
  renderValue?: RenderQueryDisplay<DocumentQueryInlineValue>;
}
const QueryScope = createContext<QueryRendering | undefined>(undefined);

// A change in another input must not restart this block’s request.
const RenderedQuery = memo(
  function RenderedQuery({
    block,
    values,
    presentation,
    displaySource,
  }: {
    block: DocumentQueryBlock;
    values: DocumentQueryVariables;
    signature: string;
    presentation: QueryPresentation;
    displaySource?: string;
  }) {
    let output: ReactNode;
    switch (presentation.kind) {
      case "query":
        output = presentation.render(block, values);
        break;
      case "big_value":
        output = presentation.render(block, values, presentation.display);
        break;
      case "bar_chart":
        output = presentation.render(block, values, presentation.display);
        break;
      case "chart":
        output = presentation.render(block, values, presentation.display);
        break;
      case "value":
        output = presentation.render(block, values, presentation.display);
        break;
    }
    if (output !== undefined) return output;
    if (presentation.kind === "value") return displaySource;
    return displaySource ? (
      <pre className="work-markdown-raw">{displaySource}</pre>
    ) : (
      <HighlightedCode language="sql" source={`${block.sourceSql}\n`} />
    );
  },
  (before, after) =>
    before.presentation.kind === after.presentation.kind &&
    before.presentation.render === after.presentation.render &&
    before.displaySource === after.displaySource &&
    before.block.name === after.block.name &&
    before.block.connection === after.block.connection &&
    before.block.sql === after.block.sql &&
    before.block.sourceSql === after.block.sourceSql &&
    before.block.requiresCompilation === after.block.requiresCompilation &&
    before.signature === after.signature,
);

function queryOutput(
  block: DocumentQueryBlock,
  variables: DocumentQueryVariables | undefined,
  presentation: QueryPresentation,
  displaySource?: string,
) {
  const values = Object.fromEntries(
    block.dependencies.flatMap((id) => {
      const value = variables?.[id];
      return value === undefined || !Object.hasOwn(variables ?? {}, id)
        ? []
        : [[id, value]];
    }),
  );
  return (
    <RenderedQuery
      block={block}
      values={values}
      presentation={presentation}
      displaySource={displaySource}
      signature={JSON.stringify([block.dependencies, values])}
    />
  );
}

function MarkdownQueryValue({ source }: { source: string }) {
  const queries = useContext(QueryScope);
  const display = readDocumentQueryInlineValue(source);
  if (!queries?.renderValue || !display) return source;
  try {
    const block = compileDocumentQuery(
      queries.definitions,
      display.data,
      queries.variables,
      queries.shared,
    );
    return queryOutput(
      block,
      queries.variables,
      { kind: "value", render: queries.renderValue, display },
      source,
    );
  } catch {
    return source;
  }
}

const MarkdownPre: NonNullable<Components["pre"]> = ({ node, children }) => {
  const context = useMarkdownFiles();
  const scope = useContext(PostedFiles);
  const taskScope = useContext(TaskCheckboxScope);
  const line = useContext(RevealLine);
  const queries = useContext(QueryScope);
  const code = node?.children[0];
  if (code?.type !== "element" || code.tagName !== "code")
    return <pre>{children}</pre>;
  if (
    queries?.render &&
    Array.isArray(code.properties.className) &&
    code.properties.className.includes("language-sql")
  ) {
    const declaration = queries.document.blocks.find(
      (block) => block.start === node?.position?.start.offset,
    );
    if (declaration) {
      let block: DocumentQueryBlock;
      try {
        if (queries.nested)
          throw new Error("Define named queries at the document root.");
        block = compileDocumentQuery(
          queries.document,
          declaration.name,
          queries.variables,
          queries.shared,
        );
      } catch (error) {
        return (
          <div>
            <p role="alert">
              {error instanceof Error
                ? error.message
                : "Invalid document query."}
            </p>
            <pre>{children}</pre>
          </div>
        );
      }
      return queryOutput(block, queries.variables, {
        kind: "query",
        render: queries.render,
      });
    }
  }
  const properties = code.properties.dataPropertiesSource;
  if (typeof properties === "string") return <Properties raw={properties} />;
  const classNames = code.properties.className;
  const widgetSource = code.properties.dataWidgetSource;
  if (typeof widgetSource === "string") {
    const widget = context?.renderReference?.({
      kind: "widget",
      markdown: widgetSource,
      target: widgetSource,
    });
    if (widget !== undefined) return widget;
  }
  const kind = code.properties.dataDisplayKind;
  const source = code.properties.dataDisplaySource;
  if (isDisplayBlockKind(kind) && typeof source === "string") {
    return (
      <MarkdownSourcePreview
        kind={kind}
        value={source}
        fallback={
          <div>
            <span>{kind}</span>
            <pre className="work-markdown-raw">{children}</pre>
          </div>
        }
      />
    );
  }
  if (Array.isArray(classNames) && classNames.includes("work-markdown-raw")) {
    const raw = code.children
      .map((child) => (child.type === "text" ? child.value : ""))
      .join("");
    if (queries?.renderMetricBigValue) {
      const metric = readDocumentMetricBigValue(raw);
      if (metric) {
        const rendered = queries.renderMetricBigValue(metric);
        if (rendered !== undefined) return rendered;
      }
    }
    const table = queries?.renderTable && readDocumentQueryTable(raw);
    const bigValue = queries?.renderBigValue && readDocumentQueryBigValue(raw);
    const chart = queries?.renderChart && readDocumentQueryChart(raw);
    const barChart =
      !chart && queries?.renderBarChart
        ? readDocumentQueryBarChart(raw)
        : undefined;
    const presentation: QueryPresentation | undefined =
      chart && queries?.renderChart
        ? { kind: "chart", render: queries.renderChart, display: chart }
        : barChart && queries?.renderBarChart
          ? {
              kind: "bar_chart",
              render: queries.renderBarChart,
              display: barChart,
            }
          : bigValue && queries?.renderBigValue
            ? {
                kind: "big_value",
                render: queries.renderBigValue,
                display: bigValue,
              }
            : table && queries?.renderTable
              ? { kind: "query", render: queries.renderTable }
              : undefined;
    const data = chart?.data ?? barChart?.data ?? bigValue?.data ?? table;
    if (queries && presentation && data) {
      try {
        const block = compileDocumentQuery(
          queries.definitions,
          data,
          queries.variables,
          queries.shared,
        );
        return queryOutput(block, queries.variables, presentation, raw);
      } catch (error) {
        return (
          <div>
            <p role="alert">
              {error instanceof Error
                ? error.message
                : "Invalid document query."}
            </p>
            <pre className="work-markdown-raw">{children}</pre>
          </div>
        );
      }
    }
    const dropdown = queries?.document.dropdowns.find(
      (d) => d.start === node?.position?.start.offset,
    );
    const error = dropdown && queries?.errors?.get(dropdown.id);
    if (
      dropdown &&
      error &&
      raw.trimEnd().length === dropdown.end - dropdown.start
    )
      return (
        <div>
          <p role="alert">{error}</p>
          <pre className="work-markdown-raw">{children}</pre>
        </div>
      );
    const options = dropdown && queries?.options?.get(dropdown.id);
    if (
      dropdown &&
      raw.trimEnd().length === dropdown.end - dropdown.start &&
      options &&
      queries?.select
    ) {
      const selected = queries.variables?.[dropdown.id];
      return (
        <EvidenceDropdown
          title={dropdown.title ?? dropdown.id}
          value={selected == null ? "" : JSON.stringify(selected)}
          options={options.map(({ value, label }) => ({
            value: JSON.stringify(value),
            label,
          }))}
          onValueChange={(key) => {
            const option = options.find(
              (entry) => JSON.stringify(entry.value) === key,
            );
            if (option) queries.select?.(dropdown.id, option);
          }}
        />
      );
    }
    const project = context?.projectPictures && readProjectPicture(raw);
    if (project)
      return <ProjectPicture key={project.source} project={project} />;
    const frame = readIsolatedFrame(raw);
    if (frame) return <IsolatedFrameBlock frame={frame} />;
    if (readAppDirective(raw))
      return (
        <AppDirectiveCard
          raw={raw}
          fallback={<pre className="work-markdown-raw">{children}</pre>}
        />
      );
    return <pre className="work-markdown-raw">{children}</pre>;
  }
  const language = Array.isArray(classNames)
    ? classNames.find(
        (name) => typeof name === "string" && name.startsWith("language-"),
      )
    : undefined;
  const content = code.children
    .map((child) => (child.type === "text" ? child.value : ""))
    .join("");
  const start = (scope?.offset ?? 0) + (node?.position?.start.offset ?? 0);
  const end = node?.position?.end.offset;
  const original =
    scope && end !== undefined
      ? scope.source.slice(start, scope.offset + end)
      : content;
  if (
    Array.isArray(classNames) &&
    classNames.includes("work-markdown-accordion")
  ) {
    const accordion = readEvidenceAccordion(content);
    if (accordion)
      return (
        <EvidenceAccordion
          items={accordion.items}
          start={node?.position?.start.offset ?? 0}
          sameSource={original.trimEnd() === content.trimEnd()}
        />
      );
  }
  const toggle =
    Array.isArray(classNames) && classNames.includes("work-markdown-toggle")
      ? readMarkdownToggle(content)
      : undefined;
  if (toggle) {
    const heading = (["h1", "h2", "h3", "h4", "h5", "h6"] as const)[
      (toggle.level ?? 0) - 1
    ];
    const Summary = heading ?? "span";
    const originalToggle =
      original === content ? toggle : readMarkdownToggle(original);
    const summaryOffset =
      originalToggle?.summary === toggle.summary
        ? originalToggle.summaryOffset
        : -1;
    const bodyOffset =
      originalToggle?.body === toggle.body ? originalToggle.bodyOffset : -1;
    const nestedScope = (offset: number) =>
      scope && {
        ...scope,
        offset: offset >= 0 ? start + offset : scope.source.length,
      };
    const toggleStart = taskScope.offset + (node?.position?.start.offset ?? 0);
    const localBody = toggle.bodyOffset;
    const nestedLine =
      line === undefined || localBody < 0 || !node?.position
        ? undefined
        : line -
          node.position.start.line -
          content.slice(0, localBody).split("\n").length +
          2;
    const nestedTaskScope: TaskCheckboxScopeValue =
      bodyOffset >= 0
        ? { ...taskScope, offset: toggleStart + bodyOffset }
        : { offset: 0, disabled: true };
    const disclosure = (
      <>
        <summary>
          <Summary>
            {toggle.evidence ? (
              toggle.summary
            ) : (
              <PostedFiles.Provider value={nestedScope(summaryOffset)}>
                <ReactMarkdown
                  remarkPlugins={plugins}
                  urlTransform={markdownUrlTransform}
                  components={{
                    a: MarkdownAnchor,
                    img: MarkdownImage,
                    p: ({ children }) => <>{children}</>,
                  }}
                >
                  {toggle.summary}
                </ReactMarkdown>
              </PostedFiles.Provider>
            )}
          </Summary>
        </summary>
        <PostedFiles.Provider value={nestedScope(bodyOffset)}>
          <TaskCheckboxScope.Provider value={nestedTaskScope}>
            <MarkdownBody
              source={toggle.body}
              revealLine={nestedLine && nestedLine > 0 ? nestedLine : undefined}
            />
          </TaskCheckboxScope.Provider>
        </PostedFiles.Provider>
      </>
    );
    return toggle.evidence ? (
      <EvidenceDisclosure
        key={toggle.evidence.opening}
        open={toggle.open}
        openMobile={toggle.evidence.openMobile}
      >
        {disclosure}
      </EvidenceDisclosure>
    ) : (
      <details open={toggle.open || undefined}>{disclosure}</details>
    );
  }
  return (
    <HighlightedCode
      source={content}
      language={typeof language === "string" ? language.slice(9) : ""}
    />
  );
};

function hasEmbed(node: ElementContent): boolean {
  if (node.type !== "element") return false;
  if (node.tagName === "img") {
    const { src, dataWikiTarget } = node.properties;
    return (
      typeof dataWikiTarget === "string" ||
      (typeof src === "string" &&
        (!!attachmentReference(src) || /\.pdf(?:#|$)/i.test(src)))
    );
  }
  return node.children.some(hasEmbed);
}

const MarkdownParagraph: NonNullable<Components["p"]> = ({
  node,
  ...props
}) => {
  // Plugin previews may render block elements alongside surrounding prose.
  if (node?.children.some(hasEmbed)) return <div {...props} />;
  return <p {...props} />;
};

const MarkdownLi: NonNullable<Components["li"]> = ({
  node,
  children,
  ...props
}) => {
  const scope = useContext(TaskCheckboxScope);
  const raw = node?.properties.dataTaskCheckboxOffset;
  const offset = typeof raw === "number" ? scope.offset + raw : undefined;
  const status = node?.properties.dataTaskStatus;
  if (isCustomTaskStatus(status))
    return (
      <li {...props}>
        <span
          className="work-task-status"
          role="img"
          aria-label={`Task status: ${status}`}
        >
          {status}
        </span>
        <div>{children}</div>
      </li>
    );
  return (
    <TaskItemOffset.Provider value={offset}>
      <li {...props}>{children}</li>
    </TaskItemOffset.Provider>
  );
};

const MarkdownInput: NonNullable<Components["input"]> = ({
  node: _node,
  ...props
}) => {
  const scope = useContext(TaskCheckboxScope);
  const offset = useContext(TaskItemOffset);
  if (props.type !== "checkbox" || offset === undefined)
    return <input {...props} />;
  if (!scope.onToggle) return <input {...props} disabled readOnly />;
  const checked = Boolean(props.checked);
  return (
    <input
      {...props}
      type="checkbox"
      checked={checked}
      disabled={Boolean(scope.disabled)}
      data-task-checkbox-offset={offset}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) =>
        scope.onToggle?.({ offset, checked: event.target.checked })
      }
    />
  );
};

const MarkdownQuote: NonNullable<Components["blockquote"]> = ({
  node,
  children,
  ...props
}) => {
  const name = node?.properties.dataCalloutName;
  if (typeof name !== "string")
    return <blockquote {...props}>{children}</blockquote>;
  const fold = node?.properties.dataCalloutFold;
  const style = calloutStyle(name);
  const [label, ...body] = Children.toArray(children).filter(
    (child) => child !== "\n",
  );
  const title = (
    <>
      <CalloutIcon style={style} />
      {label}
    </>
  );
  return fold === "+" || fold === "-" ? (
    <details className="work-callout" data-callout={style} open={fold === "+"}>
      <summary className="work-callout-heading">{title}</summary>
      {body}
    </details>
  ) : (
    <aside className="work-callout" data-callout={style}>
      <div className="work-callout-heading">{title}</div>
      {body}
    </aside>
  );
};

// `#26` and `GH-26` need the project's repository. Without one they stay text.
function GithubReferenceLink({
  text,
  repository,
  issue,
  commit,
}: {
  text: string;
  repository: unknown;
  issue: unknown;
  commit: unknown;
}) {
  const linked = useMarkdownFiles()?.githubRepository;
  const owner = typeof repository === "string" ? repository : linked;
  if (!owner) return text;
  const href =
    typeof commit === "string"
      ? `https://github.com/${owner}/commit/${commit}`
      : `https://github.com/${owner}/issues/${String(issue)}`;
  return <MarkdownLink href={href}>{text}</MarkdownLink>;
}

function ProjectIssueReference({
  identifier,
  children,
}: {
  identifier: string;
  children: ReactNode;
}) {
  const renderIssue = useMarkdownFiles()?.renderProjectIssueReference;
  return renderIssue ? renderIssue(identifier, children) : children;
}

const components = {
  blockquote: MarkdownQuote,
  a: MarkdownAnchor,
  img: MarkdownImage,
  input: MarkdownInput,
  li: MarkdownLi,
  ol: ({ node: _node, type, ...props }) => (
    <ol type={type} data-ordered-type={type} {...props} />
  ),
  p: MarkdownParagraph,
  pre: MarkdownPre,
  span: ({ node, ...props }) => {
    const github = node?.properties.dataGithubReference;
    if (typeof github === "string")
      return (
        <GithubReferenceLink
          text={github}
          repository={node?.properties.dataGithubRepository}
          issue={node?.properties.dataGithubIssue}
          commit={node?.properties.dataGithubCommit}
        />
      );
    const formula = node?.properties.dataMarkdownMath;
    if (typeof formula === "string")
      return (
        <MarkdownMath formula={formula} inline fallback={<span {...props} />} />
      );
    const value = node?.properties.dataMarkdownQueryValue;
    if (typeof value === "string") return <MarkdownQueryValue source={value} />;
    const issue = node?.properties.dataMarkdownProjectIssue;
    if (typeof issue === "string")
      return (
        <span {...props}>
          <ProjectIssueReference identifier={issue}>
            {props.children}
          </ProjectIssueReference>
        </span>
      );
    const raw = node?.properties.dataMarkdownPicture;
    const picture = typeof raw === "string" && readMarkdownPicture(raw);
    const project =
      !picture && typeof raw === "string" && readProjectPicture(raw);
    if (project)
      return <ProjectPicture key={project.source} project={project} />;
    return picture ? (
      <MarkdownPicture picture={picture} />
    ) : (
      <span {...props} />
    );
  },
  table: ({ node: _node, ...props }) => (
    <div className="work-markdown-table">
      <table {...props} />
    </div>
  ),
} satisfies Components;

const plugins = [
  remarkGfm,
  remarkFrontmatter,
  remarkWorkMath,
  remarkCallouts,
  remarkMarkdownContainers,
  remarkWorkSystem,
  remarkBreaks,
];

const markLine: Plugin<[number], HtmlRoot> = (line) => (tree) => {
  const index = tree.children.findIndex(
    ({ position }) =>
      position && line >= position.start.line && line <= position.end.line,
  );
  const target = tree.children[index];
  if (target?.type !== "element") return;
  tree.children[index] = {
    type: "element",
    tagName: "div",
    properties: { dataMarkdownTarget: "" },
    children: [target],
  };
};

const markTransferBlocks: Plugin<[], HtmlRoot> = () => (tree) => {
  tree.children = tree.children.map((child) => {
    if (child.type !== "element" || !child.position) return child;
    return {
      type: "element",
      tagName: "div",
      position: child.position,
      properties: {
        dataTransferStart: child.position.start.offset,
        dataTransferEnd: child.position.end.offset,
      },
      children: [child],
    };
  });
};

const scopeFootnoteLabel: Plugin<[string], HtmlRoot> = (id) => (tree) => {
  if (
    !tree.children.some(
      (node) => node.type === "element" && node.properties.dataFootnotes,
    )
  )
    return;
  function scope(children: HtmlRoot["children"]) {
    for (const node of children) {
      if (node.type !== "element") continue;
      if (node.properties.dataFootnoteRef !== undefined)
        node.properties.ariaDescribedBy = [id];
      if (node.properties.id === "footnote-label") node.properties.id = id;
      if (node.children.length) scope(node.children);
    }
  }
  scope(tree.children);
};

interface MarkdownViewProps {
  renderDocumentQuery?: RenderQuery;
  renderDocumentQueryTable?: RenderQuery;
  renderDocumentQueryBigValue?: RenderQueryDisplay<DocumentQueryBigValue>;
  renderDocumentMetricBigValue?: QueryRendering["renderMetricBigValue"];
  renderDocumentQueryBarChart?: RenderQueryDisplay<DocumentQueryBarChart>;
  renderDocumentQueryChart?: RenderQueryDisplay<DocumentQueryChart>;
  renderDocumentQueryValue?: RenderQueryDisplay<DocumentQueryInlineValue>;
  documentQueryVariables?: DocumentQueryVariables;
  documentDropdownOptions?: QueryRendering["options"];
  documentDropdownErrors?: QueryRendering["errors"];
  onDocumentDropdownSelect?: (
    id: string,
    value: DocumentDropdownOption["value"],
  ) => void;
  /** Identifies the current reader, source and view for transient selections. */
  documentQueryScopeKey?: string;
  /** SQL already read with the parent file or post scope and revision. */
  documentSharedSql?: ReadonlyMap<string, string>;
  blockTransfer?: Pick<MarkdownBlockTransfer, "write">;
  source: string;
  revealLine?: number;
  fileMentions?: readonly SelectedFileMention[];
  requireSelectedFiles?: boolean;
  /** Team mentions the server recorded for this post (01 M-06). */
  teamMentions?: readonly TeamMention[];
  /** Called when an authorized reader toggles a task list checkbox (01 M-07). */
  onToggleTaskCheckbox?: (toggle: TaskCheckboxToggle) => void;
  /** Disables interactive checkboxes while a checkbox update is in flight. */
  taskCheckboxesDisabled?: boolean;
}

export function MarkdownView({
  source,
  renderDocumentQuery,
  renderDocumentQueryTable,
  renderDocumentQueryBigValue,
  renderDocumentMetricBigValue,
  renderDocumentQueryBarChart,
  renderDocumentQueryChart,
  renderDocumentQueryValue,
  documentQueryVariables,
  documentDropdownOptions,
  documentDropdownErrors,
  onDocumentDropdownSelect,
  documentQueryScopeKey,
  documentSharedSql,
  revealLine,
  fileMentions,
  requireSelectedFiles,
  blockTransfer,
  teamMentions,
  onToggleTaskCheckbox,
  taskCheckboxesDisabled,
}: MarkdownViewProps) {
  const origin = useMarkdownFiles()?.origin;
  const scope = useMemo(
    () =>
      fileMentions || requireSelectedFiles
        ? postedFileScope(source, fileMentions ?? [], origin)
        : undefined,
    [source, fileMentions, requireSelectedFiles, origin],
  );
  const taskScope = useMemo<TaskCheckboxScopeValue>(
    () => ({
      offset: 0,
      onToggle: onToggleTaskCheckbox,
      disabled: taskCheckboxesDisabled,
    }),
    [onToggleTaskCheckbox, taskCheckboxesDisabled],
  );
  const [selection, setSelection] = useState<{
    source: string;
    scope?: string;
    values: DocumentQueryVariables;
  }>({ source, scope: documentQueryScopeKey, values: {} });
  const sameSource =
    selection.source === source && selection.scope === documentQueryScopeKey;
  if (!sameSource)
    setSelection({ source, scope: documentQueryScopeKey, values: {} });
  const variables = useMemo(() => {
    if (!documentDropdownOptions || !sameSource) return documentQueryVariables;
    const values = { ...documentQueryVariables };
    for (const [id, value] of Object.entries(selection.values))
      if (
        documentDropdownOptions
          .get(id)
          ?.some((option) => option.value === value)
      )
        values[id] = value;
    return values;
  }, [
    documentDropdownOptions,
    documentQueryVariables,
    selection.values,
    sameSource,
  ]);
  return (
    <PostedFiles.Provider value={scope}>
      <TaskCheckboxScope.Provider value={taskScope}>
        <MarkdownBody
          key={documentQueryScopeKey}
          renderDocumentQuery={renderDocumentQuery}
          renderDocumentQueryTable={renderDocumentQueryTable}
          renderDocumentQueryBigValue={renderDocumentQueryBigValue}
          renderDocumentMetricBigValue={renderDocumentMetricBigValue}
          renderDocumentQueryBarChart={renderDocumentQueryBarChart}
          renderDocumentQueryChart={renderDocumentQueryChart}
          renderDocumentQueryValue={renderDocumentQueryValue}
          documentQueryVariables={variables}
          documentDropdownOptions={documentDropdownOptions}
          documentDropdownErrors={documentDropdownErrors}
          selectDropdown={(id, option) => {
            onDocumentDropdownSelect?.(id, option.value);
            setSelection((current) => ({
              source,
              scope: documentQueryScopeKey,
              values: { ...current.values, [id]: option.value },
            }));
          }}
          documentSharedSql={documentSharedSql}
          blockTransfer={blockTransfer}
          source={source}
          revealLine={revealLine}
          teamMentions={teamMentions}
        />
      </TaskCheckboxScope.Provider>
    </PostedFiles.Provider>
  );
}

function revealMarkdownElement(element: Element) {
  let ancestor = element.parentElement?.closest("details");
  while (ancestor) {
    if (!ancestor.querySelector(":scope > summary")?.contains(element))
      ancestor.open = true;
    ancestor = ancestor.parentElement?.closest("details");
  }
  element.scrollIntoView({ block: "nearest" });
}

function MarkdownBody({
  source,
  renderDocumentQuery,
  renderDocumentQueryTable,
  renderDocumentQueryBigValue,
  renderDocumentMetricBigValue,
  renderDocumentQueryBarChart,
  renderDocumentQueryChart,
  renderDocumentQueryValue,
  documentQueryVariables,
  documentDropdownOptions,
  documentDropdownErrors,
  selectDropdown,
  documentSharedSql,
  blockTransfer,
  revealLine,
  teamMentions,
}: Pick<
  MarkdownViewProps,
  | "source"
  | "blockTransfer"
  | "revealLine"
  | "teamMentions"
  | "renderDocumentQuery"
  | "renderDocumentQueryTable"
  | "renderDocumentQueryBigValue"
  | "renderDocumentMetricBigValue"
  | "renderDocumentQueryBarChart"
  | "renderDocumentQueryChart"
  | "renderDocumentQueryValue"
  | "documentQueryVariables"
  | "documentDropdownOptions"
  | "documentDropdownErrors"
  | "documentSharedSql"
> & { selectDropdown?: QueryRendering["select"] }) {
  const body = useRef<HTMLDivElement>(null);
  const parentQueries = useContext(QueryScope);
  const inherited =
    renderDocumentQuery ||
    renderDocumentQueryTable ||
    renderDocumentQueryBigValue ||
    renderDocumentMetricBigValue ||
    renderDocumentQueryBarChart ||
    renderDocumentQueryChart ||
    renderDocumentQueryValue
      ? undefined
      : parentQueries;
  const queryRenderer = renderDocumentQuery ?? inherited?.render;
  const tableRenderer = renderDocumentQueryTable ?? inherited?.renderTable;
  const bigValueRenderer =
    renderDocumentQueryBigValue ?? inherited?.renderBigValue;
  const metricBigValueRenderer =
    renderDocumentMetricBigValue ?? inherited?.renderMetricBigValue;
  const barChartRenderer =
    renderDocumentQueryBarChart ?? inherited?.renderBarChart;
  const chartRenderer = renderDocumentQueryChart ?? inherited?.renderChart;
  const valueRenderer = renderDocumentQueryValue ?? inherited?.renderValue;
  const enableQueries = !!(
    queryRenderer ||
    tableRenderer ||
    bigValueRenderer ||
    metricBigValueRenderer ||
    barChartRenderer ||
    chartRenderer ||
    valueRenderer ||
    documentDropdownOptions ||
    documentDropdownErrors
  );
  const queryDocument = useMemo(
    () => (enableQueries ? parseDocumentQueries(source) : undefined),
    [source, enableQueries],
  );
  const footnotes = `md-note-${useId()}-`;
  const parentReveal = useContext(RevealHeading);
  const remarkPlugins = useMemo<PluggableList>(
    () =>
      teamMentions?.length
        ? [...plugins, [remarkTeamMentions, teamMentions]]
        : plugins,
    [teamMentions],
  );
  useEffect(() => {
    if (parentReveal || revealLine === undefined || !body.current) return;
    const targets = body.current.querySelectorAll("[data-markdown-target]");
    const target = targets[targets.length - 1];
    if (target) revealMarkdownElement(target);
  }, [parentReveal, revealLine, source]);

  function revealHeading(fragment: string) {
    let key = fragment;
    try {
      key = decodeURIComponent(fragment);
    } catch {
      // The source can contain a literal percent sign.
    }
    if (revealNamedAnchor(body.current, key)) return true;
    const target = markdownHeadingSlug(key);
    const counts = new Map<string, number>();
    for (const heading of body.current?.querySelectorAll("h1,h2,h3,h4,h5,h6") ??
      []) {
      const slug = markdownHeadingSlug(heading.textContent ?? "");
      const count = counts.get(slug) ?? 0;
      counts.set(slug, count + 1);
      if ((count ? `${slug}-${count}` : slug) !== target) continue;
      revealMarkdownElement(heading);
      return true;
    }
    return false;
  }

  useEffect(() => {
    const element = body.current;
    if (!element || !blockTransfer) return;
    function write(event: ClipboardEvent | DragEvent) {
      if (!element || !blockTransfer) return;
      const text = selectedRenderedBlocks(element, source);
      if (text && blockTransfer.write(event, text) && event.type === "copy")
        event.preventDefault();
    }
    element.addEventListener("copy", write);
    element.addEventListener("dragstart", write);
    return () => {
      element.removeEventListener("copy", write);
      element.removeEventListener("dragstart", write);
    };
  }, [blockTransfer, source]);
  const rehypePlugins: PluggableList = [
    [scopeFootnoteLabel, `${footnotes}label`],
  ];
  if (blockTransfer) rehypePlugins.push(markTransferBlocks);
  if (revealLine !== undefined) rehypePlugins.push([markLine, revealLine]);
  return (
    <div className="work-markdown-body" ref={body}>
      <RevealHeading.Provider value={parentReveal ?? revealHeading}>
        <RevealLine.Provider value={revealLine}>
          <QueryScope.Provider
            value={
              enableQueries && queryDocument
                ? {
                    document: queryDocument,
                    definitions: inherited?.definitions ?? queryDocument,
                    renderTable: tableRenderer,
                    renderBigValue: bigValueRenderer,
                    renderMetricBigValue: metricBigValueRenderer,
                    renderBarChart: barChartRenderer,
                    renderChart: chartRenderer,
                    renderValue: valueRenderer,
                    render: queryRenderer,
                    nested: !!inherited,
                    variables: documentQueryVariables ?? inherited?.variables,
                    options: documentDropdownOptions ?? inherited?.options,
                    errors: documentDropdownErrors ?? inherited?.errors,
                    select: selectDropdown ?? inherited?.select,
                    shared: documentSharedSql ?? inherited?.shared,
                  }
                : undefined
            }
          >
            <ReactMarkdown
              remarkPlugins={remarkPlugins}
              remarkRehypeOptions={{ clobberPrefix: footnotes }}
              rehypePlugins={rehypePlugins}
              components={components}
              urlTransform={markdownUrlTransform}
            >
              {source}
            </ReactMarkdown>
          </QueryScope.Provider>
        </RevealLine.Provider>
      </RevealHeading.Provider>
    </div>
  );
}
