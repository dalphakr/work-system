import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const composerEditor = '[data-slot="composer"] [contenteditable="true"]';
// Threads whose detail should focus its composer when it opens (01 I-01).
const replyRequests = new Set<string>();

/** Asks the next detail of this thread to focus its composer when it opens. */
export function requestReplyFocus(threadId: string) {
  replyRequests.add(threadId);
  // A request the opened screen never takes doesn't focus a later visit.
  window.setTimeout(() => replyRequests.delete(threadId), 5000);
}

/**
 * Focuses the composer inside the container once a reply was requested for the
 * thread. The composer can appear after the thread loads, so this waits for it.
 */
export function useRequestedReplyFocus(
  threadId: string | undefined,
  container: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const element = container.current;
    if (!threadId || !element || !replyRequests.has(threadId)) return;
    const focus = () => {
      const editor = element.querySelector<HTMLElement>(composerEditor);
      if (!editor) return false;
      replyRequests.delete(threadId);
      editor.focus();
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  });
}

// Queue controls sit above the input. Expanding the editor during pointerdown
// would move the clicked row before pointerup and swallow its click.
const queueControls = '[data-slot="composer-prompt-queue"]';

export function useComposerFocus({
  deferPointerFocus = false,
}: {
  deferPointerFocus?: boolean;
} = {}) {
  const container = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const capturedFocus = useRef<Element | null>(null);
  const pointerDown = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const settle = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const active = document.activeElement;
      setFocused(
        !!active &&
          !active.closest(queueControls) &&
          (active === capturedFocus.current ||
            !!container.current?.contains(active)),
      );
    }, 0);
  }, []);

  useEffect(() => {
    const pressed = () => {
      pointerDown.current = true;
      window.clearTimeout(timer.current);
    };
    const released = () => {
      pointerDown.current = false;
      settle();
    };
    const blurred = () => {
      pointerDown.current = false;
      capturedFocus.current = null;
      window.clearTimeout(timer.current);
      setFocused(false);
    };
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("pointerup", released, true);
    document.addEventListener("pointercancel", released, true);
    window.addEventListener("blur", blurred);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("pointerup", released, true);
      document.removeEventListener("pointercancel", released, true);
      window.removeEventListener("blur", blurred);
    };
  }, [settle]);
  return {
    focused,
    container,
    onFocus: (target: EventTarget | null) => {
      // React focus capture includes this composer's portaled menus and dialogs.
      capturedFocus.current = target instanceof Element ? target : null;
      if (
        capturedFocus.current &&
        !capturedFocus.current.closest(queueControls) &&
        !(deferPointerFocus && pointerDown.current)
      )
        setFocused(true);
    },
    onBlur: (next: EventTarget | null) => {
      if (
        next instanceof Element &&
        container.current?.contains(next) &&
        !next.closest(queueControls)
      )
        return;
      // Wait for the destination's focus event, and keep the channel rows still
      // until a pointer click has finished.
      if (!pointerDown.current) settle();
    },
  };
}
