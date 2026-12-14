import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { ChooseIssueDialog } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import {
  DisabledHint,
  disabledEditHint,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataEditBlock } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  CodeXmlIcon,
  DatabaseIcon,
  EllipsisVerticalIcon,
  EyeIcon,
  HistoryIcon,
  LayersIcon,
  LinkIcon,
  MessageCircleIcon,
  PencilIcon,
  PlusIcon,
  RotateCwIcon,
  SettingsIcon,
  Table2Icon,
  Trash2Icon,
  UnplugIcon,
  UserRoundIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

/** `Comments` with its count (Button Ghost Large). It opens the channel in a Drawer tab. */
function CommentsButton({
  count,
  onClick,
}: {
  count: number;
  onClick?: () => void;
}) {
  return (
    <Button variant="ghost" size="lg" aria-label="Comments" onClick={onClick}>
      <MessageCircleIcon />
      {count}
    </Button>
  );
}

/** The more button of a tab header (Icon Button Ghost Large). */
export function MoreMenu({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-lg" aria-label="More" />}
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A menu item that changes the structure. While editing is blocked it is
 * disabled and its Tooltip gives the reason (08 DE-13).
 */
function EditMenuItem({
  label,
  icon,
  block,
  destructive = false,
  unavailableHint,
  disabled = false,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  block: DataEditBlock | undefined;
  destructive?: boolean;
  unavailableHint?: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const variant = destructive ? "destructive" : "default";
  const hint = block ? disabledEditHint(block) : unavailableHint;
  if (hint) {
    return (
      <DisabledHint hint={hint} side="left">
        <DropdownMenuItem variant={variant} disabled>
          {icon}
          {label}
        </DropdownMenuItem>
      </DisabledHint>
    );
  }
  return (
    <DropdownMenuItem variant={variant} disabled={disabled} onClick={onClick}>
      {icon}
      {label}
    </DropdownMenuItem>
  );
}

export type DatabaseMenuAction =
  | "settings"
  | "refresh"
  | "copy-link"
  | "disconnect";

export type DatabaseTabHeaderProps = {
  layout: TabHeaderLayout;
  displayName: string;
  commentCount: number;
  memberCount: number;
  /**
   * The RDB's Owner and the workspace's Owner and Admin can disconnect an
   * external RDB (08 DX-08). The built-in RDB can't be disconnected.
   */
  canDisconnect: boolean;
  onOpenComments?: () => void;
  onOpenMembers?: () => void;
  onMenuAction?: (action: DatabaseMenuAction) => void;
};

/** Tab Header of the RDB tab (08 RDB 탭과 Schema 탭). */
export function DatabaseTabHeader({
  layout,
  displayName,
  commentCount,
  memberCount,
  canDisconnect,
  onOpenComments,
  onOpenMembers,
  onMenuAction,
}: DatabaseTabHeaderProps) {
  return (
    <TabHeader
      layout={layout}
      path={[]}
      current={{ label: displayName, icon: <DatabaseIcon /> }}
      actions={
        <>
          <CommentsButton count={commentCount} onClick={onOpenComments} />
          <Button
            variant="ghost"
            size="lg"
            aria-label="Members"
            onClick={onOpenMembers}
          >
            <UserRoundIcon />
            {memberCount}
          </Button>
          <MoreMenu>
            <DropdownMenuItem onClick={() => onMenuAction?.("settings")}>
              <SettingsIcon aria-hidden />
              Settings
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onMenuAction?.("refresh")}>
              <RotateCwIcon aria-hidden />
              Refresh
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onMenuAction?.("copy-link")}>
              <LinkIcon aria-hidden />
              Copy link
            </DropdownMenuItem>
            {canDisconnect && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onMenuAction?.("disconnect")}
                >
                  <UnplugIcon aria-hidden />
                  Disconnect…
                </DropdownMenuItem>
              </>
            )}
          </MoreMenu>
        </>
      }
    />
  );
}

export type SchemaMenuAction = "new-table" | "rename" | "delete" | "copy-link";

export type SchemaTabHeaderProps = {
  layout: TabHeaderLayout;
  databaseName: string;
  schemaName: string;
  commentCount: number;
  /** Why New table, Rename, and Delete schema can't run, if they can't. */
  editBlock?: DataEditBlock;
  onOpenComments?: () => void;
  onMenuAction?: (action: SchemaMenuAction) => void;
  /**
   * Choose issue in the Dialog that New table opens on Original with Require
   * review on (08 DE-13 6, P-240). It opens the branch selector.
   */
  onChooseIssue?: () => void;
};

