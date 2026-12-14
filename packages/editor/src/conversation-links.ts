import type { Editor, EditorEvents } from "@tiptap/core";
import {
  Fragment,
  type Mark,
  type Node,
  DOMParser as ProseMirrorDOMParser,
  type Schema,
  Slice,
} from "@tiptap/pm/model";
import { type EditorState, TextSelection } from "@tiptap/pm/state";
import type {
  ConversationLinkResolution,
  MarkdownFileContext,
} from "@work-system/markdown";
import { safeUrl, threadReference } from "@work-system/markdown/syntax";
import { readDocument } from "./document.ts";

export const codeBlockTypes = [
  "codeBlock",
  "rawBlock",
  "mathBlock",
  "mermaidBlock",
];

type ConversationLinkResolver = NonNullable<
  MarkdownFileContext["resolveConversationLink"]
>;

interface PendingEntry {
  resolution: ConversationLinkResolution;
  fallbackText: string;
}

interface TrackedLink {
  from: number;
  to: number;
  href: string;
  placeholder: string;
  fallbackText: string;
  resolve: ConversationLinkResolution["resolve"];
  extendedLeft: boolean;
  extendedRight: boolean;
}

const bareUrlPattern =
  /(?:https?:\/\/[^\s<>()[\]"']+|thread:\/\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?![/?#\w-]))/gi;

export function isAllowedLinkUrl(url: string, image = false): boolean {
  return Boolean(safeUrl(url, image) || (!image && threadReference(url)));
}

export function uriListFirst(raw: string | null | undefined) {
  if (!raw) return;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) return trimmed;
  }
}

function hasLinkHref(marks: readonly Mark[], href: string) {
  return marks.some(
    (mark) => mark.type.name === "link" && mark.attrs.href === href,
  );
}

function markContinuesAt(doc: Node, pos: number, dir: -1 | 1, href: string) {
  const $pos = doc.resolve(pos);
  const adjacent = dir === -1 ? $pos.nodeBefore : $pos.nodeAfter;
  return Boolean(adjacent && hasLinkHref(adjacent.marks, href));
}

function trimTrailingPunctuation(token: string) {
  let end = token.length;
  while (end > 0 && ".,;:!?".includes(token[end - 1] ?? "")) end--;
  return token.slice(0, end);
}

function transformPlainText(
  node: Node,
  schema: Schema,
  resolveLink: ConversationLinkResolver,
  pending: PendingEntry[],
): Node[] | undefined {
  const linkType = schema.marks.link;
  if (
    !linkType ||
    !node.isText ||
    !node.text ||
    node.marks.some(({ type }) =>
      ["code", "mention", "preservedAddress"].includes(type.name),
    )
  )
    return;
  const output: Node[] = [];
  let lastIndex = 0;
  let changed = false;
  for (const match of node.text.matchAll(bareUrlPattern)) {
    const raw = match[0];
    const start = match.index;
    const candidate = trimTrailingPunctuation(raw);
    const resolution = candidate ? resolveLink(candidate) : undefined;
    if (!resolution) continue;
    changed = true;
    if (start > lastIndex) {
      output.push(schema.text(node.text.slice(lastIndex, start), node.marks));
    }
    output.push(
      schema.text(resolution.placeholder, [
        ...node.marks,
        linkType.create({ href: resolution.href, title: null }),
      ]),
    );
    pending.push({ resolution, fallbackText: candidate });
    lastIndex = start + candidate.length;
  }
  if (!changed) return;
  if (lastIndex < node.text.length) {
    output.push(schema.text(node.text.slice(lastIndex), node.marks));
  }
  return output;
}

