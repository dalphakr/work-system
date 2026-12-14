import { documentText } from "@work-system/markdown/quote-index";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { MessageCircle } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { connectHost } from "./bridge";
import {
  type ClientRectLike,
  type CommentGesture,
  type CommentSelection,
  type CommentTooltipPreview,
  commentTooltipPreview,
  type FileComment,
  fileComments,
  hitCommentsAt,
  locateComments,
  overlapRect,
} from "./comments";

const publicMark = "ws-file-comment";
const privateMark = "ws-private-file-comment";
const focusMark = "ws-file-comment-focus";
const threadMark = (id: string) => `ws-file-comment-id-${id}`;
type Hit = { comment: FileComment; range: Range };
type HoverTooltip = {
  key: string;
  preview: CommentTooltipPreview;
  rect: ClientRectLike;
};

function sameRange(left: Range, right: Range) {
  return (
    left.compareBoundaryPoints(Range.START_TO_START, right) === 0 &&
    left.compareBoundaryPoints(Range.END_TO_END, right) === 0
  );
}

export interface MarkdownCommentHandle {
  refresh(): void;
  clear(): void;
  compose(): void;
  selection(): CommentSelection | null;
  revealPending(): void;
  openAt(event: MouseEvent, gesture: CommentGesture): boolean;
}

