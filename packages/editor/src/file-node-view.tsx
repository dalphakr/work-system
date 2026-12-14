import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import {
  embeddedView,
  FileChip,
  isProjectDocumentEmbed,
  MarkdownAttachment,
  MarkdownFileEmbed,
  MarkdownPicture,
  MarkdownView,
  markdownFileReference,
  ProjectDocumentEmbed,
  ProjectPicture,
  useMarkdownFiles,
} from "@work-system/markdown";
import { MarkdownMath } from "@work-system/markdown/math-block";
import {
  readMarkdownPicture,
  readProjectPicture,
} from "@work-system/markdown/picture";
import {
  attachmentReference,
  fileReference,
  imageUrl,
  inlineMathFormula,
  safeUrl,
} from "@work-system/markdown/syntax";
import { imageReferenceMarkdown } from "./document";
import { pickedFile } from "./file-mentions";

function text(node: NodeViewProps["node"], name: string): string | undefined {
  const value: unknown = node.attrs[name];
  return typeof value === "string" ? value : undefined;
}

export function FileNodeView({ node }: NodeViewProps) {
  const files = useMarkdownFiles();
  if (node.type.name === "attachmentUpload") {
    const id = text(node, "id") ?? "";
    const label = text(node, "label") ?? "";
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-attachment-upload={id}
      >
        <MarkdownAttachment id={id} label={label} kind="link" editing />
      </NodeViewWrapper>
    );
  }
  const raw = text(node, "raw");
  const inlineValue = raw?.startsWith("{%")
    ? files?.renderDocumentInlineValue?.(raw)
    : undefined;
  if (inlineValue !== undefined)
    return (
      <NodeViewWrapper as="span" contentEditable={false}>
        {inlineValue}
      </NodeViewWrapper>
    );
  const formula = raw && inlineMathFormula(raw);
  if (formula)
    return (
      <NodeViewWrapper as="span" contentEditable={false}>
        <MarkdownMath formula={formula} inline fallback={raw} />
      </NodeViewWrapper>
    );
  const anchor = text(node, "anchor");
  if (anchor)
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-markdown-anchor={anchor}
      />
    );
  const picture = node.attrs.picture === true && readMarkdownPicture(raw ?? "");
  if (picture)
    return (
      <NodeViewWrapper as="span" contentEditable={false}>
        <MarkdownPicture picture={picture} />
      </NodeViewWrapper>
    );
  if (node.attrs.picture === true) {
    const project = readProjectPicture(raw ?? "");
    if (project)
      return (
        <NodeViewWrapper as="span" contentEditable={false}>
          <ProjectPicture key={project.source} project={project} />
        </NodeViewWrapper>
      );
  }
  const wiki = node.attrs.wiki === true;
  const isImage = node.type.name === "image" || node.attrs.image === true;
  const url = text(node, isImage && !wiki ? "src" : "path") ?? "";
  const label = text(node, wiki ? "alias" : isImage ? "alt" : "label");
  const attachment = !wiki ? attachmentReference(url) : undefined;
  const file =
    pickedFile(node) ??
    (files && url ? markdownFileReference(files, url, wiki) : undefined);
  const custom = file && files?.resolveCustomFile?.(file);
  const fromWiki = file && wiki ? files?.resolveImage?.(file.path) : undefined;
  const src = isImage
    ? fromWiki
      ? safeUrl(fromWiki, true)
      : imageUrl(url, files)
    : undefined;
  const reference = files?.renderReference?.({
    kind: isImage ? "image" : "link",
    target: wiki && !isImage && !url.startsWith("#") ? `[[${url}]]` : url,
    markdown:
      node.type.name === "image" ? imageReferenceMarkdown(node) : (raw ?? url),
    label,
  });
  if (
    reference === undefined &&
    !attachment &&
    file &&
    isImage &&
    files?.readProjectText &&
    isProjectDocumentEmbed(file.path) &&
    files.files?.includes(file.path)
  )
    // Outside the wiki link wrapper, which underlines its text.
    return (
      <NodeViewWrapper as="span" contentEditable={false}>
        <ProjectDocumentEmbed
          file={file}
          view={embeddedView(url)}
          renderText={(source) => (
            <MarkdownView source={source} taskCheckboxesDisabled />
          )}
        />
      </NodeViewWrapper>
    );
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-wiki-link={wiki ? url : undefined}
    >
      {reference !== undefined ? (
        reference
      ) : attachment ? (
        <MarkdownAttachment
          {...attachment}
          label={label ?? ""}
          kind={isImage ? "image" : "link"}
          editing
        />
      ) : file && isImage && custom ? (
        <MarkdownFileEmbed file={file} custom={custom} />
      ) : file &&
        !isImage &&
        files &&
        (files.onFileAction || files.onOpenFile) ? (
        <FileChip file={file} label={label} />
      ) : wiki &&
        !isImage &&
        files?.onMissingWikiFile &&
        files.pickerState === "ready" &&
        !file ? (
        <button
          type="button"
          className="text-muted-foreground"
          onClick={() =>
            files.onMissingWikiFile?.(fileReference(url)?.path ?? url)
          }
        >
          {label ?? text(node, "label") ?? url}
        </button>
      ) : src ? (
        <img
          src={src}
          alt={label ?? text(node, "label") ?? ""}
          title={text(node, "title")}
          loading="lazy"
        />
      ) : (
        (label ?? text(node, "label"))
      )}
    </NodeViewWrapper>
  );
}
