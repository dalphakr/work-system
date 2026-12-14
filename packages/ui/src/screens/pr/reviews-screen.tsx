import { Avatar, AvatarGroup } from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { cn } from "@work-system/ui/lib/utils";
import { ReviewSummaryBadge } from "@work-system/ui/patterns/issue/issue-row";
import { LineChanges } from "@work-system/ui/patterns/pr/changed-files";
import {
  PullRequestGroup,
  type PullRequestGroupKind,
  PullRequestRow,
  type PullRequestRowData,
} from "@work-system/ui/patterns/pr/pull-request-row";
import {
  ThreadAuthorName,
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  ListGroupsSkeleton,
  ListMessage,
  ListSectionTabs,
  type OpenAction,
  OpenContextMenuItems,
} from "@work-system/ui/screens/my-issues/list-parts";
import {
  ExternalLinkIcon,
  GitPullRequest,
  ListTodoIcon,
  RotateCwIcon,
  TriangleAlert,
} from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";

/** To review: pull requests the viewer reviews. Created: pull requests the viewer made. */
export type ReviewsSection = "to-review" | "created";

export type ReviewsGroupData = {
  kind: PullRequestGroupKind;
  /** Most recent activity first (LI-09). A group without pull requests is hidden. */
  pullRequests: PullRequestRowData[];
};

export type ReviewsScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** To review counts Review requested, Created counts open pull requests (LI-09). */
      counts: Record<ReviewsSection, number>;
      /** Groups of the selected section in the LI-08 order. */
      groups: ReviewsGroupData[];
    };

export type ReviewsScreenProps = {
  size?: ThreadSize;
  /** Tab Header of the shell. Leave it out in a floating tab. */
  header?: ReactNode;
  section: ReviewsSection;
  onSectionChange?: (section: ReviewsSection) => void;
  content: ReviewsScreenContent;
  /** Pull request open in the split tab. */
  selectedId?: string;
  getHref?: (pullRequest: PullRequestRowData) => string;
  onOpen?: (
    pullRequest: PullRequestRowData,
    event: MouseEvent<HTMLElement>,
  ) => void;
  /** ContextMenuContent opened by right-clicking a row, usually PullRequestContextMenuContent. */
  renderContextMenu?: (pullRequest: PullRequestRowData) => ReactNode;
  className?: string;
};

const sections: { value: ReviewsSection; label: string }[] = [
  { value: "to-review", label: "To review" },
  { value: "created", label: "Created" },
];

/** Pull requests to review and pull requests the viewer created. Same structure as My issues. */
export function ReviewsScreen({
  size = "standard",
  header,
  section,
  onSectionChange,
  content,
  selectedId,
  getHref,
  onOpen,
  renderContextMenu,
  className,
}: ReviewsScreenProps) {
  return (
    <div
      data-slot="reviews-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div data-slot="tab-body" className="flex min-h-0 flex-1 flex-col">
        <ListSectionTabs
          size={size}
          sections={sections}
          value={section}
          onValueChange={onSectionChange}
          counts={content.state === "ready" ? content.counts : undefined}
        />
        {content.state === "loading" && <ListGroupsSkeleton size={size} />}
        {content.state === "error" && (
          <ListMessage
            icon={TriangleAlert}
            title="Couldn't load pull requests"
            description="Check your connection and try again."
            action={
              <Button variant="outline" onClick={content.onRetry}>
                <RotateCwIcon data-icon="inline-start" />
                Try again
              </Button>
            }
          />
        )}
        {content.state === "ready" && (
          <ReadyContent
            size={size}
            section={section}
            groups={content.groups}
            selectedId={selectedId}
            getHref={getHref}
            onOpen={onOpen}
            renderContextMenu={renderContextMenu}
          />
        )}
      </div>
    </div>
  );
}

function ReadyContent({
  size,
  section,
  groups,
  selectedId,
  getHref,
  onOpen,
  renderContextMenu,
}: Pick<
  ReviewsScreenProps,
  "selectedId" | "getHref" | "onOpen" | "renderContextMenu"
> & {
  size: ThreadSize;
  section: ReviewsSection;
  groups: ReviewsGroupData[];
}) {
  const visibleGroups = groups.filter((group) => group.pullRequests.length > 0);
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const gauge = list?.querySelector<HTMLElement>("[data-review-fit-gauge]");
    const people = gauge?.querySelector<HTMLElement>(
      "[data-review-fit-people]",
    );
    const expanded = people?.querySelector<HTMLElement>(
      "[data-review-fit-expanded]",
    );
    const rows = list?.querySelectorAll<HTMLElement>(
      '[data-slot="pull-request-status-slot"]',
    );
    if (!list || !gauge || !rows?.length) return;
    const update = () => {
      // Read the same strip the list uses. Its width does not depend on its contents in the two-line layout.
      const wide =
        size === "standard" &&
        (list.querySelector<HTMLElement>('[data-slot="issue-group"]')
          ?.clientWidth ?? 0) >= 720;
      const available = wide
        ? Number.POSITIVE_INFINITY
        : Math.min(
            ...Array.from(rows, (row) => row.getBoundingClientRect().width),
          );
      const compactWidth = gauge.getBoundingClientRect().width;
      const morePeopleWidth =
        people && expanded
          ? Math.max(
              0,
              expanded.getBoundingClientRect().width -
                people.getBoundingClientRect().width,
            )
          : 0;
      const fit =
        available < compactWidth
          ? "icons"
          : available < compactWidth + morePeopleWidth
            ? "names"
            : "full";
      if (list.dataset.reviewFit !== fit) list.dataset.reviewFit = fit;
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(list);
    observer.observe(gauge);
    if (expanded) observer.observe(expanded);
    return () => observer.disconnect();
  }, [groups, size]);
  if (visibleGroups.length === 0 && section === "to-review") {
    return (
      <ListMessage
        icon={GitPullRequest}
        title="No reviews requested"
        description="Pull requests that need your review appear here"
      />
    );
  }
  if (visibleGroups.length === 0) {
    return <ListMessage icon={GitPullRequest} title="No pull requests yet" />;
  }
  return (
    <div
      ref={listRef}
      data-slot="pull-request-groups"
      className={cn(
        "relative min-h-0 flex-1 overflow-y-auto pb-6",
        threadPaddingX[size],
      )}
    >
      <ReviewFitGauge
        pullRequests={visibleGroups.flatMap((group) => group.pullRequests)}
      />
      {visibleGroups.map((group) => (
        <PullRequestGroup
          key={group.kind}
          kind={group.kind}
          count={group.pullRequests.length}
          className="max-w-310.5"
        >
          {group.pullRequests.map((pullRequest) => {
            const open =
              onOpen &&
              ((event: MouseEvent<HTMLElement>) => onOpen(pullRequest, event));
            const row = (
              <PullRequestRow
                key={pullRequest.id}
                pullRequest={pullRequest}
                size={size}
                selected={pullRequest.id === selectedId}
                href={getHref?.(pullRequest)}
                onOpen={open}
                onAuxClick={open}
              />
            );
            if (renderContextMenu === undefined) {
              return row;
            }
            return (
              <ContextMenu key={pullRequest.id}>
                <ContextMenuTrigger render={row} />
                {renderContextMenu(pullRequest)}
              </ContextMenu>
            );
          })}
        </PullRequestGroup>
      ))}
    </div>
  );
}

