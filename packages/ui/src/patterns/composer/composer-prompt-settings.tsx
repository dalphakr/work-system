import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Toggle } from "@work-system/ui/components/ui/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import type { AgentPermission } from "@work-system/ui/screens/ai-models/agents-screen";
import { ClipboardCheckIcon, ShieldAlertIcon, ShieldIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ComposerContextUsageProps } from "./composer-context-usage";
import type { ComposerSlashRange } from "./composer-harness-menu";
import type { ComposerSlashOption } from "./composer-slash-menu";

export type {
  ComposerContextUsageProps,
  ComposerUsageLimitWindow,
  ComposerUsageWarning,
} from "./composer-context-usage";

export type ComposerPermissionMode = AgentPermission;

/**
 * How far the toolbar has folded its labels to stay on one row, measured from its own width.
 * `condensed` shortens Context to a percentage and Send to channel to an icon. `icons` also folds
 * the permission mode, Plan mode and Private. `minimal` leaves Context as the ring alone. `tight`
 * also folds the send button's label into its icon.
 */
export type ComposerToolbarDensity =
  | "full"
  | "condensed"
  | "icons"
  | "minimal"
  | "tight";

export const composerToolbarDensities: readonly ComposerToolbarDensity[] = [
  "full",
  "condensed",
  "icons",
  "minimal",
  "tight",
];

/** True when this density keeps text labels on the permission mode and Plan mode. */
export function showsSettingLabels(density: ComposerToolbarDensity) {
  return density === "full" || density === "condensed";
}

export interface ComposerPromptSettingsProps {
  /** Toggled from the editor's `/` menu. The toolbar shows it only while it's on. */
  planMode: boolean;
  onPlanModeChange: (enabled: boolean) => void;
  /** The thread's current value, initialized by the caller from the Agent default. */
  permissionMode: ComposerPermissionMode;
  onPermissionModeChange: (value: ComposerPermissionMode) => void;
  /** The harness policy rejected Full access on this device. */
  fullAccessUnavailable?: boolean;
  /** The draft settings differ from those fixed for the in-flight run. */
  appliesToNextRun?: boolean;
  contextUsage?: ComposerContextUsageProps;
}

const permissionLabels: Record<ComposerPermissionMode, string> = {
  ask: "Ask when needed",
  "full-access": "Full access",
};

/** The Plan mode row in the editor's slash menu, after the harness commands. */
export function planModeSlashOption(
  {
    planMode,
    onPlanModeChange,
  }: Pick<ComposerPromptSettingsProps, "planMode" | "onPlanModeChange">,
  range: ComposerSlashRange,
): ComposerSlashOption {
  return {
    id: "work-system:plan-mode",
    group: "Commands",
    label: planMode ? "Turn off Plan mode" : "Plan mode",
    description: "Plan before making changes.",
    keywords: ["plan"],
    onSelect() {
      if (range.clear()) onPlanModeChange(!planMode);
    },
  };
}

/** Shown in the toolbar only while Plan mode is on. Pressing it turns Plan mode off. */
export function ComposerPlanModeToggle({
  density,
  onPlanModeChange,
}: Pick<ComposerPromptSettingsProps, "onPlanModeChange"> & {
  density: ComposerToolbarDensity;
}) {
  const showLabel = showsSettingLabels(density);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            size="sm"
            pressed
            aria-label="Plan mode"
            onPressedChange={(pressed) => onPlanModeChange(pressed)}
          />
        }
      >
        <ClipboardCheckIcon aria-hidden data-icon="inline-start" />
        {showLabel && "Plan mode"}
      </TooltipTrigger>
      <TooltipContent>Plan mode is on. Click to turn it off.</TooltipContent>
    </Tooltip>
  );
}

/** Mount outside the focus-only context bar so Full access stays visible (P-103). */
export function ComposerPermissionMenu({
  density,
  permissionMode,
  onPermissionModeChange,
  fullAccessUnavailable = false,
  policyNoticeId,
}: Pick<
  ComposerPromptSettingsProps,
  "permissionMode" | "onPermissionModeChange" | "fullAccessUnavailable"
> & {
  density: ComposerToolbarDensity;
  /** The visible "Full access is unavailable" notice. */
  policyNoticeId?: string;
}) {
  const [consentOpen, setConsentOpen] = useState(false);
  const showConsent = consentOpen && !fullAccessUnavailable;
  const permissionTrigger = useRef<HTMLButtonElement>(null);
  const cancelConsent = useRef<HTMLButtonElement>(null);
  const fullAccess = permissionMode === "full-access";
  const PermissionIcon = fullAccess ? ShieldAlertIcon : ShieldIcon;
  const label = permissionLabels[permissionMode];
  const showLabel = showsSettingLabels(density);
  const describedBy = fullAccessUnavailable ? policyNoticeId : undefined;

  useEffect(() => {
    if (fullAccessUnavailable) setConsentOpen(false);
  }, [fullAccessUnavailable]);

  return (
    <>
      <DropdownMenu modal={false}>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                ref={permissionTrigger}
                render={
                  <Button
                    type="button"
                    size={showLabel ? "sm" : "icon-sm"}
                    variant="ghost"
                    aria-label={`Thread permissions, ${label}`}
                    aria-describedby={describedBy}
                    className={cn(
                      fullAccess &&
                        "bg-badge-amber text-badge-amber-foreground hover:bg-badge-amber",
                    )}
                  />
                }
              />
            }
          >
            <PermissionIcon aria-hidden />
            {showLabel && label}
          </TooltipTrigger>
          <TooltipContent>Thread permissions · {label}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          aria-label="Thread permissions"
          side="top"
          align="end"
          sideOffset={8}
          finalFocus={showConsent ? false : undefined}
          className="w-44 max-w-(--available-width)"
        >
          <DropdownMenuRadioGroup
            value={permissionMode}
            onValueChange={(next: unknown) => {
              if (next === permissionMode) return;
              if (next === "full-access" && !fullAccessUnavailable)
                setConsentOpen(true);
              if (next === "ask") onPermissionModeChange(next);
            }}
          >
            <DropdownMenuRadioItem value="ask" closeOnClick>
              {permissionLabels.ask}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem
              value="full-access"
              disabled={fullAccessUnavailable}
              aria-describedby={describedBy}
              closeOnClick
            >
              {permissionLabels["full-access"]}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={showConsent} onOpenChange={setConsentOpen}>
        <AlertDialogContent
          size="sm"
          initialFocus={cancelConsent}
          finalFocus={permissionTrigger}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Use full access?</AlertDialogTitle>
            <AlertDialogDescription>
              Full access allows commands, file changes, network access, and
              Work System changes without approval. Actions set to Never stay
              off.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelConsent}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              disabled={fullAccessUnavailable}
              onClick={() => {
                if (!showConsent) return;
                setConsentOpen(false);
                if (!fullAccess) onPermissionModeChange("full-access");
              }}
            >
              Use full access
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
