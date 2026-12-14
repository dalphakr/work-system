import { Button } from "@work-system/ui/components/ui/button";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { cn } from "@work-system/ui/lib/utils";
import { Fragment, type KeyboardEvent, useId, useState } from "react";

export interface ApprovalChoice {
  /** Opaque per-request key. Two rules with different hosts can have the same intent. */
  id: string;
  intent: "allow" | "deny" | "stop" | "rule";
  label: string;
  /** Highlight only a grant known to cover this one call, never a wider scope. */
  oneTime?: boolean;
  /** Show the exact command prefix or network rule supplied by the harness. */
  description?: string;
}

export interface ApprovalChoicesProps {
  choices: readonly ApprovalChoice[];
  allowFeedback: boolean;
  canGrant: boolean;
  /** `row` lays out a few short answers as buttons that wrap at narrow widths. */
  layout?: "list" | "row";
  onChoose?: (choice: ApprovalChoice, feedback?: string) => void;
}

export function ApprovalChoices({
  choices,
  allowFeedback,
  canGrant,
  layout = "list",
  onChoose,
}: ApprovalChoicesProps) {
  const feedbackId = useId();
  const [feedback, setFeedback] = useState("");
  const denyIndex = allowFeedback
    ? choices.findIndex((choice) => choice.intent === "deny")
    : -1;
  const primaryIndex =
    onChoose && canGrant
      ? choices.findIndex(
          (choice) => choice.intent === "allow" && choice.oneTime,
        )
      : -1;
  function choose(choice: ApprovalChoice) {
    if (choice.intent === "allow" && !canGrant) return;
    onChoose?.(
      choice,
      denyIndex >= 0 && choice.intent === "deny"
        ? feedback.trim() || undefined
        : undefined,
    );
  }
  function onShortcut(event: KeyboardEvent<HTMLFieldSetElement>) {
    // Multiple cards can be waiting. Only the one containing keyboard focus handles digits.
    if (
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof HTMLButtonElement) ||
      event.defaultPrevented
    )
      return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const buttons = Array.from(
        event.currentTarget.querySelectorAll("button:not(:disabled)"),
      );
      const index = buttons.indexOf(event.target);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = buttons[(index + step + buttons.length) % buttons.length];
      event.preventDefault();
      if (next instanceof HTMLButtonElement) next.focus();
      return;
    }
    if (!/^[1-9]$/.test(event.key)) return;
    const button =
      event.currentTarget.querySelectorAll("button")[Number(event.key) - 1];
    if (button && !button.disabled) {
      event.preventDefault();
      button.focus();
    }
  }
  const list = layout === "list";
  return (
    <fieldset
      aria-label="Available responses"
      onKeyDown={onShortcut}
      className={cn(
        "flex w-full min-w-0 gap-y-1",
        list ? "flex-col" : "flex-wrap gap-x-2",
      )}
    >
      {choices.map((choice, index) => {
        const primary = index === primaryIndex;
        const shortcut = index < 9 ? String(index + 1) : undefined;
        const label =
          denyIndex >= 0 && feedback.trim() && choice.intent === "deny"
            ? "Deny and send"
            : choice.label;
        return (
          <Fragment key={choice.id}>
            <Button
              type="button"
              variant={primary ? "default" : "outline"}
              size="sm"
              className={cn(
                "h-8 rounded-md px-3 leading-5",
                list &&
                  "h-auto min-h-8 w-full justify-start gap-2 py-1 text-left whitespace-normal",
                !primary &&
                  "font-normal text-foreground hover:bg-accent focus:bg-accent dark:hover:bg-accent dark:focus:bg-accent",
              )}
              disabled={!onChoose || (!canGrant && choice.intent === "allow")}
              aria-keyshortcuts={shortcut}
              onClick={() => choose(choice)}
            >
              {list && shortcut && (
                <Kbd
                  aria-hidden="true"
                  className={cn(
                    "shrink-0",
                    primary &&
                      "bg-primary-foreground/20 text-primary-foreground",
                  )}
                >
                  {shortcut}
                </Kbd>
              )}
              {list ? (
                <span className="flex min-w-0 flex-col wrap-anywhere">
                  <span>{label}</span>
                  {choice.description && (
                    <span
                      className={cn(
                        "text-xs font-normal",
                        !primary && "text-muted-foreground",
                      )}
                    >
                      {choice.description}
                    </span>
                  )}
                </span>
              ) : (
                label
              )}
            </Button>
            {index === denyIndex && (
              <div className="flex w-full min-w-0 flex-col gap-1">
                <label
                  htmlFor={feedbackId}
                  className={cn(
                    "border-l border-transparent text-xs text-muted-foreground",
                    list && shortcut ? "pl-10" : "pl-3",
                  )}
                >
                  What should the agent do instead?
                </label>
                <Textarea
                  id={feedbackId}
                  rows={1}
                  className="min-h-8 text-sm"
                  value={feedback}
                  onChange={(event) => setFeedback(event.target.value)}
                />
              </div>
            )}
          </Fragment>
        );
      })}
    </fieldset>
  );
}
