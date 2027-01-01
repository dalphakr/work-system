import { useCallback, useEffect, useRef, useState } from "react";

export type DataDiffJump = {
  targetId: string;
  ready: (element: HTMLParagraphElement | null) => void | (() => void);
};

type Destination = { targetId: string; noteId?: string };

// Only a loaded RecordedDiff mounts the marker. The file patch above it may
// finish rendering later, after the first scroll hit the old end of the pane.
export function useDataDiffJump(inDiff: boolean) {
  const [target, setTarget] = useState<Destination>();
  const current = useRef<Destination>(undefined);
  function request(targetId: string, noteId?: string) {
    current.current = { targetId, noteId };
    setTarget(current.current);
  }
  const cancel = useCallback(() => {
    current.current = undefined;
    setTarget(undefined);
  }, []);
  useEffect(() => {
    if (!target) return;
    if (!inDiff) {
      cancel();
      return;
    }
    const events = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const event of events)
      window.addEventListener(event, cancel, { capture: true, passive: true });
    return () => {
      for (const event of events)
        window.removeEventListener(event, cancel, true);
    };
  }, [target, inDiff, cancel]);

  const ready = useCallback(
    (marker: HTMLParagraphElement | null) => {
      const pane = marker?.closest<HTMLElement>(
        '[data-slot="thread-screen-body"]',
      );
      if (!marker || !pane || !target) return;
      const list = marker.closest('[data-slot="reply-list"]') ?? pane;
      const files = list.querySelector('[data-slot="diff-section"]');
      const table = marker.nextElementSibling;
      let frame = 0;
      const align = () => {
        frame = 0;
        if (
          current.current !== target ||
          !marker.isConnected ||
          !pane.clientHeight
        )
          return;
        const top = pane.getBoundingClientRect().top + pane.clientTop;
        let start = marker.getBoundingClientRect().top;
        // Keep the table label when it fits. For a later row, include the
        // selected discussion and the changed row immediately above it.
        const note =
          target.noteId &&
          table?.querySelector<HTMLElement>(
            `[data-review-note="${target.noteId}"]`,
          );
        if (note) {
          const box = note.getBoundingClientRect();
          const row = note.closest("tr")?.previousElementSibling;
          const rowTop = row?.getBoundingClientRect().top ?? box.top;
          start = Math.max(
            start,
            Math.min(rowTop, box.bottom - pane.clientHeight),
          );
        }
        const next = Math.min(
          pane.scrollHeight - pane.clientHeight,
          pane.scrollTop + start - top,
        );
        if (Math.abs(next - pane.scrollTop) >= 1) pane.scrollTop = next;
      };
      const observer = new ResizeObserver(() => {
        if (!frame && marker.offsetHeight && pane.clientHeight)
          frame = requestAnimationFrame(align);
      });
      observer.observe(marker);
      observer.observe(pane);
      observer.observe(list);
      if (files) observer.observe(files);
      if (table) observer.observe(table);
      // Watch only the initial layout. Later refetches must not move the reader.
      const timer = window.setTimeout(cancel, 2000);
      return () => {
        window.clearTimeout(timer);
        observer.disconnect();
        cancelAnimationFrame(frame);
      };
    },
    [cancel, target],
  );
  return {
    request,
    jump: inDiff && target ? { targetId: target.targetId, ready } : undefined,
  };
}
