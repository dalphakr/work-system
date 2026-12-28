import { useLayoutEffect, useRef } from "react";
import { EditIssue } from "./post-issue";
import type { WorkspaceUI } from "./workspace";

type Field =
  | "Title"
  | "Priority"
  | "Status"
  | "Due date"
  | "Assignee"
  | "Remove issue";

// Keep one editor and one recovery snapshot. Each shortcut enters its
// corresponding control without sending a request or discarding other edits.
export function openIssueEditor(
  ui: WorkspaceUI,
  threadId: string,
  field?: Field,
) {
  ui.show("Edit issue", <IssueEntry threadId={threadId} field={field} />, {
    large: true,
    nested: true,
  });
}

function IssueEntry({ threadId, field }: { threadId: string; field?: Field }) {
  const entry = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = entry.current;
    if (!field || !root) return;
    const frame = requestAnimationFrame(() => {
      if (!root.isConnected || root.closest("[hidden]")) return;
      const control =
        field === "Remove issue"
          ? Array.from(root.querySelectorAll("button")).find(
              (button) => button.textContent === field,
            )
          : Array.from(root.querySelectorAll("label")).find(
              (label) => label.firstChild?.textContent?.trim() === field,
            )?.control;
      if (!control) return;
      control.focus({ preventScroll: true });
      control.scrollIntoView({ block: "nearest" });
      if (field === "Title" && control instanceof HTMLInputElement)
        control.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [field]);
  return (
    <div ref={entry} className="m-issue-entry">
      <EditIssue threadId={threadId} />
    </div>
  );
}
