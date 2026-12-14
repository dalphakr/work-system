import type { SelectedFileMention } from "@work-system/protocol/conversations";
import type { Element } from "hast";
import { createContext, useContext } from "react";
import {
  fileMentionTokens,
  matchesStoredFileMention,
} from "./file-mentions.ts";
import {
  type FileReference,
  fileFragmentPosition,
  fileReference,
} from "./syntax.ts";

export function postedFileScope(
  source: string,
  mentions: readonly SelectedFileMention[],
  origin?: string,
) {
  const tokens = fileMentionTokens(source, origin);
  const files = new Map<number, FileReference | null>(
    tokens.map((token) => [token.start, null]),
  );
  for (const { ordinal, projectId, path, line } of mentions) {
    const token = tokens[ordinal];
    if (!token) continue;
    if (matchesStoredFileMention(token, { path, line }))
      files.set(token.start, {
        projectId,
        path,
        line: line ?? token.line,
        selectedOrdinal: ordinal,
      });
  }
  return { files, offset: 0, source };
}

export const PostedFiles = createContext<
  ReturnType<typeof postedFileScope> | undefined
>(undefined);

/** null is an unbound file in a posted body, undefined retains normal link handling. */
export function usePostedFile(
  node: Element | undefined,
  url: string | undefined,
  resolveFileLink?: (href: string) => FileReference | undefined,
) {
  const scope = useContext(PostedFiles);
  if (!scope) return;
  const offset =
    node?.properties.dataReferenceStart ?? node?.position?.start.offset;
  const chosen =
    typeof offset === "number" && scope.files.get(scope.offset + offset);
  if (chosen === null) return null;
  if (chosen) {
    const raw =
      node?.properties.dataWikiTarget ??
      node?.properties.dataReferenceTarget ??
      url;
    if (typeof raw !== "string") return chosen;
    const position = fileFragmentPosition(raw, chosen.path);
    if (chosen.line && position.line && chosen.line !== position.line)
      return chosen;
    const linked = resolveFileLink?.(raw);
    if (
      linked?.ref &&
      linked.projectId === chosen.projectId &&
      linked.path === chosen.path
    )
      return { ...linked, ...chosen, ...position };
    return { ...chosen, ...position };
  }
  if (
    node?.properties.dataWikiTarget ||
    node?.properties.dataCitation ||
    (url && fileReference(url))
  )
    return null;
}
