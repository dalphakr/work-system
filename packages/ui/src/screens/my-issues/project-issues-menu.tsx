import {
  DropdownMenuContent,
  DropdownMenuItem,
} from "@work-system/ui/components/ui/dropdown-menu";
import { LinkIcon, SettingsIcon } from "lucide-react";

export type ProjectIssuesMenuAction = "project-settings" | "copy-link";

/** More menu of the project's Issues tab header. */
export function ProjectIssuesMenuContent({
  onAction,
}: {
  onAction?: (action: ProjectIssuesMenuAction) => void;
}) {
  return (
    <DropdownMenuContent align="end" className="w-48">
      <DropdownMenuItem onClick={() => onAction?.("project-settings")}>
        <SettingsIcon aria-hidden />
        Project settings
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => onAction?.("copy-link")}>
        <LinkIcon aria-hidden />
        Copy link
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
