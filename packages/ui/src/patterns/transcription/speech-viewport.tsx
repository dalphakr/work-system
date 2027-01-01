import { ArrowDown, ChevronDown, ChevronUp } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import "./speech-viewport.css";

export function TranscriptToggle({
  expanded,
  onToggle,
  ref,
}: {
  expanded: boolean;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const Icon = expanded ? ChevronDown : ChevronUp;
  const label = expanded ? "Collapse transcript" : "Expand transcript";
  return (
    <button
      ref={ref}
      type="button"
      className="ws-transcript-toggle"
      aria-label={label}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      <Icon size={20} aria-hidden />
    </button>
  );
}

// The scroll position belongs to the reader until they return to the end.
// Reflow, including a sheet becoming visible, can also dispatch a scroll.
function useSpeechScroll(children: ReactNode, compact: boolean) {
  const port = useRef<HTMLElement>(null);
  const previousEnd = useRef(0);
  const [edges, setEdges] = useState({ above: false, below: false });
  const sync = useCallback(
    (jump = false) => {
      const el = port.current;
      if (!el?.clientHeight) return;
      const end = Math.max(0, el.scrollHeight - el.clientHeight);
      // Check against the old bottom before adopting a new scroll extent.
      // The user can move the viewport before the scroll event is delivered.
      const following = previousEnd.current - el.scrollTop <= 1;
      previousEnd.current = end;
      if ((jump || following) && end - el.scrollTop > 1) el.scrollTop = end;
      const above = end > 1 && el.scrollTop > 1;
      const below = end > 1 && end - el.scrollTop > 1;
      setEdges((old) =>
        old.above === above && old.below === below ? old : { above, below },
      );
      if (!compact) return;
      const last = el.firstElementChild?.lastElementChild;
      const long =
        above &&
        !below &&
        last instanceof HTMLElement &&
        last.offsetHeight > el.clientHeight;
      el.toggleAttribute("data-last-long", long);
      if (long) {
        const line = Number.parseFloat(getComputedStyle(last).lineHeight);
        el.style.setProperty("--lead", `${el.clientHeight % line || 0}px`);
      }
    },
    [compact],
  );
  useLayoutEffect(() => {
    const el = port.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => sync());
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [sync]);
  // Apply new speech before paint, including corrections to an existing turn.
  useLayoutEffect(() => {
    sync();
  }, [children, sync]);
  function jump(keyboard: boolean) {
    if (keyboard) port.current?.focus({ preventScroll: true });
    sync(true);
  }
  return { port, ...edges, jump, onScroll: () => sync() };
}

export function SpeechViewport({
  children,
  preview,
  className,
}: {
  children: ReactNode;
  preview?: { expand: () => void; measure?: ReactNode };
  className?: string;
}) {
  const { port, above, below, jump, onScroll } = useSpeechScroll(
    children,
    !!preview,
  );
  const press = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className={preview ? "ws-speech-compact" : "ws-speech-expanded"}>
      {preview?.measure && (
        <div className="ws-speech-measure" inert aria-hidden>
          {preview.measure}
        </div>
      )}
      <section
        ref={port}
        className={className}
        data-slot="live-speech"
        data-scroll={preview ? "compact" : "expanded"}
        data-above={above || undefined}
        data-below={below || undefined}
        aria-label={preview ? "Recent speech" : "Transcript history"}
        tabIndex={above || below ? 0 : -1}
        onScroll={onScroll}
        onPointerDown={(event) => {
          if (preview) press.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerMove={(event) => {
          const start = press.current;
          if (
            start &&
            Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
          )
            press.current = null;
        }}
        onPointerCancel={() => {
          press.current = null;
        }}
        onClick={() => {
          if (press.current && !window.getSelection()?.toString())
            preview?.expand();
          press.current = null;
        }}
        onKeyDown={(event) => {
          if (
            preview &&
            event.key === "Enter" &&
            !event.nativeEvent.isComposing
          )
            preview.expand();
        }}
      >
        {children}
      </section>
      {below && (
        <button
          className="ws-speech-latest"
          type="button"
          aria-label="Jump to latest"
          onClick={(event) => {
            event.stopPropagation();
            jump(event.detail === 0);
          }}
        >
          <ArrowDown size={18} aria-hidden />
        </button>
      )}
    </div>
  );
}
