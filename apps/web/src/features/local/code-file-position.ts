import {
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import { z } from "zod";
import { FrameNavigation } from "../../location-link";
import { codeDocument, selectedRange } from "./code-quote";

const codePosition = z.object({
  kind: z.literal("code-file-position"),
  top: z.number().nonnegative(),
  left: z.number().nonnegative(),
  selection: z
    .object({
      revision: z.string(),
      start: z.int().nonnegative(),
      end: z.int().positive(),
      backward: z.boolean(),
    })
    .nullable(),
});
type Position = z.infer<typeof codePosition>;
export function useCodeFilePosition(
  root: RefObject<HTMLDivElement | null>,
  source: string,
  revision: string | undefined,
  focused: boolean,
) {
  const store = useContext(FrameNavigation)?.fileWidgetState;
  const latest = useRef<Position | undefined>(undefined);
  const refresh = useRef<(() => void) | undefined>(undefined);
  const readPosition = useEffectEvent(
    () => latest.current ?? codePosition.safeParse(store?.state).data,
  );
  const savePosition = useEffectEvent(
    (state: Position, signal: AbortSignal) => {
      store?.setState(state, signal);
    },
  );
  const isFocused = useEffectEvent(() => focused);

  useEffect(() => {
    const host = root.current;
    if (!host || revision === undefined) return;
    const currentRevision = revision;
    const lifetime = new AbortController();
    const listenerOptions = { signal: lifetime.signal };
    let vertical: HTMLElement | null = null;
    let horizontal: HTMLElement | null = null;
    let shadow: ShadowRoot | null = null;
    let code: ReturnType<typeof codeDocument> | null = null;
    let restorePending = false;
    let frame = 0;
    let timer = 0;

    function flush() {
      window.clearTimeout(timer);
      timer = 0;
      if (latest.current) savePosition(latest.current, lifetime.signal);
    }
    function remember(selection?: Position["selection"]) {
      if (!vertical?.getClientRects().length || !horizontal || restorePending)
        return;
      latest.current = {
        kind: "code-file-position",
        top: vertical.scrollTop,
        left: horizontal.scrollLeft,
        selection:
          selection === undefined
            ? (readPosition()?.selection ?? null)
            : selection,
      };
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, 100);
    }
    function scroll() {
      remember();
    }
    function select(clear: boolean) {
      if (!code || !shadow || !isFocused() || restorePending) return;
      const range = selectedRange(shadow);
      const span = range && code.offsets(range);
      if (span)
        remember({
          ...span,
          revision: currentRevision,
          backward: window.getSelection()?.direction === "backward",
        });
      else if (clear) remember(null);
    }
    function selectionChange() {
      // Clicking another tab collapses the browser selection outside this file.
      select(false);
    }
    function pointerEnd(e: PointerEvent) {
      if (e.button === 0 && shadow && e.composedPath().includes(shadow))
        select(true);
    }
    function restore() {
      frame = 0;
      if (!restorePending || !vertical?.getClientRects().length || !horizontal)
        return;
      restorePending = false;
      const saved = readPosition();
      if (!saved) return;
      const selection = window.getSelection();
      const span = saved.selection;
      const range =
        span?.revision === currentRevision &&
        span.start < span.end &&
        span.end <= source.length
          ? code?.range(span)
          : null;
      if (selection && span && range && isFocused()) {
        const start = [range.startContainer, range.startOffset] as const;
        const end = [range.endContainer, range.endOffset] as const;
        selection.setBaseAndExtent(
          ...(span.backward ? end : start),
          ...(span.backward ? start : end),
        );
      } else if (selection && span && span.revision !== currentRevision) {
        const previous = shadow && selectedRange(shadow);
        if (previous && code?.offsets(previous)) selection.removeAllRanges();
      }
      vertical.scrollTop = saved.top;
      horizontal.scrollLeft = saved.left;
    }

    function update() {
      const nextVertical =
        host?.querySelector<HTMLElement>('[data-slot="file-code"]') ?? null;
      const nextShadow =
        nextVertical?.querySelector("diffs-container")?.shadowRoot ?? null;
      const nextHorizontal =
        nextShadow?.querySelector<HTMLElement>("[data-code]") ?? null;
      if (nextVertical !== vertical) {
        vertical?.removeEventListener("scroll", scroll);
        vertical = nextVertical;
        vertical?.addEventListener("scroll", scroll, listenerOptions);
      }
      if (nextShadow !== shadow) {
        shadow = nextShadow;
        code = shadow ? codeDocument(shadow, source) : null;
        observer.disconnect();
        if (host) observer.observe(host, { childList: true, subtree: true });
        if (shadow)
          observer.observe(shadow, { childList: true, subtree: true });
      }
      if (nextHorizontal !== horizontal) {
        horizontal?.removeEventListener("scroll", scroll);
        horizontal = nextHorizontal;
        horizontal?.addEventListener("scroll", scroll, listenerOptions);
      }
      if (restorePending && !frame)
        frame = window.requestAnimationFrame(restore);
    }
    const observer = new MutationObserver(update);
    observer.observe(host, { childList: true, subtree: true });
    refresh.current = () => {
      if (!isFocused()) {
        if (timer) flush();
        const range = shadow && selectedRange(shadow);
        if (range && code?.offsets(range))
          window.getSelection()?.removeAllRanges();
        return;
      }
      restorePending = true;
      update();
    };
    document.addEventListener(
      "selectionchange",
      selectionChange,
      listenerOptions,
    );
    host.addEventListener("pointerup", pointerEnd, listenerOptions);
    refresh.current();
    return () => {
      if (timer) flush();
      lifetime.abort();
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      refresh.current = undefined;
    };
  }, [revision, root, source]);

  useEffect(() => refresh.current?.(), [focused]);
}
