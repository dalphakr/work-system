import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@work-system/ui/components/ui/context-menu";
import { useDeviceFileLabels } from "@work-system/ui/patterns/files/device-labels";
import {
  FolderOpenIcon,
  FolderPlusIcon,
  LinkIcon,
  ListTodoIcon,
  LogOutIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";

export type ProjectMenuItemsProps = {
  /**
   * linked: Reveal in Finder. unlinked: Link local folder.
   * unavailable: Link local folder, disabled in the browser (LF-02).
   */
  localFolder: "linked" | "unlinked" | "unavailable";
  hasCurrentIssue: boolean;
  /** The owner can't leave (PJ-11). */
  canLeave: boolean;
  onOpenIssues?: () => void;
  onLinkLocalFolder?: () => void;
  onRevealLocalFolder?: () => void;
  onClearCurrentIssue?: () => void;
  onOpenSettings?: () => void;
  onCopyLink?: () => void;
  /** Leaves a public project right away. A private one opens the Leave Alert Dialog first. */
  onLeave?: () => void;
};

/** Shared project actions for HomeMenu's dropdown and context menu (03 PJ-18). */
export function ProjectMenuItems({
  localFolder,
  hasCurrentIssue,
  canLeave,
  onOpenIssues,
  onLinkLocalFolder,
  onRevealLocalFolder,
  onClearCurrentIssue,
  onOpenSettings,
  onCopyLink,
  onLeave,
}: ProjectMenuItemsProps) {
  const labels = useDeviceFileLabels();
  return (
    <>
      <ContextMenuItem onClick={onOpenIssues}>
        <ListTodoIcon aria-hidden />
        Open issues
      </ContextMenuItem>
      {localFolder === "linked" ? (
        <ContextMenuItem onClick={onRevealLocalFolder}>
          <FolderOpenIcon aria-hidden />
          {labels.reveal}
        </ContextMenuItem>
      ) : (
        <ContextMenuItem
          disabled={localFolder === "unavailable"}
          onClick={onLinkLocalFolder}
        >
          <FolderPlusIcon aria-hidden />
          Link local folder
        </ContextMenuItem>
      )}
      {hasCurrentIssue && (
        <ContextMenuItem onClick={onClearCurrentIssue}>
          <XIcon aria-hidden />
          Clear current issue
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onOpenSettings}>
        <SettingsIcon aria-hidden />
        Project settings
      </ContextMenuItem>
      <ContextMenuItem onClick={onCopyLink}>
        <LinkIcon aria-hidden />
        Copy link
      </ContextMenuItem>
      {canLeave && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={onLeave}>
            <LogOutIcon aria-hidden />
            Leave project
          </ContextMenuItem>
        </>
      )}
    </>
  );
}
