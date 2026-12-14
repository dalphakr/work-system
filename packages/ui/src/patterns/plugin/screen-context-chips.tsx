import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import { XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

/** The screen Context of one open plugin view (AG-05). */
export type ScreenContext = {
  id: string;
  plugin: PluginIdentity;
  /** The first line of `content`. Without it the chip shows the display name. */
  text?: string;
};

export type ScreenContextChipsProps = {
  contexts: readonly ScreenContext[];
  /** The chip's x: leaves this view's Context out (AG-05). */
  onRemove?: (id: string) => void;
};

/** Room for the +{n} button when some chips don't fit. */
const moreButtonWidth = 40;
const chipGap = 4;

/**
 * The screen Context chips above the composer's tools, shown only in Write
 * with AI (07 화면 Context 칩). Chips that don't fit fold into +{n}.
 */
export function ScreenContextChips({
  contexts,
  onRemove,
}: ScreenContextChipsProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(contexts.length);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (row === null || measure === null) return;
    const update = () => {
      const widths = [...measure.children].map(
        (chip) => chip.getBoundingClientRect().width,
      );
      const total = widths.reduce((sum, width) => sum + width + chipGap, 0);
      const room =
        total <= row.clientWidth
          ? row.clientWidth
          : row.clientWidth - moreButtonWidth;
      let used = 0;
      let count = 0;
      for (const width of widths) {
        if (used + width > room) break;
        used += width + chipGap;
        count += 1;
      }
      setVisibleCount(count);
    };
    const observer = new ResizeObserver(update);
    observer.observe(row);
    return () => observer.disconnect();
  }, [contexts]);

  if (contexts.length === 0) return null;
  const shown = expanded ? contexts : contexts.slice(0, visibleCount);
  const hiddenCount = contexts.length - shown.length;

  return (
    <div
      ref={rowRef}
      data-slot="screen-context-chips"
      className={cn(
        "relative flex min-w-0 items-center gap-1",
        expanded ? "flex-wrap" : "overflow-hidden",
      )}
    >
      <div
        ref={measureRef}
        aria-hidden="true"
        className="invisible absolute flex gap-1 whitespace-nowrap"
      >
        {contexts.map((context) => (
          <Chip key={context.id} context={context} />
        ))}
      </div>
      {shown.map((context) => (
        <Chip
          key={context.id}
          context={context}
          onRemove={() => onRemove?.(context.id)}
        />
      ))}
      {hiddenCount > 0 && (
        <Button variant="ghost" size="xs" onClick={() => setExpanded(true)}>
          +{hiddenCount}
        </Button>
      )}
    </div>
  );
}

function Chip({
  context,
  onRemove,
}: {
  context: ScreenContext;
  onRemove?: () => void;
}) {
  return (
    <Badge
      data-slot="screen-context-chip"
      variant="secondary"
      className="h-auto shrink-0 py-0 pr-0"
    >
      <PluginIcon icon={context.plugin.icon} className="size-3.5" />
      <span className="max-w-50 truncate">
        {context.text ?? context.plugin.displayName}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Don't include"
        tabIndex={onRemove ? undefined : -1}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </Badge>
  );
}