function transformFragment(
  fragment: Fragment,
  schema: Schema,
  resolveLink: ConversationLinkResolver,
  pending: PendingEntry[],
): Fragment {
  const nodes: Node[] = [];
  let changed = false;

  for (let index = 0; index < fragment.childCount; ) {
    const child = fragment.child(index);
    if (child.isBlock) {
      if (codeBlockTypes.includes(child.type.name)) {
        nodes.push(child);
      } else {
        const inner = transformFragment(
          child.content,
          schema,
          resolveLink,
          pending,
        );
        if (inner !== child.content) changed = true;
        nodes.push(inner === child.content ? child : child.copy(inner));
      }
      index++;
      continue;
    }

    const linkMark = child.marks.find((mark) => mark.type.name === "link");
    if (linkMark) {
      let end = index + 1;
      while (
        end < fragment.childCount &&
        fragment.child(end).marks.some((mark) => mark.eq(linkMark))
      ) {
        end++;
      }
      const href: unknown = linkMark.attrs.href;
      const resolution =
        typeof href === "string" ? resolveLink(href) : undefined;
      if (resolution && typeof href === "string") {
        let fallbackText = "";
        for (let i = index; i < end; i++) {
          fallbackText += fragment.child(i).textContent;
        }
        const nonLinkMarks = child.marks.filter(
          (mark) => mark.type.name !== "link",
        );
        const nextLink = linkMark.type.create({
          ...linkMark.attrs,
          href: resolution.href,
          title: resolution.href.startsWith("thread://")
            ? null
            : linkMark.attrs.title,
        });
        nodes.push(
          schema.text(resolution.placeholder, [...nonLinkMarks, nextLink]),
        );
        pending.push({ resolution, fallbackText: fallbackText || href });
        changed = true;
      } else {
        for (let i = index; i < end; i++) nodes.push(fragment.child(i));
      }
      index = end;
      continue;
    }

    const replaced = transformPlainText(child, schema, resolveLink, pending);
    if (replaced) {
      nodes.push(...replaced);
      changed = true;
    } else {
      nodes.push(child);
    }
    index++;
  }

  return changed ? Fragment.fromArray(nodes) : fragment;
}

function startTracking(editor: Editor, item: TrackedLink) {
  let from = item.from;
  let to = item.to;
  let active = true;
  const controller = new AbortController();

  function cancel() {
    if (!active) return;
    active = false;
    controller.abort();
    editor.off("transaction", onTransaction);
    editor.off("destroy", cancel);
  }

  function matches(doc: Node) {
    if (from < 0 || to <= from || to > doc.content.size) return false;
    if (doc.textBetween(from, to, "\n", "\ufffc") !== item.placeholder)
      return false;
    let covered = 0;
    let valid = true;
    doc.nodesBetween(from, to, (node, pos) => {
      if (!valid) return false;
      if (!node.isInline) return;
      if (!node.isText || !hasLinkHref(node.marks, item.href)) {
        valid = false;
        return false;
      }
      const start = Math.max(pos, from);
      const end = Math.min(pos + node.nodeSize, to);
      covered += end - start;
    });
    if (!valid || covered !== to - from) return false;
    if (!item.extendedLeft && markContinuesAt(doc, from, -1, item.href))
      return false;
    if (!item.extendedRight && markContinuesAt(doc, to, 1, item.href))
      return false;
    return true;
  }

  function onTransaction({ transaction }: EditorEvents["transaction"]) {
    if (!active || !transaction.docChanged) return;
    from = transaction.mapping.map(from, 1);
    to = transaction.mapping.map(to, -1);
    if (!matches(editor.state.doc)) cancel();
  }

  editor.on("transaction", onTransaction);
  editor.on("destroy", cancel);

  let pending: Promise<string | null | undefined>;
  try {
    pending = Promise.resolve(item.resolve(controller.signal));
  } catch {
    cancel();
    return;
  }

  void pending
    .then((resolved) => {
      if (!active || controller.signal.aborted || editor.isDestroyed) return;
      const nextLabel =
        resolved === null
          ? item.fallbackText
          : typeof resolved === "string"
            ? resolved
            : undefined;
      if (
        !nextLabel ||
        nextLabel === item.placeholder ||
        !matches(editor.state.doc)
      ) {
        cancel();
        return;
      }
      const marks = editor.state.doc.resolve(from).nodeAfter?.marks ?? [];
      const linkMark = marks.find(
        (mark) => mark.type.name === "link" && mark.attrs.href === item.href,
      );
      if (!linkMark) {
        cancel();
        return;
      }
      const beforeSelection = editor.state.selection;
      const replacement = editor.schema.text(nextLabel, marks);
      const tr = editor.state.tr
        .replaceWith(from, to, replacement)
        .setMeta("addToHistory", false);
      if (beforeSelection.empty && beforeSelection.from === from) {
        tr.setSelection(TextSelection.create(tr.doc, from));
      }
      if (tr.selection.empty && tr.selection.from === from + nextLabel.length) {
        tr.removeStoredMark(linkMark.type);
      }
      cancel();
      editor.view.dispatch(tr);
    })
    .catch(() => {
      cancel();
    });
}

