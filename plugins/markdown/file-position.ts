import { z } from "zod";

const offset = z.number().int().nonnegative().max(0x7fffffff);
const selection = z.strictObject({ anchor: offset, head: offset });
const position = z.strictObject({
  markdown: z.literal(1),
  top: offset,
  selection: selection.optional(),
});
type Position = z.output<typeof position>;
type Host = {
  widgetState: unknown;
  setWidgetState(value: Position): Promise<void>;
};

// PB-08 scopes the value to one installation and history entry. Never send
// document text, a file name, or selected text to the navigation history.
export function filePosition(host: Host | undefined, restore: boolean) {
  if (!host || typeof host.setWidgetState !== "function") return;
  const saved = restore ? position.safeParse(host.widgetState).data : undefined;
  let top = saved?.top ?? 0;
  let range = saved?.selection;
  let closed = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let detach: (() => void) | undefined;
  function flush() {
    if (closed || pending === undefined || !host) return;
    clearTimeout(pending);
    pending = undefined;
    void host
      .setWidgetState({ markdown: 1, top, ...(range && { selection: range }) })
      .catch(() => {});
  }
  function changed() {
    if (!closed) pending ??= setTimeout(flush, 80);
  }
  return {
    selection: {
      read: () => range,
      save(next: z.output<typeof selection> | undefined) {
        if (
          closed ||
          (next?.anchor === range?.anchor && next?.head === range?.head)
        )
          return;
        range = next && { anchor: next.anchor, head: next.head };
        changed();
      },
    },
    attach(main: HTMLElement) {
      const view = main.ownerDocument.defaultView;
      if (!view || closed) return;
      let restoring = top > 0;
      const stop = () => {
        restoring = false;
        observer.disconnect();
      };
      const restoreScroll = () => {
        if (!restoring || !view.innerHeight) return;
        view.scrollTo(0, top);
        if (Math.abs(view.scrollY - top) < 1) stop();
      };
      const observer = new ResizeObserver(restoreScroll);
      if (restoring) {
        observer.observe(main);
        restoreScroll();
      }
      const scroll = () => {
        if (restoring || !view.innerHeight) return;
        const next = Math.max(0, Math.round(view.scrollY));
        if (top === next) return;
        top = next;
        changed();
      };
      const events = ["wheel", "keydown", "pointerdown", "touchstart"];
      for (const event of events) view.addEventListener(event, stop, true);
      view.addEventListener("scroll", scroll);
      view.addEventListener("blur", flush);
      view.addEventListener("pagehide", flush);
      detach = () => {
        stop();
        for (const event of events) view.removeEventListener(event, stop, true);
        view.removeEventListener("scroll", scroll);
        view.removeEventListener("blur", flush);
        view.removeEventListener("pagehide", flush);
      };
      return detach;
    },
    flush,
    dispose() {
      closed = true;
      clearTimeout(pending);
      detach?.();
    },
  };
}

export function currentFilePosition(restore: boolean) {
  const frame: Window & { openai?: Host } = window;
  return filePosition(frame.openai, restore);
}
