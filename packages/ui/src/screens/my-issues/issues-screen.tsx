import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { cn } from "@work-system/ui/lib/utils";
import { IssueGroup } from "@work-system/ui/patterns/issue/issue-group";
import {
  IssueRow,
  type IssueRowData,
} from "@work-system/ui/patterns/issue/issue-row";
import type { IssueStatus } from "@work-system/ui/patterns/issue/issue-types";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ListTodo, RotateCwIcon, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ListGroupsSkeleton, ListMessage, ListSectionTabs } from "./list-parts";

/** Open holds Need review, In progress, To-do, and Backlog. Done holds Completed and Closed. */
export type IssuesSection = "open" | "done";

/**
 * mine: My issues, the issues assigned to the viewer.
 * project: the Issues of one project. Rows show the assignee.
 */
export type IssuesScope = "mine" | "project";

export type IssuesGroupData = {
  status: IssueStatus;
  /** Issues in display order. A group without issues is hidden. */
  issues: IssueRowData[];
};

export type IssuesScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      counts: Record<IssuesSection, number>;
      /** Groups of the selected section in display order. */
      groups: IssuesGroupData[];
    };

export type IssuesScreenProps = {
  size?: ThreadSize;
  scope?: IssuesScope;
  /** Tab Header of the shell. Leave it out in a floating tab, where the dialog header shows the path. */
  header?: ReactNode;
  /** A button at the right of the section tabs, such as Join project in a public project the viewer hasn't joined. */
  sectionAction?: ReactNode;
  section: IssuesSection;
  onSectionChange?: (section: IssuesSection) => void;
  content: IssuesScreenContent;
  /** Issue open in the split tab. */
  selectedIssueId?: string;
  getIssueHref?: (issue: IssueRowData) => string;
  onOpenIssue?: (issue: IssueRowData) => void;
  /** DropdownMenuContent of the priority icon. */
  renderPriorityMenu?: (issue: IssueRowData) => ReactNode;
  /** DropdownMenuContent of the status icon. */
  renderStatusMenu?: (issue: IssueRowData) => ReactNode;
  /** AssigneePopoverContent of the assignee's avatar. Only the project scope shows it. */
  renderAssigneePicker?: (issue: IssueRowData) => ReactNode;
  /** DropdownMenuContent of the Merge failed badge. */
  renderMergeFailureMenu?: (issue: IssueRowData) => ReactNode;
  /** PopoverContent of the due date badge. */
  renderDuePicker?: (issue: IssueRowData) => ReactNode;
  /** Inline title editor of the row being renamed. */
  renderTitleEditor?: (issue: IssueRowData) => ReactNode;
  /** ContextMenuContent opened by right-clicking a row, usually IssueContextMenuContent. */
  renderContextMenu?: (issue: IssueRowData) => ReactNode;
  className?: string;
};

const sections: { value: IssuesSection; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "done", label: "Done" },
];

/**
 * Issues grouped by status under Open and Done tabs. My issues and the Issues of a
 * project use the same screen with their own tab header. Figma: My issues.
 */
export function IssuesScreen({
  size = "standard",
  scope = "mine",
  header,
  sectionAction,
  section,
  onSectionChange,
  content,
  selectedIssueId,
  getIssueHref,
  onOpenIssue,
  renderPriorityMenu,
  renderStatusMenu,
  renderAssigneePicker,
  renderMergeFailureMenu,
  renderDuePicker,
  renderTitleEditor,
  renderContextMenu,
  className,
}: IssuesScreenProps) {
  const counts = content.state === "ready" ? content.counts : undefined;

  return (
    <div
      data-slot="issues-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div data-slot="tab-body" className="flex min-h-0 flex-1 flex-col">
        <ListSectionTabs
          size={size}
          sections={sections}
          value={section}
          onValueChange={onSectionChange}
          counts={counts}
          action={sectionAction}
        />
        {content.state === "loading" && <ListGroupsSkeleton size={size} />}
        {content.state === "error" && (
          <ListMessage
            icon={TriangleAlert}
            title="Couldn't load issues"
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
            scope={scope}
            section={section}
            counts={content.counts}
            groups={content.groups}
            selectedIssueId={selectedIssueId}
            getIssueHref={getIssueHref}
            onOpenIssue={onOpenIssue}
            renderPriorityMenu={renderPriorityMenu}
            renderStatusMenu={renderStatusMenu}
            renderAssigneePicker={renderAssigneePicker}
            renderMergeFailureMenu={renderMergeFailureMenu}
            renderDuePicker={renderDuePicker}
            renderTitleEditor={renderTitleEditor}
            renderContextMenu={renderContextMenu}
          />
        )}
      </div>
    </div>
  );
}

