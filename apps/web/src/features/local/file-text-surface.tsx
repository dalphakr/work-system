import { useQuery } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import type {
  FileAddress,
  TextAnchor,
} from "@work-system/protocol/file-comments";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { MessageSquare } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { callCommand } from "../../api";
import type { Navigate, Session } from "../../feature";
import { createUuid } from "../../uuid";
import { threadFirstLine } from "../conversations/conversation-link-resolver";
import { usePeople } from "../conversations/data";
import { postAuthor } from "../conversations/post-author";
import { useCodeFilePosition } from "./code-file-position";
import { codeDocument, selectedRange } from "./code-quote";
import { fileCommentDraftKey } from "./file-comment-draft";
import {
  addressKey,
  publishSurface,
  rememberQuote,
  useFileComments,
} from "./file-comment-state";
import { documentText } from "./quote-index";

function CommentChoice({
  session,
  threadId,
}: {
  session: Session;
  threadId: string;
}) {
  const people = usePeople({ session, command: callCommand });
  const thread = useQuery({
    queryKey: [
      "file-comment-choice",
      session.workspace.id,
      session.member.id,
      threadId,
    ],
    queryFn: ({ signal }) =>
      callCommand(conversationCommands.getThread, { threadId }, signal),
    gcTime: 0,
    retry: false,
  });
  if (!thread.isSuccess)
    return thread.isError ? "File comment" : "Loading comment…";
  const row = thread.data.thread;
  const firstLine = threadFirstLine(row);
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-medium">
        {postAuthor(row, people.data?.members, session.member).name}
      </span>
      <span
        className="truncate text-xs text-muted-foreground"
        title={firstLine}
      >
        {firstLine}
      </span>
    </span>
  );
}

function highlightStyle(
  layer: string,
  fill = "color-mix(in srgb, var(--badge-amber) 15%, var(--tint-layer))",
) {
  return `::highlight(${layer}){background-color:${fill};text-decoration:none}::highlight(${layer}private){background-color:${fill};text-decoration:underline dotted}::highlight(${layer}focus){background-color:var(--secondary);text-decoration:underline}`;
}

