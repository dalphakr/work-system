import { Button } from "@work-system/ui/components/ui/button";
import { Separator } from "@work-system/ui/components/ui/separator";
import {
  Tabs,
  TabsCounter,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import { FeedEmpty } from "@work-system/ui/patterns/feed/feed-empty";
import { ThreadRowSkeletons } from "@work-system/ui/patterns/feed/thread-row-skeletons";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  BookmarkIcon,
  CheckCheckIcon,
  CheckIcon,
  type LucideIcon,
  MessageSquareShareIcon,
  MessageSquareTextIcon,
  RotateCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type * as React from "react";

/** Threads: followed threads (HV-01). Sent: my posts (HV-04). Later: saved threads (HV-05). */
export type FeedKind = "threads" | "sent" | "later";

export type ThreadsSection = "unread" | "all";
export type LaterSection = "saved" | "completed";

export type FeedScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /**
       * FeedRow items in list order. Sent inserts a DateDivider between consecutive days.
       */
      rows: React.ReactNode[];
      /** The counter of the first section: Unread in Threads, Saved in Later. */
      count?: number;
    };

type FeedScreenBaseProps = {
  size?: ThreadSize;
  /** FeedTabHeader. Leave it out in a floating tab, where the Dialog header shows it. */
  header?: React.ReactNode;
  content: FeedScreenContent;
  className?: string;
};

export type FeedScreenProps = FeedScreenBaseProps &
  (
    | {
        kind: "threads";
        section: ThreadsSection;
        onSectionChange?: (section: ThreadsSection) => void;
      }
    | { kind: "sent"; filters?: React.ReactNode; filtered?: boolean }
    | {
        kind: "later";
        section: LaterSection;
        onSectionChange?: (section: LaterSection) => void;
      }
  );

const screens: Record<
  FeedKind,
  {
    label: string;
    icon: LucideIcon;
    emptyTitle: string;
    emptyDescription: string;
    error: string;
  }
> = {
  threads: {
    label: "Threads",
    icon: MessageSquareTextIcon,
    emptyTitle: "No threads yet",
    emptyDescription: "Threads you write, reply to, or follow show up here.",
    error: "Couldn't load threads.",
  },
  sent: {
    label: "Sent",
    icon: MessageSquareShareIcon,
    emptyTitle: "Nothing sent yet",
    emptyDescription: "Threads and replies you write show up here.",
    error: "Couldn't load threads.",
  },
  later: {
    label: "Later",
    icon: BookmarkIcon,
    emptyTitle: "Nothing saved for later",
    emptyDescription: "Right-click a thread and choose Save for later.",
    error: "Couldn't load saved threads.",
  },
};

const threadsSections: { value: ThreadsSection; label: string }[] = [
  { value: "unread", label: "Unread" },
  { value: "all", label: "All" },
];

const laterSections: { value: LaterSection; label: string }[] = [
  { value: "saved", label: "Saved" },
  { value: "completed", label: "Completed" },
];

/**
 * Threads, Sent, and Later (05 Threads, Sent, Later 화면). Threads and Later
 * have section tabs with a counter on the first one. Sent has none.
 */
export function FeedScreen(props: FeedScreenProps) {
  const { size = "standard", header, content, className } = props;
  const screen = screens[props.kind];

  let sectionTabs: React.ReactNode = null;
  let emptySection = false;
  if (props.kind === "threads") {
    sectionTabs = (
      <SectionTabs
        sections={threadsSections}
        value={props.section}
        onValueChange={props.onSectionChange}
        count={content.state === "ready" ? content.count : undefined}
        size={size}
      />
    );
    emptySection = props.section === "unread";
  } else if (props.kind === "later") {
    sectionTabs = (
      <SectionTabs
        sections={laterSections}
        value={props.section}
        onValueChange={props.onSectionChange}
        count={content.state === "ready" ? content.count : undefined}
        size={size}
      />
    );
    emptySection = props.section === "completed";
  }

  let emptyState = (
    <FeedEmpty
      media={<screen.icon />}
      title={screen.emptyTitle}
      description={screen.emptyDescription}
    />
  );
  if (props.kind === "sent" && props.filtered) {
    emptyState = (
      <FeedEmpty media={<screen.icon />} title="No matching posts" />
    );
  } else if (emptySection && props.kind === "threads") {
    emptyState = (
      <FeedEmpty media={<CheckCheckIcon />} title="You're all caught up" />
    );
  } else if (emptySection) {
    emptyState = <FeedEmpty media={<CheckIcon />} title="No completed items" />;
  }

  return (
    <div
      data-slot="feed-screen"
      data-kind={props.kind}
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div data-slot="tab-body" className="flex min-h-0 flex-1 flex-col">
        {props.kind === "sent" && props.filters}
        {sectionTabs}
        {content.state === "loading" && (
          <div aria-busy="true" className="min-h-0 flex-1 overflow-hidden">
            <ThreadRowSkeletons size={size} count={3} />
          </div>
        )}
        {content.state === "error" && (
          <FeedEmpty
            media={<TriangleAlertIcon />}
            title={screen.error}
            action={
              <Button variant="outline" onClick={content.onRetry}>
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
            }
          />
        )}
        {content.state === "ready" && content.rows.length === 0 && emptyState}
        {content.state === "ready" && content.rows.length > 0 && (
          <div data-slot="feed-list" className="min-h-0 flex-1 overflow-y-auto">
            <div
              className={cn(
                "flex flex-col [&>[data-slot=date-divider]:first-child]:mt-4",
                // A FeedRow can be a direct child or sit inside its context menu trigger.
                // DateDivider draws its own line between days.
                "[&>:is([data-slot=feed-row],:has(>[data-slot=feed-row]))+:is([data-slot=feed-row],:has(>[data-slot=feed-row]))]:border-t",
              )}
            >
              {content.rows}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function SectionTabs<Value extends string>({
  sections,
  value,
  onValueChange,
  count,
  size,
}: {
  sections: { value: Value; label: string }[];
  value: Value;
  onValueChange?: (value: Value) => void;
  /** Shown on the first section. Left out while loading. */
  count?: number;
  size: ThreadSize;
}) {
  return (
    <>
      <div
        data-slot="section-tabs"
        className={cn("flex shrink-0 pt-4", threadPaddingX[size])}
      >
        <Tabs
          value={value}
          onValueChange={(next) => {
            const selected = sections.find(
              (candidate) => candidate.value === next,
            );
            if (selected) onValueChange?.(selected.value);
          }}
        >
          <TabsList variant="line">
            {sections.map((item, index) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
                {index === 0 && count !== undefined && (
                  <TabsCounter>{count}</TabsCounter>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <Separator />
    </>
  );
}

/** The Tab Header of Threads, Sent, or Later: the screen alone in the path, no actions. */
export function FeedTabHeader({
  layout,
  kind,
}: {
  layout: TabHeaderLayout;
  kind: FeedKind;
}) {
  const screen = screens[kind];
  return (
    <TabHeader
      layout={layout}
      path={[]}
      current={{ label: screen.label, icon: <screen.icon /> }}
    />
  );
}