type ReadyContentProps = Pick<
  IssuesScreenProps,
  | "selectedIssueId"
  | "getIssueHref"
  | "onOpenIssue"
  | "renderPriorityMenu"
  | "renderStatusMenu"
  | "renderAssigneePicker"
  | "renderMergeFailureMenu"
  | "renderDuePicker"
  | "renderTitleEditor"
  | "renderContextMenu"
> & {
  size: ThreadSize;
  scope: IssuesScope;
  section: IssuesSection;
  counts: Record<IssuesSection, number>;
  groups: IssuesGroupData[];
};

function ReadyContent({
  size,
  scope,
  section,
  counts,
  groups,
  selectedIssueId,
  getIssueHref,
  onOpenIssue,
  renderPriorityMenu,
  renderStatusMenu,
  renderAssigneePicker,
  renderMergeFailureMenu,
  renderDuePicker,
  renderTitleEditor,
  renderContextMenu,
}: ReadyContentProps) {
  const visibleGroups = groups.filter((group) => group.issues.length > 0);

  if (counts.open + counts.done === 0) {
    return (
      <ListMessage
        icon={ListTodo}
        title="No issues yet"
        description={
          scope === "mine"
            ? "Issues assigned to you appear here"
            : "Write a thread with the Issue type, or choose Create new issue on any thread"
        }
      />
    );
  }
  if (visibleGroups.length === 0 && section === "open") {
    return (
      <ListMessage
        icon={ListTodo}
        title="No open issues"
        description="Issues you complete or close move to Done."
      />
    );
  }
  if (visibleGroups.length === 0) {
    return (
      <ListMessage
        icon={ListTodo}
        title="No completed or closed issues"
        description="Issues you complete or close will show up here."
      />
    );
  }

  return (
    <div
      data-slot="issue-groups"
      className={cn(
        "relative min-h-0 flex-1 overflow-y-auto pb-6",
        threadPaddingX[size],
      )}
    >
      <span
        ref={observeIssueIdWidth}
        aria-hidden
        className="invisible pointer-events-none absolute top-0 left-0 grid w-max text-sm whitespace-nowrap tabular-nums"
      >
        {visibleGroups.flatMap((group) =>
          group.issues.map((issue) => (
            <span
              key={issue.id}
              className="col-start-1 row-start-1"
              data-measure-issue-id={issue.id}
            />
          )),
        )}
      </span>
      {visibleGroups.map((group) => (
        <IssueGroup
          key={group.status}
          status={group.status}
          count={group.issues.length}
          className="max-w-310.5"
        >
          {group.issues.map((issue) => {
            const row = (
              <IssueRow
                key={issue.id}
                issue={issue}
                size={size}
                selected={issue.id === selectedIssueId}
                showAssignee={scope === "project"}
                href={getIssueHref?.(issue)}
                onOpen={
                  onOpenIssue === undefined
                    ? undefined
                    : () => onOpenIssue(issue)
                }
                priorityMenu={renderPriorityMenu?.(issue)}
                statusMenu={renderStatusMenu?.(issue)}
                assigneePicker={renderAssigneePicker?.(issue)}
                mergeFailureMenu={renderMergeFailureMenu?.(issue)}
                duePicker={renderDuePicker?.(issue)}
                titleEditor={renderTitleEditor?.(issue)}
              />
            );
            if (renderContextMenu === undefined) {
              return row;
            }
            return (
              <ContextMenu key={issue.id}>
                <ContextMenuTrigger render={row} />
                {renderContextMenu(issue)}
              </ContextMenu>
            );
          })}
        </IssueGroup>
      ))}
    </div>
  );
}

/** Measure once for all groups, including when another page or the UI font loads. */
function observeIssueIdWidth(el: HTMLSpanElement | null) {
  const list = el?.parentElement;
  if (!el || !list) return;
  const update = () =>
    list.style.setProperty(
      "--project-issue-id-width",
      `${el.getBoundingClientRect().width}px`,
    );
  update();
  const observer = new ResizeObserver(update);
  observer.observe(el);
  return () => observer.disconnect();
}
