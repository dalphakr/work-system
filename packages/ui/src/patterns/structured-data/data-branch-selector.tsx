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
import { SidebarItemsError } from "@work-system/ui/shell/sidebar-menu";
import {
  ChevronDownIcon,
  FolderKanbanIcon,
  GitBranchIcon,
  LaptopIcon,
  SettingsIcon,
} from "lucide-react";
import {
  formatCount,
  LocalChangesCount,
  StaleChangesDot,
} from "./structured-data-parts";
import type { DataBranch, StructuredDataClient } from "./structured-data-types";

/** An issue in the branch list (08 DV-10). */
export type DataBranchOption = {
  issueKey: string;
  title: string;
  /** Local changes of this branch on this device. */
  localChangeCount?: number;
  /** The oldest local change is older than 7 days (08 DV-17). */
  stale?: boolean;
};

export type DataBranchSelectorProps = {
  client: StructuredDataClient;
  branch: DataBranch;
  /** Local changes of the Original branch on this device. */
  originalLocalChangeCount?: number;
  originalStale?: boolean;
  /** Issues with local changes on this device. Empty while the local runtime is disconnected (DV-10). */
  localChanges?: DataBranchOption[];
  retainedChanges?: {
    id: string;
    title: string;
    databaseName: string;
    count: number;
    onReview: () => void;
  }[];
  /** Issues with an open pull request that has data changes. */
  openPullRequests: DataBranchOption[];
  /** Current issues of the viewer's projects on this device. Empty while the local runtime is disconnected (DV-10). */
  currentIssues?: DataBranchOption[];
  /** Search text. Typing searches the issues the viewer can see. */
  search?: string;
  onSearchChange?: (search: string) => void;
  /**
   * The Issues group. With search text, the issues the server found. Without it, up to 10
   * open issues the viewer can see, most recently updated first, leaving out the issues the
   * groups above already show (P-268).
   */
  searchResults?: DataBranchOption[];
  /** While the Issues group loads or after it failed. "No issues yet" waits for the list. */
  issuesState?: "loading" | "error";
  onRetryIssues?: () => void;
  onSelect?: (branch: DataBranch) => void;
  /** Choose issue in the table editor opens the same list. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** With no issue to choose, the list offers Projects to create one (P-240). */
  onOpenProjects?: () => void;
  /**
   * With no issue to choose, the list offers the chosen RDB's Database settings.
   * Pass it only to people who can change Require review (08 화면의 Require review).
   */
  onOpenDatabaseSettings?: () => void;
};

function localChangeCountOf(props: DataBranchSelectorProps) {
  const { branch } = props;
  if (branch.kind === "original") return props.originalLocalChangeCount ?? 0;
  const option = props.localChanges?.find(
    (candidate) => candidate.issueKey === branch.issueKey,
  );
  return option?.localChangeCount ?? 0;
}

/**
 * Branch selector at the top of the Structured Data menu (08 Structured Data
 * 사이드바 메뉴). A full-width Outline Small button that opens a Command.
 */
