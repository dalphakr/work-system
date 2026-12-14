import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import type { KeyboardEvent, ReactNode } from "react";
import { acceptsRowShortcut } from "../conversations/row-shortcuts";

export const issueRowSelector = '[data-slot="issue-row"]';
export const issueTitleSelector = '[data-slot="issue-link"]';

const issueButtons = {
  status: 'button[aria-label^="Status: "]',
  priority: 'button[aria-label^="Priority: "]',
  assignee:
    'button[aria-label^="Assignee: "], button[aria-label="No assignee"]',
};

export function handleIssueShortcut(
  event: KeyboardEvent,
  row: HTMLElement,
  actions: { current?: () => void; assignee?: () => void; due?: () => void },
) {
  if (!acceptsRowShortcut(event.nativeEvent)) return;
  const key = event.key.toLowerCase();
  const action = event.shiftKey
    ? key === "s"
      ? issueButtons.status
      : key === "a"
        ? issueButtons.assignee
        : undefined
    : key === "p"
      ? issueButtons.priority
      : undefined;
  if (action) {
    const button = row.querySelector<HTMLButtonElement>(action);
    if (button && !button.disabled) {
      event.preventDefault();
      button.focus();
      button.click();
      return;
    }
  }
  const dedicated = event.shiftKey
    ? key === "a"
      ? actions.assignee
      : undefined
    : key === "c"
      ? actions.current
      : key === "d"
        ? actions.due
        : undefined;
  if (!dedicated) return;
  event.preventDefault();
  dedicated();
}

export function IssueShortcutPopover({
  rect,
  close,
  children,
}: {
  rect: DOMRect;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <PopoverTrigger
        render={
          <span
            aria-hidden
            className="fixed size-0"
            style={{ left: rect.left, top: rect.bottom }}
          />
        }
      />
      {children}
    </Popover>
  );
}
