import {
  Tabs,
  TabsCounter,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import {
  FileDiff,
  FilesIcon,
  List,
  type LucideIcon,
  MessageCircle,
  Send,
} from "lucide-react";
import type { PullRequestSection, PullRequestSectionCounts } from "./pr-types";

const sections: {
  value: PullRequestSection;
  label: string;
  icon: LucideIcon;
}[] = [
  { value: "comments", label: "Comments & Activities", icon: MessageCircle },
  { value: "summary", label: "Summary", icon: List },
  { value: "diff", label: "Diff", icon: FileDiff },
  { value: "shares", label: "Shares", icon: Send },
  { value: "files", label: "Files", icon: FilesIcon },
];

export type PRSectionTabsProps = {
  value: PullRequestSection;
  onValueChange?: (section: PullRequestSection) => void;
  counts: PullRequestSectionCounts;
  className?: string;
};

/** Keep a restored selection visible when the PR opens in a narrower pane. */
function keepSelectedTabVisible(tab: HTMLButtonElement | null) {
  const viewport = tab?.closest<HTMLElement>('[data-slot="section-tabs"]');
  if (!tab || !viewport) return;

  const observer = new ResizeObserver(() => {
    const selected = tab.getBoundingClientRect();
    const visible = viewport.getBoundingClientRect();
    if (selected.left < visible.left) {
      viewport.scrollLeft += selected.left - visible.left;
    } else if (selected.right > visible.right) {
      viewport.scrollLeft += selected.right - visible.right;
    }
  });
  observer.observe(viewport);
  return () => observer.disconnect();
}

/** Section tabs of a PR post. Figma: Section Tabs inside PR Post. */
export function PRSectionTabs({
  value,
  onValueChange,
  counts,
  className,
}: PRSectionTabsProps) {
  return (
    <Tabs
      data-slot="section-tabs"
      value={value}
      onValueChange={(next) => {
        const section = sections.find((candidate) => candidate.value === next);
        if (section !== undefined) {
          onValueChange?.(section.value);
        }
      }}
      className={cn("min-w-0 overflow-x-auto", className)}
    >
      <TabsList
        variant="line"
        aria-label="Pull request sections"
        className="w-full flex-wrap justify-start gap-y-2 p-1 group-data-horizontal/tabs:h-auto"
      >
        {sections.map(({ value: section, label, icon: Icon }) => {
          const count = counts[section];
          return (
            <TabsTrigger
              key={section}
              value={section}
              ref={section === value ? keepSelectedTabVisible : undefined}
              className="h-7 flex-none"
            >
              <Icon className="shrink-0" />
              <span>{label}</span>
              {count !== undefined && (
                <TabsCounter className="shrink-0">{count}</TabsCounter>
              )}
            </TabsTrigger>
          );
        })}
      </TabsList>
    </Tabs>
  );
}