/** One max-content sample for the tab. Stacked values give each column its largest width. */
function ReviewFitGauge({
  pullRequests,
}: {
  pullRequests: PullRequestRowData[];
}) {
  const statuses = (["ready-to-merge", "changes-requested"] as const).filter(
    (status) => pullRequests.some((row) => row.state === status),
  );
  const authors = pullRequests.flatMap((row) =>
    row.author ? [row.author] : [],
  );
  const reviewerCount = Math.max(
    0,
    ...pullRequests.map((row) => row.reviewers?.length ?? 0),
  );
  const counts = pullRequests.flatMap((row) =>
    row.additions === undefined || row.deletions === undefined
      ? []
      : [{ additions: row.additions, deletions: row.deletions }],
  );
  const times = new Set(pullRequests.map((row) => row.lastActivity));
  return (
    <div
      aria-hidden
      className="pointer-events-none invisible absolute size-0 overflow-hidden"
    >
      <div data-review-fit-gauge="" className="flex w-max items-center gap-2">
        {statuses.length > 0 && (
          <div className="grid">
            {statuses.map((summary) => (
              <span key={summary} className="col-start-1 row-start-1">
                <ReviewSummaryBadge summary={summary} />
              </span>
            ))}
          </div>
        )}
        {(authors.length > 0 || reviewerCount > 0) && (
          <div data-review-fit-people="" className="relative grid">
            {authors.map((author, index) => (
              <span
                key={index}
                className="col-start-1 row-start-1 flex items-center gap-1"
              >
                <Avatar size="xs" />
                {author.isGitHub && (
                  <ThreadAuthorName
                    person={author}
                    className="max-w-28 truncate text-xs"
                  />
                )}
              </span>
            ))}
            {reviewerCount > 0 && (
              <>
                <span
                  className={cn(
                    "col-start-1 row-start-1 h-5",
                    reviewerCount > 1 ? "w-8" : "w-5",
                  )}
                />
                <AvatarGroup
                  data-review-fit-expanded=""
                  className="absolute w-max"
                >
                  {Array.from({ length: reviewerCount }, (_, index) => (
                    <Avatar key={index} size="xs" />
                  ))}
                </AvatarGroup>
              </>
            )}
          </div>
        )}
        {counts.length > 0 && (
          <div className="grid">
            {counts.map((count, index) => (
              <span key={index} className="col-start-1 row-start-1">
                <LineChanges {...count} />
              </span>
            ))}
          </div>
        )}
        <div className="grid text-xs whitespace-nowrap tabular-nums">
          {[...times].map((time) => (
            <span key={time} className="col-start-1 row-start-1">
              {time}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export type PullRequestContextMenuAction =
  | OpenAction
  | "open-issue"
  | "open-in-github";

/** Right-click menu of a Reviews row: the S-91 items, Open issue, and Open in GitHub. */
export function PullRequestContextMenuContent({
  onAction,
  showOpenInDrawer,
  showOpenInGitHub = true,
}: {
  onAction?: (action: PullRequestContextMenuAction) => void;
  /** Leave it out inside a Drawer tab (S-91). */
  showOpenInDrawer?: boolean;
  showOpenInGitHub?: boolean;
}) {
  return (
    <ContextMenuContent className="w-56">
      <OpenContextMenuItems
        onAction={onAction}
        showOpenInDrawer={showOpenInDrawer}
      />
      <ContextMenuItem onClick={() => onAction?.("open-issue")}>
        <ListTodoIcon aria-hidden />
        Open issue
      </ContextMenuItem>
      {showOpenInGitHub && (
        <ContextMenuItem onClick={() => onAction?.("open-in-github")}>
          <ExternalLinkIcon aria-hidden />
          Open in GitHub
        </ContextMenuItem>
      )}
    </ContextMenuContent>
  );
}
