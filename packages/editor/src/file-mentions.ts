import type { Node } from "@tiptap/pm/model";
import type { MarkdownFileContext } from "@work-system/markdown";
import {
  type FileMentionToken,
  fileMentionTokens,
  matchesStoredFileMention,
} from "@work-system/markdown/file-mentions";
import { matchWikiPath } from "@work-system/markdown/syntax";
import type { SelectedFileMention } from "@work-system/protocol/conversations";
import {
  type PickedFile,
  readDocument,
  serializeBlock,
  type WrittenBlock,
  writeDocument,
} from "./document.ts";

export function pickedFile(node: Node): PickedFile | undefined {
  const file: unknown = node.attrs.selectedFile;
  if (
    !file ||
    typeof file !== "object" ||
    !("projectId" in file) ||
    typeof file.projectId !== "string" ||
    !("path" in file) ||
    typeof file.path !== "string"
  )
    return;
  return {
    projectId: file.projectId,
    path: file.path,
    ...("line" in file && typeof file.line === "number" && { line: file.line }),
  };
}

export function openFileMentions(
  body: string,
  mentions?: readonly SelectedFileMention[],
  origin?: string,
  projectPictures = false,
) {
  if (!mentions?.length) return readDocument(body, undefined, projectPictures);
  const tokens = fileMentionTokens(body, origin);
  const selections = new Map<number, PickedFile>();
  for (const { ordinal, ...file } of mentions) {
    const token = tokens[ordinal];
    if (token && matchesStoredFileMention(token, file))
      selections.set(token.start, file);
  }
  return readDocument(body, selections, projectPictures);
}

type Pick = { at: number; file: PickedFile };

// A Markdown source offset is not a ProseMirror position. Lists, marks, table
// padding and CRLFs are emitted by the serializer. Locate the selected atoms in
// that exact output by changing one interior character per atom in a probe copy.
function pickedPositions(block: WrittenBlock, newline: string): Pick[] {
  const result: Pick[] = [];
  if (block.originalStart !== undefined) {
    const delta = block.offset - block.originalStart;
    for (const root of block.nodes)
      root.descendants((node) => {
        const file = pickedFile(node);
        if (file && typeof node.attrs.sourceOffset === "number")
          result.push({ at: delta + node.attrs.sourceOffset, file });
      });
    return result;
  }
  const files: PickedFile[] = [];
  function probe(node: Node): Node {
    const file = pickedFile(node);
    const raw: unknown = node.attrs.raw;
    if (file && typeof raw === "string" && raw.length) {
      const index = raw.search(/[\p{L}\p{N}]/u);
      const at = index < 0 ? Math.min(2, raw.length - 1) : index;
      const changed =
        raw.slice(0, at) + (raw[at] === "x" ? "y" : "x") + raw.slice(at + 1);
      files.push(file);
      return node.type.create(
        { ...node.attrs, raw: changed },
        node.content,
        node.marks,
      );
    }
    let content = node.content;
    node.forEach((child, _pos, index) => {
      const changed = probe(child);
      if (child !== changed) content = content.replaceChild(index, changed);
    });
    return node.copy(content);
  }
  const root = block.nodes[0];
  if (!root) return result;
  const marked = probe(root);
  if (marked === root) return result;
  const text = serializeBlock(marked, newline);
  if (text.length !== block.text.length) return result;
  for (let i = 0; i < text.length; i++)
    if (text[i] !== block.text[i]) {
      const file = files[result.length];
      if (!file) return [];
      result.push({ at: block.offset + i, file });
    }
  return result.length === files.length ? result : [];
}

function resolveTyped(
  token: FileMentionToken,
  context?: MarkdownFileContext,
): PickedFile | undefined {
  if (!context) return;
  if (token.project) {
    const path = token.path.split("/").map(encodeURIComponent).join("/");
    const file = context.resolveFileLink?.(
      `/projects/${encodeURIComponent(token.project)}/files/${path}`,
    );
    if (file?.projectId)
      return {
        projectId: file.projectId,
        path: file.path,
        ...(token.line && { line: token.line }),
      };
    return;
  }
  if (!context.currentProjectId) return;
  const path = token.wiki
    ? matchWikiPath(
        token.path,
        context.files ?? [],
        context.documentPath,
        context.aliasesByPath,
      )
    : token.path;
  if (path)
    return {
      projectId: context.currentProjectId,
      path,
      ...(token.line && { line: token.line }),
    };
}

export function resolveTypedWiki(raw: string, context?: MarkdownFileContext) {
  const token = fileMentionTokens(raw, context?.origin)[0];
  return token && resolveTyped(token, context);
}

export function writeFileMentions(
  document: ReturnType<typeof readDocument>,
  doc: Node,
  context?: MarkdownFileContext,
) {
  const picks: Pick[] = [];
  const body = writeDocument(document, doc, (block) =>
    picks.push(...pickedPositions(block, document.newline)),
  );
  const tokens = fileMentionTokens(body, context?.origin);
  const mentions: SelectedFileMention[] = [];
  let cursor = 0;
  for (const [ordinal, token] of tokens.entries()) {
    while (cursor < picks.length && (picks[cursor]?.at ?? 0) < token.start)
      cursor++;
    const next = picks[cursor];
    const file =
      next && next.at < token.end ? next.file : resolveTyped(token, context);
    if (file) mentions.push({ ordinal, ...file });
  }
  return { body, mentions };
}
