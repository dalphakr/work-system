import { useRef, useState } from "react";

const defaultWidth = 300;
const minWidth = 240;
const maxWidth = 480;
const step = 16;

export function sidebarWidth(width = defaultWidth, limit = maxWidth) {
  return Math.max(minWidth, Math.min(maxWidth, limit, Math.round(width)));
}

export function SidebarResize({
  width,
  limit,
  preferredWidth,
  readLimit,
  onResize,
}: {
  width: number;
  limit: number;
  preferredWidth?: number;
  readLimit: () => number;
  onResize: (width: number) => void;
}) {
  const start = useRef({ x: 0, width: 0 });
  const [dragging, setDragging] = useState(false);
  function resize(value: number, liveLimit = readLimit()) {
    const next = sidebarWidth(value, liveLimit);
    if (next !== sidebarWidth(preferredWidth, liveLimit)) onResize(next);
  }
  return (
    <hr
      tabIndex={0}
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={limit}
      aria-valuenow={width}
      className="ws-sidebar-resize"
      data-resizing={dragging || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        start.current = {
          x: event.clientX,
          width: sidebarWidth(preferredWidth, readLimit()),
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          resize(start.current.width + event.clientX - start.current.x);
      }}
      onLostPointerCapture={() => setDragging(false)}
      onKeyDown={(event) => {
        // The window can resize before React commits the new display bounds.
        const liveLimit = readLimit();
        const currentWidth = sidebarWidth(preferredWidth, liveLimit);
        let next: number;
        switch (event.key) {
          case "ArrowLeft":
            next = currentWidth - step;
            break;
          case "ArrowRight":
            next = currentWidth + step;
            break;
          case "Home":
            next = minWidth;
            break;
          case "End":
            next = liveLimit;
            break;
          default:
            return;
        }
        event.preventDefault();
        resize(next, liveLimit);
      }}
    />
  );
}