export function MarkdownCommentSurface({
  enabled,
  host,
  jump,
  source,
  canCompose,
  hideFloatingButton = false,
  ref,
  children,
}: {
  enabled: boolean;
  host: ReturnType<typeof connectHost>;
  jump: { threadId?: string };
  source: string;
  canCompose: boolean;
  hideFloatingButton?: boolean;
  ref: Ref<MarkdownCommentHandle>;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const current = useRef<{
    handle: MarkdownCommentHandle;
    compose(): void;
    reindex(): void;
    open(threadId: string, gesture: CommentGesture, x: number, y: number): void;
  }>(undefined);
  const latest = useRef({ source, canCompose });
  const [selectionPoint, setSelectionPoint] = useState<{
    x: number;
    y: number;
  }>();
  const [hover, setHover] = useState<HoverTooltip | null>(null);
  const [links, setLinks] = useState<readonly Hit[]>([]);
  const [problem, setProblem] = useState("");

  useImperativeHandle(
    ref,
    () => ({
      refresh: () => current.current?.handle.refresh(),
      clear: () => current.current?.handle.clear(),
      compose: () => current.current?.compose(),
      selection: () => current.current?.handle.selection() ?? null,
      revealPending: () => current.current?.handle.revealPending(),
      openAt: (event, gesture) =>
        current.current?.handle.openAt(event, gesture) ?? false,
    }),
    [],
  );

  useLayoutEffect(() => {
    if (!enabled) {
      setLinks([]);
      setSelectionPoint(undefined);
      setHover(null);
      setProblem("");
      return;
    }
    const element = root.current;
    if (!element) return;
    const paint = typeof Highlight !== "undefined" ? CSS.highlights : undefined;
    const owner = element.ownerDocument;
    const view = owner.defaultView;
    let index = documentText(element, latest.current.source);
    let comments: readonly FileComment[] | null = null;
    let hits: Hit[] = [];
    let focused: Hit | undefined;
    let hoverKey: string | null = null;
    let selectionBeforeRefresh:
      | { range: Range; threadIds: Set<string> }
      | undefined;
    let flash: ReturnType<typeof setTimeout> | undefined;
    let mounted = true;
    const session = fileComments(host, (rows, reason) => {
      if (!mounted) return;
      if (reason === "unavailable") jump.threadId = undefined;
      if (!rows) {
        // While the list is loading, remember only a selection on an existing quote.
        if (comments) {
          const range = selectedRange()?.range;
          const matching = range
            ? hits.filter((hit) => sameRange(hit.range, range))
            : [];
          selectionBeforeRefresh =
            range && matching.length
              ? {
                  range: range.cloneRange(),
                  threadIds: new Set(matching.map((hit) => hit.comment.id)),
                }
              : undefined;
        }
        clearFocus();
        clearHover();
        setSelectionPoint(undefined);
        setProblem("");
      } else if (selectionBeforeRefresh) {
        const previous = selectionBeforeRefresh;
        selectionBeforeRefresh = undefined;
        const selection = owner.getSelection();
        if (
          selection?.rangeCount &&
          !selection.isCollapsed &&
          sameRange(previous.range, selection.getRangeAt(0)) &&
          !rows.some((row) => previous.threadIds.has(row.id))
        )
          selection.removeAllRanges();
      }
      comments = rows;
      reindex();
    });

    function clearFocus() {
      clearTimeout(flash);
      focused = undefined;
      paint?.delete(focusMark);
    }

    function clearHover() {
      if (hoverKey === null) return;
      hoverKey = null;
      setHover(null);
    }

    function hitsAt(target: EventTarget | null, x: number, y: number) {
      if (
        !(target instanceof Element) ||
        !element?.contains(target) ||
        !target.closest(".tiptap, .work-markdown-body")
      )
        return [];
      return hitCommentsAt(hits, x, y);
    }

    function hoverAt(event: PointerEvent) {
      if (
        event.pointerType === "touch" ||
        event.buttons !== 0 ||
        owner.getSelection()?.isCollapsed === false ||
        !comments ||
        !hits.length
      ) {
        clearHover();
        return;
      }
      const matched = hitsAt(event.target, event.clientX, event.clientY);
      if (!matched.length) {
        clearHover();
        return;
      }
      const preview = commentTooltipPreview(
        matched.map(({ hit }) => hit.comment),
      );
      if (!preview) {
        clearHover();
        return;
      }
      const rect = overlapRect(matched.map(({ rect }) => rect));
      const nextKey = [
        matched.map(({ hit }) => hit.comment.id).join(","),
        preview.author,
        preview.firstLine ?? "",
        Math.round(rect.left),
        Math.round(rect.top),
        Math.round(rect.right),
        Math.round(rect.bottom),
      ].join("\0");
      if (nextKey === hoverKey) return;
      hoverKey = nextKey;
      setHover({ key: nextKey, preview, rect });
    }

    function onSelectionChange() {
      if (owner.getSelection()?.isCollapsed === false) clearHover();
      select();
    }

    function onScroll() {
      clearHover();
      select();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") clearHover();
    }

    function selectedRange() {
      const selection = owner.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
      if (!comments || !latest.current.canCompose || !range || range.collapsed)
        return undefined;
      const text = index.selection(range);
      return text
        ? { range, selection: { anchor: { text }, quote: text.quote } }
        : undefined;
    }

    function select() {
      const result = selectedRange();
      const rect = result?.range.getBoundingClientRect();
      setSelectionPoint(rect ? { x: rect.left, y: rect.top } : undefined);
    }

    function reveal(threadId: string) {
      const hit = hits.find(({ comment }) => comment.id === threadId);
      if (!hit) return;
      hit.range.startContainer.parentElement?.scrollIntoView({
        block: "center",
      });
      if (!paint) return;
      const mark = new Highlight(hit.range);
      mark.priority = 2;
      focused = hit;
      paint.set(focusMark, mark);
      clearTimeout(flash);
      flash = setTimeout(clearFocus, 1600);
    }

    function revealPending() {
      if (
        !jump.threadId ||
        !comments ||
        !element?.querySelector(".tiptap, .work-markdown-body")
      )
        return;
      const id = jump.threadId;
      jump.threadId = undefined;
      reveal(id);
    }

    function reindex() {
      if (!element) return;
      clearHover();
      for (const { comment } of hits) paint?.delete(threadMark(comment.id));
      index = documentText(element, latest.current.source);
      const ready = element.querySelector(".tiptap, .work-markdown-body");
      const { located, outdated } = locateComments(comments ?? [], index.index);
      hits = located.flatMap(({ comment, span }) => {
        const range = index.range(span);
        return range ? [{ comment, range }] : [];
      });
      if (
        focused &&
        !hits.some(
          (hit) =>
            hit.comment.id === focused?.comment.id &&
            sameRange(hit.range, focused.range),
        )
      )
        clearFocus();
      if (paint) {
        const visible = new Highlight();
        const privateOnly = new Highlight();
        visible.priority = 1;
        for (const { comment, range } of hits) {
          (comment.isPrivate ? privateOnly : visible).add(range);
          paint.set(threadMark(comment.id), new Highlight(range));
        }
        paint.set(publicMark, visible);
        paint.set(privateMark, privateOnly);
      }
      setLinks(hits);
      if (comments && ready) {
        session.report(outdated);
        revealPending();
      }
      select();
    }

    current.current = {
      handle: {
        refresh() {
          void session.refresh();
        },
        clear() {
          jump.threadId = undefined;
          session.clear();
        },
        compose: () => current.current?.compose(),
        selection: () => selectedRange()?.selection ?? null,
        revealPending,
        openAt(event, gesture) {
          if (owner.getSelection()?.isCollapsed === false) return false;
          const { clientX: x, clientY: y } = event;
          const hitIds = hitsAt(event.target, x, y).map(
            ({ hit }) => hit.comment.id,
          );
          if (!hitIds.length) return false;
          clearHover();
          session.open(hitIds, gesture, x, y);
          return true;
        },
      },
      reindex,
      compose() {
        const result = selectedRange();
        if (!result) return;
        setProblem("");
        void session
          .compose(result.selection)
          .then(() => {
            if (mounted) setSelectionPoint(undefined);
          })
          .catch(() => {
            if (mounted && comments)
              setProblem("Couldn't start a file comment.");
          });
      },
      open(threadId, gesture, x, y) {
        if (hits.some(({ comment }) => comment.id === threadId))
          session.open([threadId], gesture, x, y);
      },
    };
    const observer = new MutationObserver(reindex);
    observer.observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    element.addEventListener("pointermove", hoverAt);
    element.addEventListener("pointerleave", clearHover);
    element.addEventListener("pointercancel", clearHover);
    element.addEventListener("pointerdown", clearHover);
    owner.addEventListener("selectionchange", onSelectionChange);
    owner.addEventListener("scroll", onScroll, true);
    owner.addEventListener("keydown", onKeyDown);
    view?.addEventListener("blur", clearHover);
    view?.addEventListener("resize", clearHover);
    void session.refresh();
    return () => {
      clearHover();
      mounted = false;
      jump.threadId = undefined;
      current.current = undefined;
      session.dispose();
      clearTimeout(flash);
      observer.disconnect();
      element.removeEventListener("pointermove", hoverAt);
      element.removeEventListener("pointerleave", clearHover);
      element.removeEventListener("pointercancel", clearHover);
      element.removeEventListener("pointerdown", clearHover);
      owner.removeEventListener("selectionchange", onSelectionChange);
      owner.removeEventListener("scroll", onScroll, true);
      owner.removeEventListener("keydown", onKeyDown);
      view?.removeEventListener("blur", clearHover);
      view?.removeEventListener("resize", clearHover);
      paint?.delete(publicMark);
      paint?.delete(privateMark);
      paint?.delete(focusMark);
      for (const { comment } of hits) paint?.delete(threadMark(comment.id));
    };
  }, [enabled, host, jump]);

  useLayoutEffect(() => {
    latest.current = { source, canCompose };
    if (!canCompose) setSelectionPoint(undefined);
    current.current?.reindex();
  }, [source, canCompose]);

  return (
    <>
      <div ref={root}>{children}</div>
      {hover && (
        <TooltipProvider delay={0}>
          <Tooltip key={hover.key} open>
            <TooltipTrigger
              tabIndex={-1}
              render={
                <span
                  aria-hidden="true"
                  className="pointer-events-none fixed"
                  style={{
                    left: hover.rect.left,
                    top: hover.rect.top,
                    width: Math.max(1, hover.rect.right - hover.rect.left),
                    height: Math.max(1, hover.rect.bottom - hover.rect.top),
                  }}
                />
              }
            />
            <TooltipContent
              side="top"
              data-work-system-comment-tooltip=""
              className="pointer-events-none max-w-[min(20rem,calc(100vw-1rem))] flex-col items-start gap-0.5 text-left"
            >
              {(hover.preview.baseAuthor ||
                hover.preview.additionalCount > 0) && (
                <span className="flex max-w-full items-baseline font-medium">
                  {hover.preview.baseAuthor && (
                    <span className="min-w-0 truncate">
                      {hover.preview.baseAuthor}
                    </span>
                  )}
                  {hover.preview.additionalCount > 0 && (
                    <span className="shrink-0 whitespace-pre">
                      {hover.preview.baseAuthor
                        ? ` +${hover.preview.additionalCount}`
                        : `+${hover.preview.additionalCount}`}
                    </span>
                  )}
                </span>
              )}
              {hover.preview.firstLine !== null && (
                <span className="line-clamp-1 max-w-full wrap-break-word">
                  {hover.preview.firstLine}
                </span>
              )}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      {selectionPoint && canCompose && !hideFloatingButton && (
        // Above the hover tooltips (z-50) of the chips it covers. The wrapper
        // owns the offset because the pressed Button sets its own translate,
        // which would drop it off the pointer before the click lands.
        <div
          className="fixed z-60 -translate-y-full"
          style={{ left: selectionPoint.x, top: selectionPoint.y }}
        >
          <Button
            data-work-system-comment-compose=""
            size="sm"
            variant="outline"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => current.current?.compose()}
          >
            <MessageCircle />
            Comment
          </Button>
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
      {links.map(({ comment }) => (
        <Button
          key={comment.id}
          size="sm"
          variant="ghost"
          className="sr-only focus:not-sr-only"
          data-work-system-comment-ids={JSON.stringify([comment.id])}
          onClick={(event) => {
            if (event.detail === 0) {
              const rect = event.currentTarget.getBoundingClientRect();
              current.current?.open(
                comment.id,
                "keyboard",
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              );
            } else {
              current.current?.open(
                comment.id,
                event.metaKey || event.ctrlKey ? "modifierClick" : "click",
                event.clientX,
                event.clientY,
              );
            }
          }}
        >
          Open file comment: {comment.firstLine}
        </Button>
      ))}
    </>
  );
}
