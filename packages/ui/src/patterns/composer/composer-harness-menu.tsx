import { Popover } from "@base-ui/react/popover";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { XIcon } from "lucide-react";
import { type RefObject, useRef } from "react";
import type { ComposerSlashOption } from "./composer-slash-menu";

export interface ComposerHarnessReviewTarget {
  /** A target the host can resolve for this Review action. */
  id: string;
  label: string;
  description?: string;
}

interface HarnessActionDetails {
  /** Stable identity in the session's advertised action list. */
  id: string;
  name: string;
  description: string;
  source: string;
  available: boolean;
  unavailableReason?: string;
}

export type ComposerHarnessAction = HarnessActionDetails &
  (
    | { kind: "skill"; path: string; slash?: never }
    /** Claude initialize.commands entry. Map the advertised /compact to compact-context. */
    | {
        kind: "command" | "skill";
        slash: `/${string}`;
        command?: never;
        path?: never;
      }
    | {
        kind: "command";
        command: "review";
        targets: readonly ComposerHarnessReviewTarget[];
        slash?: never;
      }
    | { kind: "command"; command: "compact-context" | "other"; slash?: never }
  );

export type ComposerHarnessSkillInput =
  | { type: "skill"; name: string; path: string; slash?: never }
  | { type: "skill"; name: string; slash: `/${string}`; path?: never };

export interface ComposerHarnessMenuProps {
  /** Local execution capability, including before a run exists. */
  isExecutionDevice: boolean;
  /** Replace the selected harness's catalog on a capability or command-list change. */
  actions: readonly ComposerHarnessAction[];
  reviewActionId?: string | null;
  onReviewActionChange?: (id: string | null) => void;
  onReview?: (actionId: string, targetId: string) => void;
  onCompactContext?: (actionId: string) => void;
  onCommand?: (actionId: string) => void;
  /** Run an advertised Claude command without adding it to the prompt. */
  onRunSlash?: (actionId: string, slash: string) => void;
}

/** Operations bound by the editor to the currently displayed slash range. */
export interface ComposerSlashRange {
  /** Delete just this trigger and its query. Return false when the picker is no longer current. */
  clear: () => boolean;
  /** Replace exactly that range with an inline skill chip in one undoable edit. */
  insertSkill: (skill: ComposerHarnessSkillInput) => void;
}

export interface ComposerEditorSlashMenu {
  /** Combine these rows with the editor's own Blocks, then filter all rows with the same query. */
  getOptions: (range: ComposerSlashRange) => ComposerSlashOption[];
}

function commandHandler(
  action: ComposerHarnessAction,
  {
    onCompactContext,
    onRunSlash,
    onReview,
    onReviewActionChange,
    onCommand,
  }: ComposerHarnessMenuProps,
) {
  if (action.kind !== "command") return;
  if (action.slash !== undefined) {
    const slash = action.slash;
    if (!/^\/\S+$/u.test(slash)) return;
    if (slash.toLowerCase() === "/compact") {
      return onCompactContext && (() => onCompactContext(action.id));
    }
    return onRunSlash && (() => onRunSlash(action.id, slash));
  }
  switch (action.command) {
    case "review":
      if (onReview && onReviewActionChange && action.targets.length)
        return () => onReviewActionChange(action.id);
      return;
    case "compact-context":
      return onCompactContext && (() => onCompactContext(action.id));
    case "other":
      return onCommand && (() => onCommand(action.id));
  }
}

/** Normalize an advertised skill for the editor. The local runtime resolves it for execution. */
export function composerHarnessSkillInput(
  action: ComposerHarnessAction,
): ComposerHarnessSkillInput | undefined {
  if (action.kind !== "skill") return;
  if (action.slash === undefined)
    return { type: "skill", name: action.name, path: action.path };
  if (/^\/\S+$/u.test(action.slash)) {
    return {
      type: "skill",
      name: action.name.replace(/^\//u, ""),
      slash: action.slash,
    };
  }
}

/** Build rows for the Markdown editor's existing slash picker (P-110, v0.1 04 4-15). */
export function harnessSlashOptions(
  menu: ComposerHarnessMenuProps,
  range: ComposerSlashRange,
): ComposerSlashOption[] {
  if (!menu.isExecutionDevice) return [];
  return menu.actions.map((action) => {
    const skill = composerHarnessSkillInput(action);
    const runCommand = commandHandler(action, menu);
    const disabled = !action.available || (!skill && !runCommand);
    return {
      id: `${action.kind}:${action.id}`,
      group: action.kind === "skill" ? "Skills" : "Commands",
      label: action.name,
      description: action.description,
      keywords: action.slash ? [action.slash] : undefined,
      source: action.source,
      disabled,
      unavailableReason: action.unavailableReason,
      onSelect() {
        if (disabled) return;
        if (skill) range.insertSkill(skill);
        else if (runCommand && range.clear()) runCommand();
      },
    };
  });
}

/** Sent prompts need only the saved name. The editor supplies removal in a draft. */
export function ComposerSkillChip({
  skill,
  onRemove,
}: {
  skill: ComposerHarnessSkillInput | Pick<ComposerHarnessSkillInput, "name">;
  onRemove?: () => void;
}) {
  return (
    <Badge
      variant="secondary"
      data-slot="composer-skill-chip"
      contentEditable={false}
      className="max-w-full align-baseline"
    >
      <span className="min-w-0 truncate">{skill.name}</span>
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${skill.name}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRemove}
        >
          <XIcon aria-hidden />
        </Button>
      )}
    </Badge>
  );
}

/** Review starts only after the member chooses a currently advertised target. */
export function ComposerReviewTargets({
  menu,
  anchorRef,
}: {
  menu: ComposerHarnessMenuProps;
  anchorRef: RefObject<HTMLElement | null>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const active = menu.actions.find(
    (action) => action.id === menu.reviewActionId,
  );
  const review =
    active?.kind === "command" &&
    active.command === "review" &&
    active.available
      ? active
      : undefined;
  const close = () => menu.onReviewActionChange?.(null);
  return (
    <Popover.Root
      open={menu.reviewActionId != null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      modal={false}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchorRef}
          side="top"
          align="start"
          sideOffset={4}
          className="isolate z-50 w-80 max-w-(--anchor-width)"
        >
          <Popover.Popup
            aria-label="Review target"
            initialFocus={inputRef}
            className="flex max-h-(--available-height) flex-col overflow-hidden rounded-xl bg-popover shadow-md ring-1 ring-border"
          >
            <Command label="Review target" loop className="min-h-0">
              <CommandInput
                ref={inputRef}
                placeholder="Search review targets"
              />
              <CommandList label="Review targets">
                <CommandEmpty>
                  {review && menu.onReview
                    ? "No matching review targets"
                    : "Review is unavailable"}
                </CommandEmpty>
                {review &&
                  menu.onReview &&
                  review.targets.map((target) => (
                    <CommandItem
                      key={target.id}
                      value={target.id}
                      keywords={[target.label, target.description ?? ""]}
                      onSelect={() => {
                        menu.onReview?.(review.id, target.id);
                        close();
                      }}
                    >
                      <span className="min-w-0">
                        <span className="block">{target.label}</span>
                        {target.description && (
                          <span className="block text-xs text-muted-foreground">
                            {target.description}
                          </span>
                        )}
                      </span>
                    </CommandItem>
                  ))}
              </CommandList>
            </Command>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