export function FileTextSurface({
  file,
  workingCopy,
  pinned,
  defaultBranch,
  source,
  session,
  canWrite,
  navigate,
  jump,
  line,
  codePosition,
  children,
}: {
  file: FileAddress;
  workingCopy: boolean;
  pinned: boolean;
  defaultBranch: string;
  source: string;
  session: Session;
  canWrite: boolean;
  navigate: Navigate;
  jump?: string;
  line?: number;
  codePosition?: { revision: string; focused: boolean };
  children: ReactNode;
}) {
  const key = addressKey(session, file),
    comments = useFileComments(session, file, workingCopy);
  const root = useRef<HTMLDivElement>(null),
    [anchor, setAnchor] = useState<TextAnchor | null>(null),
    [point, place] = useState<{ left: number; top: number } | null>(null),
    [hits, setHits] = useState<{
      scope: string;
      ids: Set<string>;
      left: number;
      top: number;
    } | null>(null);
  useCodeFilePosition(
    root,
    source,
    codePosition?.revision,
    codePosition?.focused ?? false,
  );
  const [layer] = useState(() => `wsquote${createUuid().replaceAll("-", "")}`),
    lastJump = useRef<string | null>(null);
  const anchors = comments.error ? undefined : comments.data?.anchors;
  const canComment =
    canWrite && !comments.error && comments.data?.canPost === true;
  const choices =
    hits?.scope === key
      ? anchors?.filter((a) => hits.ids.has(a.threadId))
      : undefined;
  useEffect(() => {
    const host = root.current;
    if (!host || !line || jump) return;
    const requestedLine = line;
    const observer = new MutationObserver(revealLine);
    function revealLine() {
      if (!host) return;
      const shadow = host.querySelector("diffs-container")?.shadowRoot;
      const target =
        shadow?.querySelector(`[data-line="${line}"]`) ??
        (host.querySelector(".tiptap, .work-markdown-body")
          ? documentText(host, source).elementAtLine(requestedLine)
          : undefined);
      if (target) {
        target.scrollIntoView({ block: "center" });
        observer.disconnect();
      } else if (shadow)
        observer.observe(shadow, { childList: true, subtree: true });
    }
    observer.observe(host, { childList: true, subtree: true });
    revealLine();
    return () => observer.disconnect();
  }, [line, jump, source]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const id = Symbol(),
      ranges = new Map<string, Range>();
    let shadow: ShadowRoot | null = null;
    let code: ReturnType<typeof codeDocument> | undefined;
    let current: Pick<
      ReturnType<typeof documentText>,
      "index" | "range" | "selection"
    >;
    const shadowStyle = document.createElement("style");
    // FileTabBody always paints Pierre Light on white, so use the light badge mix.
    shadowStyle.textContent = highlightStyle(
      layer,
      "color-mix(in srgb, #d97706 15%, white)",
    );
    const changes = { subtree: true, childList: true, characterData: true };
    const watch = new MutationObserver(refresh);
    watch.observe(el, changes);
    let flashTimer: ReturnType<typeof setTimeout>;
    function reveal(id: string) {
      const r = ranges.get(id);
      if (!r || !el?.getClientRects().length) return false;
      r.startContainer.parentElement?.scrollIntoView({ block: "center" });
      if (typeof Highlight !== "undefined") {
        const flash = new Highlight(r);
        flash.priority = 2;
        CSS.highlights.set(`${layer}focus`, flash);
        clearTimeout(flashTimer);
        flashTimer = setTimeout(
          () => CSS.highlights.delete(`${layer}focus`),
          1600,
        );
      }
      return true;
    }
    function jumpRequest(e: Event) {
      if (
        e instanceof CustomEvent &&
        !e.defaultPrevented &&
        e.detail?.scope === key &&
        reveal(e.detail.threadId)
      )
        e.preventDefault();
    }
    function refresh() {
      if (!el) return;
      const next =
        el.querySelector('[data-slot="file-code"] diffs-container')
          ?.shadowRoot ?? null;
      if (next !== shadow) {
        watch.disconnect();
        watch.observe(el, changes);
        shadowStyle.remove();
        shadow = next;
        code = shadow ? codeDocument(shadow, source) : undefined;
        if (shadow) {
          shadow.append(shadowStyle);
          watch.observe(shadow, changes);
        }
      }
      current = code ?? documentText(el, source);
      publishSurface(key, id, current.index);
      ranges.clear();
      for (const a of anchors ?? []) {
        if (!("quote" in a.anchor)) continue;
        const span = current.index.find(a.anchor);
        const range = span ? current.range(span) : null;
        if (range) ranges.set(a.threadId, range);
      }
      if (typeof Highlight !== "undefined") {
        const visible = new Highlight(),
          privateOnly = new Highlight();
        for (const a of anchors ?? []) {
          const r = ranges.get(a.threadId);
          if (r) (a.isPrivate ? privateOnly : visible).add(r);
        }
        visible.priority = 1;
        privateOnly.priority = 0;
        CSS.highlights.set(layer, visible);
        CSS.highlights.set(`${layer}private`, privateOnly);
      }
      if (jump && lastJump.current !== jump && reveal(jump))
        lastJump.current = jump;
    }
    function select() {
      const range = canComment ? selectedRange(shadow) : null;
      const quote = range ? current.selection(range) : null;
      setAnchor(quote);
      if (!range || !quote || !el) return place(null);
      const end = Array.from(range.getClientRects()).at(-1);
      const box = el.getBoundingClientRect();
      if (
        !end ||
        end.right < box.left ||
        end.right > box.right ||
        end.bottom < box.top ||
        end.top > box.bottom
      )
        return place(null);
      place({
        left: Math.max(box.left, Math.min(end.right, box.right - 116)),
        top:
          end.bottom + 40 < box.bottom
            ? end.bottom + 4
            : Math.max(box.top, end.top - 36),
      });
    }
    function click(e: MouseEvent) {
      if (!window.getSelection()?.isCollapsed) return;
      const ids = [...ranges]
        .filter(([, r]) =>
          [...r.getClientRects()].some(
            (b) =>
              e.clientX >= b.left &&
              e.clientX <= b.right &&
              e.clientY >= b.top &&
              e.clientY <= b.bottom,
          ),
        )
        .map(([id]) => id);
      setHits(
        ids.length > 1
          ? { scope: key, ids: new Set(ids), left: e.clientX, top: e.clientY }
          : null,
      );
      if (ids.length === 1)
        navigate(
          { kind: "thread", id: ids[0], title: "File comment" },
          { element: "thread" },
        );
    }
    refresh();
    select();
    window.addEventListener("work-system:file-quote", jumpRequest);
    document.addEventListener("selectionchange", select);
    el.addEventListener("click", click);
    el.addEventListener("scroll", select, true);
    window.addEventListener("resize", select);
    return () => {
      clearTimeout(flashTimer);
      window.removeEventListener("work-system:file-quote", jumpRequest);
      watch.disconnect();
      shadowStyle.remove();
      document.removeEventListener("selectionchange", select);
      el.removeEventListener("click", click);
      el.removeEventListener("scroll", select, true);
      window.removeEventListener("resize", select);
      publishSurface(key, id, null);
      if (typeof Highlight !== "undefined") {
        CSS.highlights.delete(layer);
        CSS.highlights.delete(`${layer}private`);
        CSS.highlights.delete(`${layer}focus`);
      }
    };
  }, [source, key, anchors, canComment, jump, layer, navigate]);
  return (
    <>
      <style>{highlightStyle(layer)}</style>
      <div ref={root} className="flex min-h-0 flex-1 flex-col">
        {children}
      </div>
      {canComment && anchor && point && !choices?.length && (
        <Button
          className="fixed z-40"
          style={point}
          variant="outline"
          size="sm"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            const source = workingCopy
              ? comments.localDraftSource
              : { defaultBranch };
            const quoteKey = rememberQuote(
              key,
              anchor,
              !pinned && comments.address && source
                ? fileCommentDraftKey(session, file, comments.address, source)
                : undefined,
            );
            navigate(
              {
                kind: "fileComments",
                id: JSON.stringify({
                  ...file,
                  quoteKey,
                  workingCopy,
                  ...(pinned && { pinned }),
                }),
                title: "Comments",
              },
              { target: "drawer" },
            );
            setAnchor(null);
          }}
        >
          <MessageSquare />
          Comment
        </Button>
      )}
      {hits && choices && choices.length > 1 && (
        <DropdownMenu
          open
          onOpenChange={(open) => {
            if (!open) setHits(null);
          }}
        >
          <DropdownMenuTrigger
            aria-label="Comments on selection"
            tabIndex={-1}
            className="pointer-events-none fixed size-px opacity-0"
            style={{ top: hits.top, left: hits.left }}
          />
          <DropdownMenuContent
            align="start"
            className="w-64"
            aria-label="Comments on selection"
          >
            {choices.map(({ threadId }) => (
              <DropdownMenuItem
                key={threadId}
                onClick={() => {
                  setHits(null);
                  navigate(
                    { kind: "thread", id: threadId, title: "File comment" },
                    { element: "thread" },
                  );
                }}
              >
                <CommentChoice threadId={threadId} session={session} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