function trackPendingLinks(
  editor: Editor,
  insertedFrom: number,
  insertedTo: number,
  pending: readonly PendingEntry[],
) {
  if (!pending.length) return;
  const doc = editor.state.doc;
  const startPos = Math.max(0, Math.min(insertedFrom, doc.content.size));
  const endPos = Math.max(startPos, Math.min(insertedTo, doc.content.size));
  let cursor = 0;
  const tracked: TrackedLink[] = [];
  doc.nodesBetween(startPos, endPos, (node, pos) => {
    if (cursor >= pending.length || !node.isText || !node.text) return;
    const nodeFrom = Math.max(pos, startPos);
    const nodeTo = Math.min(pos + node.nodeSize, endPos);
    let offset = nodeFrom - pos;
    const limit = nodeTo - pos;
    while (cursor < pending.length && offset < limit) {
      const entry = pending[cursor];
      if (!entry) break;
      if (!hasLinkHref(node.marks, entry.resolution.href)) break;
      const found = node.text.indexOf(entry.resolution.placeholder, offset);
      if (found < 0 || found + entry.resolution.placeholder.length > limit)
        break;
      const from = pos + found;
      const to = from + entry.resolution.placeholder.length;
      tracked.push({
        from,
        to,
        href: entry.resolution.href,
        placeholder: entry.resolution.placeholder,
        fallbackText: entry.fallbackText,
        resolve: entry.resolution.resolve,
        extendedLeft: markContinuesAt(doc, from, -1, entry.resolution.href),
        extendedRight: markContinuesAt(doc, to, 1, entry.resolution.href),
      });
      offset = found + entry.resolution.placeholder.length;
      cursor++;
    }
  });
  for (const item of tracked) startTracking(editor, item);
}

function dispatchSingleLink(
  editor: Editor,
  range: { from: number; to: number },
  resolution: ConversationLinkResolution,
  fallbackText: string,
  metaPaste = false,
) {
  const linkType = editor.schema.marks.link;
  if (!linkType) return false;
  const baseMarks =
    (range.from < range.to
      ? editor.state.doc.resolve(range.from).nodeAfter?.marks
      : (editor.state.storedMarks ?? editor.state.selection.$from.marks())) ??
    [];
  const marks = [
    ...baseMarks.filter(
      ({ type }) =>
        !["link", "mention", "preservedAddress"].includes(type.name),
    ),
    linkType.create({ href: resolution.href, title: null }),
  ];
  const node = editor.schema.text(resolution.placeholder, marks);
  const tr = editor.state.tr.replaceWith(range.from, range.to, node);
  const insertedFrom = tr.mapping.map(range.from, -1);
  const insertedTo = tr.mapping.map(range.to, 1);
  tr.setSelection(TextSelection.create(tr.doc, insertedTo));
  tr.removeStoredMark(linkType);
  if (metaPaste) tr.setMeta("paste", true);
  tr.scrollIntoView();
  editor.view.dispatch(tr);
  trackPendingLinks(editor, insertedFrom, insertedTo, [
    { resolution, fallbackText },
  ]);
  return true;
}

