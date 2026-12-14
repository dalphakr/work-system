import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { TriangleAlertIcon } from "lucide-react";
import type { AgentPermission } from "./agents-screen";

/** Action groups of changes other people see (v0.1 04, rule 9-7). */
export type WorkSystemActionGroup =
  | "posts"
  | "issues_prs"
  | "channels"
  | "projects"
  | "local_git"
  | "workspace"
  | "data"
  | "plugin_tools";

/** The approval setting of one action group (rule 9-13). New agents start with `ask` everywhere. */
export type WorkSystemActionSetting = "ask" | "always_allow" | "never";

export type WorkSystemActionSettings = Record<
  WorkSystemActionGroup,
  WorkSystemActionSetting
>;

export interface WorkSystemActionsDialogContentProps {
  agentName: string;
  /** With `full-access`, an Alert says that actions set to Ask run without approval. */
  permission: AgentPermission;
  settings: WorkSystemActionSettings;
  onSettingChange?: (
    group: WorkSystemActionGroup,
    setting: WorkSystemActionSetting,
  ) => void;
  /** Saves the settings on this device. They apply from the next run (rule 9-13). */
  onSave?: () => void;
  saving?: boolean;
  /** Saving failed. true shows the first sentence alone. A string replaces it with the first sentence and the reason (P-257). */
  saveFailed?: boolean | string;
}

/** The rows in the order of rule 9-7. */
export const workSystemActionGroups: ReadonlyArray<{
  group: WorkSystemActionGroup;
  name: string;
  description: string;
}> = [
  {
    group: "posts",
    name: "Posts",
    description:
      "Public posts and replies, shares, reactions, publishing, and deleting",
  },
  {
    group: "issues_prs",
    name: "Issues and pull requests",
    description: "Issue changes, publishing and merging pull requests, reviews",
  },
  {
    group: "channels",
    name: "Channels and conversations",
    description:
      "Creating, archiving, joining, and leaving channels and group DMs",
  },
  {
    group: "projects",
    name: "Projects",
    description: "Creating projects and changing their settings and members",
  },
  {
    group: "local_git",
    name: "Local folder and Git",
    description:
      "Current issue, branches, commits, and pushes on this computer",
  },
  {
    group: "workspace",
    name: "Workspace admin",
    description:
      "Invitations, roles, your profile, plugins, and workspace models",
  },
  {
    group: "data",
    name: "Structured Data",
    description: "Applying changes to original data and database settings",
  },
  {
    group: "plugin_tools",
    name: "Plugin tools",
    description: "Plugin tools that change data",
  },
];

const settingItems: ReadonlyArray<{
  value: WorkSystemActionSetting;
  label: string;
}> = [
  { value: "ask", label: "Ask" },
  { value: "always_allow", label: "Always allow" },
  { value: "never", label: "Never" },
];

/**
 * Approval settings per action group for one local agent (v0.1 04, Work System
 * actions Dialog, rules 9-7 and 9-13). Put it in a Dialog.
 */
export function WorkSystemActionsDialogContent({
  agentName,
  permission,
  settings,
  onSettingChange,
  onSave,
  saving = false,
  saveFailed = false,
}: WorkSystemActionsDialogContentProps) {
  return (
    <DialogContent
      data-slot="work-system-actions-dialog"
      className="max-h-11/12 sm:max-w-140"
    >
      <DialogHeader>
        <DialogTitle>Work System actions for {agentName}</DialogTitle>
        <DialogDescription>
          Reading, searching, private work, and your own read and follow status
          don't need approval.
        </DialogDescription>
        <p className="text-sm text-muted-foreground">
          These settings apply to Work System tools. With Full access, an agent
          can still run git and gh in the terminal.
        </p>
      </DialogHeader>
      <DialogBody className="@container/actions flex min-h-0 flex-col gap-3 overflow-y-auto">
        {permission === "full-access" && (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>
              This agent has full access. Actions set to Ask run without
              approval.
            </AlertTitle>
          </Alert>
        )}
        <ul className="flex flex-col divide-y">
          {workSystemActionGroups.map(({ group, name, description }) => (
            <li
              key={group}
              data-slot="work-system-action"
              className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 @md/actions:flex-row @md/actions:items-center @md/actions:gap-4"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{name}</span>
                <span className="text-sm text-muted-foreground">
                  {description}
                </span>
              </div>
              <Select
                items={settingItems}
                value={settings[group]}
                onValueChange={(value) => {
                  const item = settingItems.find(
                    (candidate) => candidate.value === value,
                  );
                  if (item) onSettingChange?.(group, item.value);
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={name}
                  className="w-36 shrink-0"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {settingItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </li>
          ))}
        </ul>
        {saveFailed && (
          <p role="alert" className="text-sm text-destructive">
            {typeof saveFailed === "string"
              ? saveFailed
              : "Couldn't save changes."}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={saving} onClick={onSave}>
          {saving && <Spinner />}
          Save
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
