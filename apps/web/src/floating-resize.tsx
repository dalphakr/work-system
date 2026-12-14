import {
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export type FloatingRect = {
  right: number;
  bottom: number;
  width: number;
  height: number;
};

type Size = Pick<FloatingRect, "width" | "height">;
const initialRect: FloatingRect = {
  right: 0,
  bottom: 0,
  width: 480,
  height: 720,
};
const minimumSize = 320;
const keyboardStep = 16;
const edges = ["top", "right", "bottom", "left"] as const;
const handles = [
  ...edges,
  "top-left",
  "top-right",
  "bottom-right",
  "bottom-left",
] as const;
type Handle = (typeof handles)[number];

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(value, high));
}

function fit(rect: FloatingRect, bounds: Size): FloatingRect {
  const width = clamp(
    rect.width,
    Math.min(minimumSize, bounds.width),
    bounds.width,
  );
  const height = clamp(
    rect.height,
    Math.min(minimumSize, bounds.height),
    bounds.height,
  );
  return {
    right: clamp(rect.right, 0, bounds.width - width),
    bottom: clamp(rect.bottom, 0, bounds.height - height),
    width,
    height,
  };
}

/** Uses distance from the far edge so the default stays at the bottom right. */
function resizeAxis(
  offset: number,
  size: number,
  available: number,
  near: boolean,
  delta: number,
) {
  const maximum = near ? available - offset : offset + size;
  const width = clamp(
    size + (near ? -delta : delta),
    Math.min(minimumSize, maximum),
    maximum,
  );
  return { offset: near ? offset : maximum - width, size: width };
}

function resize(
  original: FloatingRect,
  bounds: Size,
  handle: Handle,
  dx: number,
  dy: number,
): FloatingRect {
  const visible = fit(original, bounds);
  const next = { ...original };
  if (handle.includes("left") || handle.includes("right")) {
    const horizontal = resizeAxis(
      visible.right,
      visible.width,
      bounds.width,
      handle.includes("left"),
      dx,
    );
    next.right = horizontal.offset;
    next.width = horizontal.size;
  }
  if (handle.includes("top") || handle.includes("bottom")) {
    const vertical = resizeAxis(
      visible.bottom,
      visible.height,
      bounds.height,
      handle.includes("top"),
      dy,
    );
    next.bottom = vertical.offset;
    next.height = vertical.size;
  }
  return next;
}

export function FloatingResize({
  preferred,
  remember,
  children,
}: {
  preferred?: FloatingRect;
  remember: (rect: FloatingRect) => void;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<Size>();
  const [rect, setRect] = useState(preferred ?? initialRect);
  const [active, setActive] = useState<Handle>();
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    rect: FloatingRect;
    lastX: number;
    lastY: number;
  } | null>(null);

  function readBounds() {
    const el = area.current;
    return el && { width: el.clientWidth, height: el.clientHeight };
  }

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    function update() {
      const size = readBounds();
      if (size?.width && size.height) setBounds(size);
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function save(next: FloatingRect) {
    setRect(next);
    remember(next);
  }

  function move(event: PointerEvent, handle: Handle) {
    const drag = pointer.current;
    const size = readBounds();
    if (!drag || drag.id !== event.pointerId || !size?.width || !size.height)
      return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (drag.lastX === dx && drag.lastY === dy) return;
    drag.lastX = dx;
    drag.lastY = dy;
    save(resize(drag.rect, size, handle, dx, dy));
  }

  const visible = bounds ? fit(rect, bounds) : rect;
  return (
    <div className="ws-floating-bounds" ref={area}>
      <div className="ws-floating-position" style={visible}>
        {children}
        {handles.map((handle) => {
          const props = {
            "data-floating-resize": handle,
            "data-resizing": active === handle || undefined,
            onPointerDown(event: PointerEvent<HTMLElement>) {
              if (event.button !== 0 || !event.isPrimary) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              pointer.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                rect,
                lastX: 0,
                lastY: 0,
              };
              setActive(handle);
            },
            onPointerMove: (event: PointerEvent<HTMLElement>) =>
              move(event, handle),
            onPointerUp: (event: PointerEvent<HTMLElement>) =>
              move(event, handle),
            onLostPointerCapture(event: PointerEvent<HTMLElement>) {
              if (pointer.current?.id !== event.pointerId) return;
              pointer.current = null;
              setActive(undefined);
            },
          };
          const edge = edges.find((edge) => edge === handle);
          if (!edge) return <div key={handle} {...props} aria-hidden="true" />;
          const vertical = edge === "left" || edge === "right";
          const dimension = vertical ? visible.width : visible.height;
          const span = vertical ? bounds?.width : bounds?.height;
          return (
            <hr
              key={handle}
              {...props}
              aria-label={`Resize floating tab from the ${edge}`}
              aria-orientation={vertical ? "vertical" : "horizontal"}
              aria-valuenow={dimension}
              aria-valuemin={Math.min(minimumSize, dimension)}
              aria-valuemax={span}
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                const size = readBounds();
                if (!size?.width || !size.height) return;
                const previous = vertical ? "ArrowLeft" : "ArrowUp";
                const following = vertical ? "ArrowRight" : "ArrowDown";
                if (event.key !== previous && event.key !== following) return;
                event.preventDefault();
                const delta =
                  event.key === previous ? -keyboardStep : keyboardStep;
                save(
                  resize(
                    rect,
                    size,
                    handle,
                    vertical ? delta : 0,
                    vertical ? 0 : delta,
                  ),
                );
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
