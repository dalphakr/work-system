import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@work-system/ui/components/ui/resizable";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import {
  SqlCodeInput,
  type SqlCodeInputProps,
} from "@work-system/ui/patterns/structured-data/sql-code-input";
import {
  SqlResultArea,
  type SqlResultAreaProps,
} from "@work-system/ui/patterns/structured-data/sql-result";
import type {
  DataBranch,
  DatabaseSummary,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  CodeXmlIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  EraserIcon,
  GitBranchIcon,
  PlayIcon,
} from "lucide-react";
import type { ReactNode } from "react";

export type SqlEditorActionsProps = {
  /** RDBs the viewer can see. */
  databases: Pick<DatabaseSummary, "name" | "displayName">[];
  /** The selected RDB's name. */
  database: string;
  onDatabaseChange?: (database: string) => void;
  branch: DataBranch;
  /** Run is disabled while a query runs. Cancel is in the result area. */
  running?: boolean;
  runDisabled?: boolean;
  onRun?: () => void;
  onCopyAsQueryBlock?: () => void;
  onClear?: () => void;
};

/** RDB select, data branch badge, Run, and the more menu (08 SQL 편집기의 헤더). */
export function SqlEditorActions({
  databases,
  database,
  onDatabaseChange,
  branch,
  running = false,
  runDisabled = false,
  onRun,
  onCopyAsQueryBlock,
  onClear,
}: SqlEditorActionsProps) {
  const items = databases.map((candidate) => ({
    value: candidate.name,
    label: candidate.displayName,
  }));
  return (
    <>
      <Select
        items={items}
        value={database}
        onValueChange={(next) => {
          if (typeof next === "string") onDatabaseChange?.(next);
        }}
      >
        <SelectTrigger
          aria-label="Database"
          size="sm"
          className="w-40 max-w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {branch.kind === "issue" && (
        <Badge variant="secondary">
          <GitBranchIcon />
          {branch.issueKey}
        </Badge>
      )}
      <Button
        size="sm"
        className="ml-1"
        disabled={running || runDisabled}
        onClick={onRun}
      >
        <PlayIcon />
        Run
        <Kbd className="bg-primary-foreground/20 text-primary-foreground">
          ⌘↵
        </Kbd>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-lg" aria-label="More" />}
        >
          <EllipsisVerticalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={onCopyAsQueryBlock}>
            <CopyIcon aria-hidden />
            Copy as query block
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onClear}>
            <EraserIcon aria-hidden />
            Clear
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

export type SqlEditorTabHeaderProps = {
  layout: TabHeaderLayout;
  /** The selected RDB's display name. */
  databaseName: string;
  actions?: SqlEditorActionsProps;
  actionsClassName?: string;
};

/** Tab Header of the SQL editor. The path is the RDB, then SQL editor. */
export function SqlEditorTabHeader({
  layout,
  databaseName,
  actions,
  actionsClassName,
}: SqlEditorTabHeaderProps) {
  return (
    <TabHeader
      layout={layout}
      path={[databaseName]}
      current={{ label: "SQL editor", icon: <CodeXmlIcon /> }}
      actions={
        !actions ? undefined : actionsClassName ? (
          <div className={cn("flex items-center gap-1", actionsClassName)}>
            <SqlEditorActions {...actions} />
          </div>
        ) : (
          <SqlEditorActions {...actions} />
        )
      }
    />
  );
}

export type SqlEditorScreenProps = {
  /** SqlEditorTabHeader. Leave it out in a floating tab. */
  header?: ReactNode;
  /**
   * SqlEditorActions in a row above the code, for a floating or Drawer tab
   * whose narrow header has no actions.
   */
  toolbar?: ReactNode;
  toolbarClassName?: string;
  code: SqlCodeInputProps;
  result: SqlResultAreaProps;
  loading?: boolean;
  className?: string;
};

/**
 * Inside of the SQL editor tab: code above, results below, and a handle
 * between them to change the height (08 SQL 편집기).
 */
export function SqlEditorScreen({
  header,
  toolbar,
  toolbarClassName,
  code,
  result,
  loading,
  className,
}: SqlEditorScreenProps) {
  return (
    <div
      data-slot="sql-editor-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {toolbar && (
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center justify-end gap-1 border-b px-2 py-1",
            toolbarClassName,
          )}
        >
          {toolbar}
        </div>
      )}
      <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
        <ResizablePanel defaultSize="45" minSize="15">
          <div className="flex h-full flex-col">
            {loading ? (
              <div className="space-y-2 p-4">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-4 w-2/5" />
              </div>
            ) : (
              <SqlCodeInput {...code} />
            )}
          </div>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize="55" minSize="15">
          {loading ? (
            <div className="grid grid-cols-3 divide-x border-b">
              {[1, 2, 3].map((column) => (
                <div key={column} className="space-y-3 p-3">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ))}
            </div>
          ) : (
            <SqlResultArea {...result} />
          )}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
