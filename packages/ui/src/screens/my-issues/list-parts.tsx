// Parts shared by the list screens: My issues, a project's Issues, and Reviews.
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "@work-system/ui/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tabs,
  TabsCounter,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { OpenPlacementMenu } from "@work-system/ui/shell/open-placement-menu";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export type ListSection<T extends string> = { value: T; label: string };

export type ListSectionTabsProps<T extends string> = {
  size: ThreadSize;
  sections: ListSection<T>[];
  value: T;
  onValueChange?: (value: T) => void;
  /** Counter of each section. Leave it out while the counts are unknown. */
  counts?: Record<T, number>;
  /** A button at the right end of the row, such as Join project. */
  action?: ReactNode;
};

/** Section tabs under the tab header, with a line below. Figma: Section Tabs of My issues. */
export function ListSectionTabs<T extends string>({
  size,
  sections,
  value,
  onValueChange,
  counts,
  action,
}: ListSectionTabsProps<T>) {
  return (
    <>
      <div
        data-slot="section-tabs"
        className={cn(
          "@container/list-tabs flex min-w-0 shrink-0 items-end pt-4",
          threadPaddingX[size],
        )}
      >
        <Tabs
          className="-mb-1 min-w-0 overflow-x-auto pb-1"
          value={value}
          onValueChange={(next) => {
            const selected = sections.find(
              (candidate) => candidate.value === next,
            );
            if (selected !== undefined) {
              onValueChange?.(selected.value);
            }
          }}
        >
          <TabsList variant="line" className="@max-xs/list-tabs:gap-0">
            {sections.map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                className="@max-xs/list-tabs:gap-1"
              >
                <span className="min-w-0 truncate">{item.label}</span>
                {counts !== undefined && (
                  <TabsCounter>{counts[item.value]}</TabsCounter>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {action !== undefined && (
          <div className="ml-auto flex shrink-0 items-center pb-1">
            {action}
          </div>
        )}
      </div>
      <Separator />
    </>
  );
}

export type ListMessageProps = {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
};

// Spacing and type follow the Figma Empty - Nova instance, which differs from stock base-nova.
/** Empty, no results, and error messages of a list screen. */
export function ListMessage({
  icon: Icon,
  title,
  description,
  action,
}: ListMessageProps) {
  return (
    <Empty data-slot="empty-area" className="min-h-0 p-8">
      <EmptyHeader className="max-w-none gap-1">
        <EmptyMedia variant="icon" className="mb-3">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description !== undefined && (
          <EmptyDescription className="leading-5">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {action !== undefined && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

// Title widths of the five skeleton rows and whether each row has a badge, from the Figma frame.
const skeletonRows = [
  { title: "w-80", badge: true },
  { title: "w-66", badge: true },
  { title: "w-98", badge: false },
  { title: "w-74", badge: true },
  { title: "w-56", badge: false },
];

/** One group of skeleton rows while a list loads. Figma: My issues / 불러오는 중. */
export function ListGroupsSkeleton({ size }: { size: ThreadSize }) {
  return (
    <div
      data-slot="list-groups"
      aria-busy="true"
      className={cn("overflow-hidden pb-6", threadPaddingX[size])}
    >
      <div data-slot="list-group" className="flex max-w-310.5 flex-col pt-4">
        <div
          data-slot="list-group-title"
          className="flex items-center gap-2 p-2"
        >
          <Skeleton className="size-4" />
          <Skeleton className="h-3 w-18" />
        </div>
        <div data-slot="list" className="flex flex-col rounded-lg border">
          {skeletonRows.map((row) => (
            <div
              key={row.title}
              className="flex h-11.5 items-center justify-between gap-2 overflow-hidden px-3"
            >
              <div className="flex min-w-0 items-center gap-2 overflow-hidden">
                <div className="flex w-33 shrink-0 items-center gap-1">
                  <span className="flex size-7 items-center justify-center">
                    <Skeleton className="size-4" />
                  </span>
                  <span className="flex size-7 items-center justify-center">
                    <Skeleton className="size-4" />
                  </span>
                  <Skeleton className="h-4 w-14" />
                </div>
                <Skeleton className={cn("h-4 min-w-0 shrink", row.title)} />
              </div>
              {row.badge && <Skeleton className="h-5 w-16 shrink-0" />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Opening actions at the top of a right-click menu (S-91 of the spec). */
export type OpenAction =
  | "open"
  | "open-new-tab"
  | "open-split"
  | "open-drawer"
  | "open-floating"
  | "copy-link";

/**
 * The S-91 items at the top of the right-click menu of anything that opens, then a
 * separator. Open in drawer only shows in a main tab and a floating tab.
 */
export function OpenContextMenuItems({
  onAction,
  showOpenInDrawer = true,
}: {
  onAction?: (action: OpenAction) => void;
  showOpenInDrawer?: boolean;
}) {
  return (
    <>
      <ContextMenuItem onClick={() => onAction?.("open")}>
        Open
        <ContextMenuShortcut>↵</ContextMenuShortcut>
      </ContextMenuItem>
      <OpenPlacementMenu
        drawer={showOpenInDrawer}
        newTabShortcut="⌘↵"
        onSelect={(place) => onAction?.(`open-${place}`)}
      />
      <ContextMenuItem onClick={() => onAction?.("copy-link")}>
        Copy link
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  );
}
