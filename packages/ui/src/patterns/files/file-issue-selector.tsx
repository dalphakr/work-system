import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { IssueStatusIcon } from "@work-system/ui/patterns/issue/issue-status-icon";
import {
  type CurrentIssueBadgeProps,
  SidebarItemsError,
} from "@work-system/ui/shell/sidebar-menu";
import {
  ChevronDownIcon,
  GitBranchIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  ListTodoIcon,
} from "lucide-react";
import { useState } from "react";
import { RUNTIME_DISCONNECTED_HINT } from "./file-tree-menu";
import type { FilesClient } from "./files-types";

type IssueOption = { id: string; issueKey: string; title: string };

export type FileIssueSelectorProps = {
  branch: string;
  client: FilesClient;
  defaultBranch?: string;
  writable?: boolean;
  currentIssue?: CurrentIssueBadgeProps;
  currentIssueTitle?: string;
  issues?: readonly IssueOption[];
  issuesState?: "loading" | "error";
  switching?: boolean;
  onIssuesOpenChange?: (open: boolean) => void;
  onIssuesRetry?: () => void;
  onOpenIssues?: () => void;
  onSelectIssue?: (id: string) => void;
  onSelectDefaultBranch?: () => void;
};

/** Reserve the complete numeric suffix, including leading zeroes, in the file toolbar. */
function FileIssueBadge(issue: CurrentIssueBadgeProps) {
  const parts = /^(.+)(-\d+)$/.exec(issue.issueKey);
  return (
    <Badge
      variant={issue.stage === "open" ? "green" : "secondary"}
      className="min-w-0 shrink [&>svg]:shrink-0"
    >
      {issue.stage === "none" ? (
        <IssueStatusIcon
          status={issue.status}
          variant="group"
          className="text-current"
        />
      ) : issue.stage === "open" ? (
        <GitPullRequestIcon />
      ) : (
        <GitPullRequestDraftIcon />
      )}
      <span className="flex min-w-0">
        <span data-slot="issue-prefix" className="min-w-0 truncate">
          {parts?.[1] ?? issue.issueKey}
        </span>
        {parts && (
          <span data-slot="issue-number" className="shrink-0">
            {parts[2]}
          </span>
        )}
      </span>
    </Badge>
  );
}

function IssueOptionRow({
  issueKey,
  title,
  checked,
  onSelect,
}: Pick<IssueOption, "issueKey" | "title"> & {
  checked?: boolean;
  onSelect: () => void;
}) {
  return (
    <CommandItem
      value={`${issueKey} ${title}`}
      data-checked={checked}
      onSelect={onSelect}
    >
      <span className="min-w-16 shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
        {issueKey}
      </span>
      <span className="min-w-0 flex-1 truncate" title={title}>
        {title}
      </span>
    </CommandItem>
  );
}

export function FileIssueSelector({
  client,
  branch,
  defaultBranch,
  currentIssue,
  currentIssueTitle,
  writable,
  issues = [],
  issuesState,
  switching,
  onIssuesOpenChange,
  onIssuesRetry,
  onOpenIssues,
  onSelectIssue,
  onSelectDefaultBranch,
}: FileIssueSelectorProps) {
  const [open, setOpen] = useState(false);
  const offline = client === "runtime-disconnected";
  const disabled = offline || !!switching;
  const selected = branch === defaultBranch;
  const others = issues.filter(
    (item) => item.issueKey !== currentIssue?.issueKey,
  );
  const name = currentIssue
    ? `Current issue: ${currentIssue.issueKey}`
    : `Branch: ${branch}`;
  function changeOpen(next: boolean) {
    setOpen(next);
    onIssuesOpenChange?.(next);
  }
  const label = currentIssue ? (
    <FileIssueBadge {...currentIssue} />
  ) : (
    <>
      <GitBranchIcon
        data-icon="inline-start"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
        {branch}
      </span>
    </>
  );
  if (!writable)
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              role="img"
              aria-label={name}
              className={cn(
                "flex min-w-0 items-center",
                currentIssue ? "h-7 pr-0.5 pl-1" : "gap-1 pl-2",
              )}
            />
          }
        >
          {label}
        </TooltipTrigger>
        <TooltipContent className="wrap-anywhere">{branch}</TooltipContent>
      </Tooltip>
    );
  return (
    <Popover open={open && !disabled} onOpenChange={changeOpen}>
      <Tooltip disabled={open}>
        <TooltipTrigger render={<span className="flex min-w-0" />}>
          <PopoverTrigger
            disabled={disabled}
            render={
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  "min-w-0 shrink justify-start overflow-hidden",
                  currentIssue && "gap-0.5 border-0 pr-0.5 pl-1",
                )}
                aria-label={name}
                aria-busy={switching || undefined}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" && !disabled) {
                    event.preventDefault();
                    changeOpen(true);
                  }
                }}
              />
            }
          >
            {label}
            {switching ? (
              <Spinner
                aria-hidden
                data-icon={currentIssue ? undefined : "inline-end"}
                className="size-3.5 text-muted-foreground"
              />
            ) : (
              <ChevronDownIcon
                data-icon={currentIssue ? undefined : "inline-end"}
                className="text-muted-foreground"
              />
            )}
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent className="wrap-anywhere">
          {offline ? RUNTIME_DISCONNECTED_HINT : branch}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        className="w-80 p-0"
        aria-label="Change current issue"
      >
        <Command label="Search issues">
          <CommandInput placeholder="Search issues" />
          <CommandList>
            {defaultBranch && (
              <CommandGroup>
                <CommandItem
                  value={defaultBranch}
                  data-checked={selected}
                  disabled={!selected && !currentIssue}
                  onSelect={() => {
                    changeOpen(false);
                    if (!selected && currentIssue) onSelectDefaultBranch?.();
                  }}
                >
                  <GitBranchIcon className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {defaultBranch}
                  </span>
                </CommandItem>
              </CommandGroup>
            )}
            {currentIssue && (
              <CommandGroup heading="Current issue">
                <IssueOptionRow
                  issueKey={currentIssue.issueKey}
                  title={currentIssueTitle ?? ""}
                  checked
                  onSelect={() => changeOpen(false)}
                />
              </CommandGroup>
            )}
            <CommandGroup heading="Issues" forceMount={!!issuesState}>
              {issuesState === "loading" ? (
                <span
                  role="status"
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"
                >
                  <Spinner aria-hidden />
                  Loading
                </span>
              ) : issuesState === "error" ? (
                <SidebarItemsError
                  message="Couldn't load issues."
                  onRetry={onIssuesRetry}
                />
              ) : others.length ? (
                others.map((item) => (
                  <IssueOptionRow
                    key={item.id}
                    issueKey={item.issueKey}
                    title={item.title}
                    onSelect={() => {
                      changeOpen(false);
                      onSelectIssue?.(item.id);
                    }}
                  />
                ))
              ) : (
                <CommandItem
                  value="Open issues"
                  onSelect={() => {
                    changeOpen(false);
                    onOpenIssues?.();
                  }}
                >
                  <ListTodoIcon className="text-muted-foreground" />
                  Open issues
                </CommandItem>
              )}
            </CommandGroup>
            {!issuesState && <CommandEmpty>No issues found</CommandEmpty>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
