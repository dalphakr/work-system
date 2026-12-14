import { Badge } from "@work-system/ui/components/ui/badge";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@work-system/ui/components/ui/toggle-group";
import { cn } from "@work-system/ui/lib/utils";
import type { ReactNode } from "react";

export type FileCompareSide = "before" | "after";

export type FileCompareBodyProps = {
  /** The File screen of the Before version, read only (CF-07): FileTabBody with a PluginView. */
  before: ReactNode;
  /** The File screen of the After version. The working copy can be edited and saved (PB-10). */
  after: ReactNode;
  /** True when After is the working copy, which follows the file tab's own rules. */
  afterWritable?: boolean;
  /**
   * The side with focus. Comments and ⇧⌘M apply to it, and under 900px it is
   * the side shown. A click inside a plugin iframe does not reach the host
   * document, so also set it from the plugin bridge's focus.
   */
  activeSide: FileCompareSide;
  onActiveSideChange: (side: FileCompareSide) => void;
};

const sideLabels = { before: "Before", after: "After" } as const;

/**
 * The body of a compare tab (07 CF-21): the File screens of two versions side
 * by side at the same width. Under 900px a Before and After selection shows
 * one of them.
 */
export function FileCompareBody({
  before,
  after,
  afterWritable = false,
  activeSide,
  onActiveSideChange,
}: FileCompareBodyProps) {
  const panes = { before, after };
  const readOnly = { before: true, after: !afterWritable };

  return (
    <div
      data-slot="file-compare"
      className="@container/file-compare flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 @min-[900px]/file-compare:hidden">
        <ToggleGroup
          aria-label="Version"
          variant="outline"
          size="sm"
          spacing={0}
          value={[activeSide]}
          onValueChange={([next]) => {
            if (next === "before" || next === "after") onActiveSideChange(next);
          }}
        >
          <ToggleGroupItem value="before">Before</ToggleGroupItem>
          <ToggleGroupItem value="after">After</ToggleGroupItem>
        </ToggleGroup>
        {readOnly[activeSide] && <Badge variant="secondary">Read only</Badge>}
      </div>
      <div className="grid min-h-0 flex-1 @min-[900px]/file-compare:grid-cols-2 @min-[900px]/file-compare:divide-x">
        {(["before", "after"] as const).map((side) => (
          <section
            key={side}
            aria-label={sideLabels[side]}
            data-active={side === activeSide}
            className={cn(
              "group/compare-side flex min-h-0 min-w-0 flex-col",
              side !== activeSide && "@max-[900px]/file-compare:hidden",
            )}
            onPointerDownCapture={() => onActiveSideChange(side)}
            onFocusCapture={() => onActiveSideChange(side)}
          >
            <div className="flex h-8 shrink-0 items-center gap-2 border-b px-3 @max-[900px]/file-compare:hidden">
              <span className="text-xs font-medium text-muted-foreground group-data-[active=true]/compare-side:text-foreground">
                {sideLabels[side]}
              </span>
              {readOnly[side] && <Badge variant="secondary">Read only</Badge>}
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{panes[side]}</div>
          </section>
        ))}
      </div>
    </div>
  );
}