function dispatchSliceInsertion(
  editor: Editor,
  fragment: Fragment,
  pending: readonly PendingEntry[],
  options: {
    range?: { from: number; to: number };
    metaPaste?: boolean;
    openStart?: number;
    openEnd?: number;
  } = {},
) {
  // Markdown contains complete blocks. Only edge paragraphs can join the
  // text beside the caret. Opening deeper can unwrap a list or a table cell.
  // HTML slices already describe the original selection boundaries.
  const slice = new Slice(
    fragment,
    options.openStart ??
      (fragment.firstChild?.type.name === "paragraph" ? 1 : 0),
    options.openEnd ?? (fragment.lastChild?.type.name === "paragraph" ? 1 : 0),
  );
  const range = options.range ?? {
    from: editor.state.selection.from,
    to: editor.state.selection.to,
  };
  const tr = options.range
    ? editor.state.tr.replaceRange(range.from, range.to, slice)
    : editor.state.tr.replaceSelection(slice);
  const insertedFrom = tr.mapping.map(range.from, -1);
  const insertedTo = tr.mapping.map(range.to, 1);
  if (options.range) {
    tr.setSelection(TextSelection.near(tr.doc.resolve(insertedTo), -1));
  }
  const linkType = editor.schema.marks.link;
  if (pending.length && linkType && tr.selection.empty) {
    const atEnd = tr.doc.resolve(tr.selection.from).nodeBefore;
    if (atEnd?.marks.some((mark) => mark.type === linkType)) {
      tr.removeStoredMark(linkType);
    }
  }
  if (options.metaPaste) tr.setMeta("paste", true);
  tr.scrollIntoView();
  editor.view.dispatch(tr);
  if (pending.length) {
    trackPendingLinks(editor, insertedFrom, insertedTo, pending);
  }
}

function parseMarkdownFragment(source: string, schema: Schema) {
  const { content } = readDocument(source);
  const children = content.content ?? [];
  const first = children[0];
  if (!first) return;
  const parsed = schema.nodeFromJSON(content);
  const fragment = Fragment.fromArray(
    children.map((_, index) => {
      const child = parsed.child(index);
      return child.type.create(
        { ...child.attrs, sourceBlock: null },
        child.content,
        child.marks,
      );
    }),
  );
  const plainTextOnly =
    children.length === 1 &&
    first.type === "paragraph" &&
    Boolean(
      first.content?.every(
        (node) => node.type === "text" && !node.marks?.length,
      ),
    );
  return { fragment, plainTextOnly };
}

function parseHtmlConversationSlice(
  html: string,
  schema: Schema,
  resolveLink: ConversationLinkResolver,
) {
  if (!html || !/<a\b/i.test(html) || typeof DOMParser === "undefined") return;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const slice = ProseMirrorDOMParser.fromSchema(schema).parseSlice(parsed.body);
  const pending: PendingEntry[] = [];
  const fragment = transformFragment(
    slice.content,
    schema,
    resolveLink,
    pending,
  );
  if (!pending.length) return;
  return {
    fragment,
    pending,
    openStart: slice.openStart,
    openEnd: slice.openEnd,
  };
}

function linkMarkRange(state: EditorState, href: string) {
  const { from, to } = state.selection;
  const $from = state.doc.resolve(from);
  const parentStart = $from.start();
  let start = from;
  let end = to;
  $from.parent.forEach((node, offset) => {
    const nodeFrom = parentStart + offset;
    const nodeTo = nodeFrom + node.nodeSize;
    if (!hasLinkHref(node.marks, href)) return;
    if (nodeFrom <= from && nodeTo >= from) {
      start = Math.min(start, nodeFrom);
      end = Math.max(end, nodeTo);
    } else if (nodeFrom === end) {
      end = nodeTo;
    }
  });
  return { from: start, to: end };
}