/** Tab Header of the Schema tab (08 RDB 탭과 Schema 탭). */
export function SchemaTabHeader({
  layout,
  databaseName,
  schemaName,
  commentCount,
  editBlock,
  onOpenComments,
  onMenuAction,
  onChooseIssue,
}: SchemaTabHeaderProps) {
  const [choosingIssue, setChoosingIssue] = useState(false);
  const reviewRequired = editBlock === "review-required";
  return (
    <>
      <TabHeader
        layout={layout}
        path={[databaseName]}
        current={{ label: schemaName, icon: <LayersIcon /> }}
        actions={
          <>
            <CommentsButton count={commentCount} onClick={onOpenComments} />
            <MoreMenu>
              <EditMenuItem
                label="New table"
                icon={<PlusIcon aria-hidden />}
                block={reviewRequired ? undefined : editBlock}
                onClick={() =>
                  reviewRequired
                    ? setChoosingIssue(true)
                    : onMenuAction?.("new-table")
                }
              />
              <EditMenuItem
                label="Rename…"
                icon={<PencilIcon aria-hidden />}
                block={editBlock}
                onClick={() => onMenuAction?.("rename")}
              />
              <EditMenuItem
                label="Delete schema…"
                icon={<Trash2Icon aria-hidden />}
                block={editBlock}
                destructive
                onClick={() => onMenuAction?.("delete")}
              />
              <DropdownMenuItem onClick={() => onMenuAction?.("copy-link")}>
                <LinkIcon aria-hidden />
                Copy link
              </DropdownMenuItem>
            </MoreMenu>
          </>
        }
      />
      <ChooseIssueDialog
        open={choosingIssue}
        onOpenChange={setChoosingIssue}
        title="New table"
        databaseName={databaseName}
        onChooseIssue={() => {
          setChoosingIssue(false);
          onChooseIssue?.();
        }}
      />
    </>
  );
}

export function TableStructureMenuItems({
  block,
  descriptionHint,
  onRename,
  onEditDescription,
  onDelete,
}: {
  block?: DataEditBlock;
  descriptionHint?: string;
  onRename?: () => void;
  onEditDescription?: () => void;
  onDelete?: () => void;
}) {
  return (
    <>
      <EditMenuItem
        label="Rename table…"
        icon={<PencilIcon aria-hidden />}
        block={block}
        disabled={!onRename}
        onClick={onRename}
      />
      <EditMenuItem
        label="Edit description…"
        icon={<PencilIcon aria-hidden />}
        block={block}
        unavailableHint={descriptionHint}
        disabled={!onEditDescription}
        onClick={onEditDescription}
      />
      <EditMenuItem
        label="Delete table…"
        icon={<Trash2Icon aria-hidden />}
        block={block}
        disabled={!onDelete}
        destructive
        onClick={onDelete}
      />
    </>
  );
}

export type TableMenuAction =
  | "open-in-sql-editor"
  | "refresh"
  | "copy-link"
  | "rename"
  | "edit-description"
  | "delete";

export type TableTabHeaderProps = {
  layout: TabHeaderLayout;
  databaseName: string;
  schemaName: string;
  tableName: string;
  kind: "table" | "view";
  commentCount: number;
  /**
   * Why Rename table and Delete table can't run, if they can't. They are structure
   * edits, so pass TableScreen's structureEditBlock while its editBlock blocks rows only
   * (08 DE-13 5-1, 5-2).
   */
  editBlock?: DataEditBlock;
  onOpenComments?: () => void;
  /** Opens History as a Drawer tab (08 DH-02). */
  onOpenHistory?: () => void;
  onMenuAction?: (action: TableMenuAction) => void;
};

/** Tab Header of the Table tab (08 Table 탭). */
export function TableTabHeader({
  layout,
  databaseName,
  schemaName,
  tableName,
  kind,
  commentCount,
  editBlock,
  onOpenComments,
  onOpenHistory,
  onMenuAction,
}: TableTabHeaderProps) {
  return (
    <TabHeader
      layout={layout}
      path={[databaseName, schemaName]}
      current={{
        label: tableName,
        icon: kind === "view" ? <EyeIcon /> : <Table2Icon />,
      }}
      actions={
        <>
          <CommentsButton count={commentCount} onClick={onOpenComments} />
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label="History"
            onClick={onOpenHistory}
          >
            <HistoryIcon />
          </Button>
          <MoreMenu>
            <DropdownMenuItem
              onClick={() => onMenuAction?.("open-in-sql-editor")}
            >
              <CodeXmlIcon aria-hidden />
              Open in SQL editor
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onMenuAction?.("refresh")}>
              <RotateCwIcon aria-hidden />
              Refresh
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onMenuAction?.("copy-link")}>
              <LinkIcon aria-hidden />
              Copy link
            </DropdownMenuItem>
            {kind === "table" && (
              <TableStructureMenuItems
                block={editBlock}
                onRename={
                  onMenuAction ? () => onMenuAction("rename") : undefined
                }
                onEditDescription={
                  onMenuAction
                    ? () => onMenuAction("edit-description")
                    : undefined
                }
                onDelete={
                  onMenuAction ? () => onMenuAction("delete") : undefined
                }
              />
            )}
          </MoreMenu>
        </>
      }
    />
  );
}
