import {
  ToggleGroup,
  ToggleGroupItem,
} from "@work-system/ui/components/ui/toggle-group";
import { useCallback, useState } from "react";

export type DiffView = "unified" | "split";

// PT-07 uses the content width available for the diff, including in split tabs and Drawers.
const minSplitWidth = 900;

/** Measures the diff area. Resizing only changes the rendered style, never the preference. */
export function useResponsiveDiffView(view: DiffView = "unified") {
  const [canSplit, setCanSplit] = useState(false);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCanSplit(entry.contentRect.width >= minSplitWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const diffStyle: DiffView = canSplit ? view : "unified";
  return { ref, canSplit, diffStyle };
}

export type DiffViewToggleProps = {
  value: DiffView;
  onValueChange: (view: DiffView) => void;
};

/** The member's choice in the header of a PR or local file diff. */
export function DiffViewToggle({ value, onValueChange }: DiffViewToggleProps) {
  return (
    <ToggleGroup
      aria-label="Diff view"
      variant="outline"
      size="sm"
      spacing={0}
      value={[value]}
      onValueChange={([next]) => {
        if (next === "unified" || next === "split") onValueChange(next);
      }}
    >
      <ToggleGroupItem value="unified">Unified</ToggleGroupItem>
      <ToggleGroupItem value="split">Split</ToggleGroupItem>
    </ToggleGroup>
  );
}