export function pasteMarkdownOrConversationLink(
  editor: Editor,
  clipboard: Pick<DataTransfer, "getData"> | null | undefined,
  resolveLink?: ConversationLinkResolver,
): boolean {
  if (codeBlockTypes.some((type) => editor.isActive(type))) return false;
  const plain = clipboard?.getData("text/plain") ?? "";
  const uri = uriListFirst(clipboard?.getData("text/uri-list"));
  const html = clipboard?.getData("text/html") ?? "";
  const source = plain || uri || "";
  if (!source && !html) return false;

  const trimmed = source.trim();
  const singleCandidate = uri ?? (!/\s/.test(trimmed) ? trimmed : undefined);
  const singleResolution =
    singleCandidate && resolveLink ? resolveLink(singleCandidate) : undefined;

  if (singleCandidate && singleResolution) {
    const { from, to } = editor.state.selection;
    const fallbackText =
      from < to
        ? editor.state.doc.textBetween(from, to, "\n", "\ufffc") ||
          singleCandidate
        : plain.trim() || singleCandidate;
    return dispatchSingleLink(
      editor,
      { from, to },
      singleResolution,
      fallbackText,
      true,
    );
  }

  if (!editor.state.selection.empty && singleCandidate) {
    if (/^[^:\s]+:\/\/\S+$/.test(source) && editor.isActive("link"))
      return false;
    if (/^https?:\/\/\S+$/i.test(source) && safeUrl(source)) {
      return editor.commands.setLink({ href: source });
    }
  }

  if (source && /^[^:\s]+:\/\/\S+$/.test(source) && editor.isActive("link"))
    return false;

  if (source) {
    const parsed = parseMarkdownFragment(source, editor.schema);
    if (parsed) {
      const pending: PendingEntry[] = [];
      const fragment = resolveLink
        ? transformFragment(
            parsed.fragment,
            editor.schema,
            resolveLink,
            pending,
          )
        : parsed.fragment;
      if (pending.length || !parsed.plainTextOnly) {
        dispatchSliceInsertion(editor, fragment, pending, { metaPaste: true });
        return true;
      }
    }
  }

  if (resolveLink && html) {
    const slice = parseHtmlConversationSlice(html, editor.schema, resolveLink);
    if (slice) {
      dispatchSliceInsertion(editor, slice.fragment, slice.pending, {
        metaPaste: true,
        openStart: slice.openStart,
        openEnd: slice.openEnd,
      });
      return true;
    }
  }

  return false;
}

export function dropConversationLink(
  editor: Editor,
  transfer: Pick<DataTransfer, "getData"> | null | undefined,
  position: number | undefined,
  resolveLink?: ConversationLinkResolver,
): boolean {
  if (!resolveLink || !transfer) return false;
  const dropPos = position ?? editor.state.selection.from;
  if (
    codeBlockTypes.includes(editor.state.doc.resolve(dropPos).parent.type.name)
  )
    return false;

  const uri = uriListFirst(transfer.getData("text/uri-list"));
  const plain = transfer.getData("text/plain") ?? "";
  const html = transfer.getData("text/html") ?? "";

  if (uri) {
    const resolved = resolveLink(uri);
    if (resolved) {
      return dispatchSingleLink(
        editor,
        { from: dropPos, to: dropPos },
        resolved,
        plain.trim() || uri,
      );
    }
  }

  if (plain) {
    const singlePlain = plain.trim();
    if (singlePlain && !/\s/.test(singlePlain)) {
      const resolved = resolveLink(singlePlain);
      if (resolved) {
        return dispatchSingleLink(
          editor,
          { from: dropPos, to: dropPos },
          resolved,
          singlePlain,
        );
      }
    }
    const parsed = parseMarkdownFragment(plain, editor.schema);
    if (parsed) {
      const pending: PendingEntry[] = [];
      const fragment = transformFragment(
        parsed.fragment,
        editor.schema,
        resolveLink,
        pending,
      );
      if (pending.length) {
        dispatchSliceInsertion(editor, fragment, pending, {
          range: { from: dropPos, to: dropPos },
        });
        return true;
      }
    }
  }

  if (html) {
    const slice = parseHtmlConversationSlice(html, editor.schema, resolveLink);
    if (slice) {
      dispatchSliceInsertion(editor, slice.fragment, slice.pending, {
        range: { from: dropPos, to: dropPos },
        openStart: slice.openStart,
        openEnd: slice.openEnd,
      });
      return true;
    }
  }

  return false;
}

export function applyConversationLink(
  editor: Editor,
  rawUrl: string,
  existingHref: string,
  resolveLink?: ConversationLinkResolver,
): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || !resolveLink) return false;
  const resolved = resolveLink(trimmed);
  if (!resolved) return false;
  if (
    existingHref &&
    trimmed === existingHref &&
    resolved.href === existingHref
  )
    return true;
  const range = existingHref
    ? linkMarkRange(editor.state, existingHref)
    : { from: editor.state.selection.from, to: editor.state.selection.to };
  const fallbackText =
    range.from < range.to
      ? editor.state.doc.textBetween(range.from, range.to, "\n", "\ufffc") ||
        trimmed
      : trimmed;
  return dispatchSingleLink(editor, range, resolved, fallbackText);
}