export function DataBranchSelector(props: DataBranchSelectorProps) {
  const {
    client,
    branch,
    originalStale = false,
    localChanges = [],
    openPullRequests,
    currentIssues = [],
    search,
    onSearchChange,
    searchResults = [],
    issuesState,
    onSelect,
    open,
    onOpenChange,
  } = props;
  const desktop = client === "desktop";
  const localChangeCount = desktop ? localChangeCountOf(props) : 0;
  const anyStale =
    desktop &&
    (originalStale || localChanges.some((option) => option.stale === true));
  const selectedKey = branch.kind === "issue" ? branch.issueKey : undefined;
  const noIssues =
    !search &&
    !issuesState &&
    openPullRequests.length === 0 &&
    searchResults.length === 0 &&
    !props.retainedChanges?.length &&
    (!desktop || (localChanges.length === 0 && currentIssues.length === 0));

  const select = (next: DataBranch) => {
    onSelect?.(next);
    onOpenChange?.(false);
  };
  const group = (
    heading: string,
    prefix: string,
    options: DataBranchOption[],
  ) =>
    (options.length > 0 ||
      (prefix === "local" && !!props.retainedChanges?.length)) && (
      <CommandGroup heading={heading}>
        {options.map((option) => (
          <BranchItem
            key={option.issueKey}
            value={`${prefix} ${option.issueKey} ${option.title}`}
            option={option}
            desktop={desktop}
            checked={option.issueKey === selectedKey}
            onSelect={() =>
              select({
                kind: "issue",
                issueKey: option.issueKey,
                title: option.title,
              })
            }
          />
        ))}
        {prefix === "local" &&
          props.retainedChanges?.map((item) => (
            <CommandItem
              key={item.id}
              value={`Review local changes ${item.databaseName} ${item.title} ${item.id}`}
              onSelect={() => {
                onOpenChange?.(false);
                item.onReview();
              }}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span>Review local changes</span>
                <span className="truncate text-muted-foreground">
                  {item.databaseName} · {item.title}
                </span>
              </span>
              <BranchMeta localChangeCount={item.count} stale={false} />
            </CommandItem>
          ))}
      </CommandGroup>
    );

  return (
    <div data-slot="data-branch-selector" className="flex flex-col gap-1">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              className="w-full min-w-0 justify-start"
            />
          }
        >
          <GitBranchIcon />
          {branch.kind === "original" ? (
            <span className="min-w-0 flex-1 truncate text-left">Original</span>
          ) : (
            <span className="flex min-w-0 flex-1 gap-1.5 text-left">
              <span className="shrink-0">{branch.issueKey}</span>
              <span
                className="truncate font-normal text-muted-foreground"
                title={branch.title}
              >
                {branch.title}
              </span>
            </span>
          )}
          {anyStale && <StaleChangesDot />}
          <ChevronDownIcon className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-0">
          <Command>
            <CommandInput
              placeholder="Search issues"
              value={search}
              onValueChange={onSearchChange}
            />
            <CommandList>
              {!issuesState && <CommandEmpty>No issues found</CommandEmpty>}
              <CommandGroup heading="Original">
                <CommandItem
                  value="Original"
                  data-checked={branch.kind === "original"}
                  onSelect={() => select({ kind: "original" })}
                >
                  <GitBranchIcon className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">Original</span>
                  <BranchMeta
                    localChangeCount={
                      desktop ? props.originalLocalChangeCount : undefined
                    }
                    stale={desktop && originalStale}
                  />
                </CommandItem>
              </CommandGroup>
              {desktop &&
                group("Local changes on this device", "local", localChanges)}
              {group("Open pull requests", "pull", openPullRequests)}
              {desktop && group("Current issues", "current", currentIssues)}
              {issuesState ? (
                <IssuesState
                  state={issuesState}
                  onRetry={props.onRetryIssues}
                />
              ) : (
                group("Issues", "search", searchResults)
              )}
              {noIssues && (
                <NoIssues
                  onOpenProjects={
                    props.onOpenProjects &&
                    (() => {
                      onOpenChange?.(false);
                      props.onOpenProjects?.();
                    })
                  }
                  onOpenDatabaseSettings={
                    props.onOpenDatabaseSettings &&
                    (() => {
                      onOpenChange?.(false);
                      props.onOpenDatabaseSettings?.();
                    })
                  }
                />
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {localChangeCount > 0 && (
        <div className="flex px-2 text-xs font-medium text-muted-foreground">
          <LocalChangesCount count={localChangeCount} />
        </div>
      )}
    </div>
  );
}

/**
 * The list with no issue to edit on, as in a new workspace without projects
 * (P-240). It says where edits happen and where to go next.
 */
function NoIssues({
  onOpenProjects,
  onOpenDatabaseSettings,
}: {
  onOpenProjects?: () => void;
  onOpenDatabaseSettings?: () => void;
}) {
  return (
    <CommandGroup heading="Issues">
      <p className="px-2 py-1.5 text-sm text-muted-foreground">
        No issues yet. Data is edited on an issue's branch.
      </p>
      {onOpenProjects && (
        <CommandItem value="Open Projects" onSelect={onOpenProjects}>
          <FolderKanbanIcon className="text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span>Open Projects</span>
            <span className="truncate text-muted-foreground">
              Create an issue to edit data
            </span>
          </span>
        </CommandItem>
      )}
      {onOpenDatabaseSettings && (
        <CommandItem
          value="Database settings"
          onSelect={onOpenDatabaseSettings}
        >
          <SettingsIcon className="text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span>Database settings</span>
            <span className="truncate text-muted-foreground">
              Turn off Require review
            </span>
          </span>
        </CommandItem>
      )}
    </CommandGroup>
  );
}

/** The Issues group while it loads, or a one-line error with Try again (P-243). */
function IssuesState({
  state,
  onRetry,
}: {
  state: "loading" | "error";
  onRetry?: () => void;
}) {
  return (
    <CommandGroup heading="Issues">
      {state === "loading" ? (
        <span
          role="status"
          className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden />
          Loading
        </span>
      ) : (
        <SidebarItemsError message="Couldn't load issues." onRetry={onRetry} />
      )}
    </CommandGroup>
  );
}

function BranchItem({
  value,
  option,
  desktop,
  checked,
  onSelect,
}: {
  value: string;
  option: DataBranchOption;
  desktop: boolean;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <CommandItem value={value} data-checked={checked} onSelect={onSelect}>
      {/* Keys such as FLOW-003 stay on one line; short keys still line up at w-16. */}
      <span className="min-w-16 shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
        {option.issueKey}
      </span>
      <span className="min-w-0 flex-1 truncate" title={option.title}>
        {option.title}
      </span>
      <BranchMeta
        localChangeCount={desktop ? option.localChangeCount : undefined}
        stale={desktop && option.stale === true}
      />
    </CommandItem>
  );
}

function BranchMeta({
  localChangeCount = 0,
  stale,
}: {
  localChangeCount?: number;
  stale: boolean;
}) {
  if (localChangeCount === 0 && !stale) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      {stale && <StaleChangesDot />}
      {localChangeCount > 0 && (
        <span className="flex items-center gap-1">
          <LaptopIcon className="size-3" />
          {formatCount(localChangeCount)}
        </span>
      )}
    </span>
  );
}
