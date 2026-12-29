import {
  type Issue,
  issuePriority,
  issueStatus,
} from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import { Dialog, DialogTrigger } from "@work-system/ui/components/ui/dialog";
import { Input } from "@work-system/ui/components/ui/input";
import {
  type IssuePullRequestStage,
  issuePriorityLabel,
  issueStatusLabel,
} from "@work-system/ui/patterns/issue/issue-types";
import { PencilIcon } from "lucide-react";
import { useId, useState } from "react";
import type { IssueEdits } from "./complete-issue";
import type { Connection } from "./data";
import { useProjectIssueStatusMenu } from "./issue-status-menu";
import { TabletForm } from "./tablet-review";

type Props = {
  p: Connection;
  issue: Issue;
  members: { id: string; name: string }[];
  pending: boolean;
  error?: string;
  stage?: IssuePullRequestStage;
  partial: boolean;
  update: (issue: Issue, fields: IssueEdits, done: () => void) => void;
};

export function TabletIssue(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!props.pending) setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="icon"
            variant="ghost"
            aria-label="Edit issue"
            disabled={props.pending}
          />
        }
      >
        <PencilIcon />
      </DialogTrigger>
      {open && <EditIssue {...props} close={() => setOpen(false)} />}
    </Dialog>
  );
}

function EditIssue({
  p,
  issue,
  members,
  pending,
  stage,
  partial,
  error,
  update,
  close,
}: Props & { close: () => void }) {
  // Only send dirty fields, including through the desktop merge confirmation.
  const titleId = useId();
  const dueId = useId();
  const [initial] = useState(issue);
  const [draft, setDraft] = useState(initial);
  const statusMenu = useProjectIssueStatusMenu({
    p,
    issue,
    stage,
    partial,
    onChange: () => {},
  });
  const blocked =
    statusMenu.completeBlockedReason ??
    (statusMenu.pullRequest === "draft"
      ? "Pull request is still a draft"
      : undefined);
  const fields: IssueEdits = {};
  if (draft.title.trim() !== initial.title) fields.title = draft.title.trim();
  if (draft.status !== initial.status) fields.status = draft.status;
  if (draft.priority !== initial.priority) fields.priority = draft.priority;
  if (draft.assigneeId !== initial.assigneeId)
    fields.assigneeId = draft.assigneeId;
  if (draft.dueDate !== initial.dueDate) fields.dueDate = draft.dueDate;
  const warning =
    fields.status === "completed"
      ? blocked
      : fields.status === "closed" && (stage === "draft" || stage === "open")
        ? "Closes the linked pull request"
        : fields.status === "need_review" && stage === "draft"
          ? "Marks the draft pull request as ready for review"
          : undefined;
  return (
    <TabletForm
      title={`Edit ${issue.identifier}`}
      submitLabel="Save"
      pending={pending}
      enabled={
        !!draft.title.trim() &&
        Object.keys(fields).length > 0 &&
        !(fields.status === "completed" && blocked)
      }
      error={error}
      onSubmit={() => update(issue, fields, close)}
    >
      <label htmlFor={titleId}>
        Title
        <Input
          id={titleId}
          disabled={pending}
          value={draft.title}
          maxLength={200}
          onChange={(e) => setDraft({ ...draft, title: e.currentTarget.value })}
        />
      </label>
      <label>
        Status
        <select
          disabled={pending}
          value={draft.status}
          onChange={(e) =>
            setDraft({
              ...draft,
              status: issueStatus.parse(e.currentTarget.value),
            })
          }
        >
          {issueStatus.options.map((s) => (
            <option key={s} value={s} disabled={s === "completed" && !!blocked}>
              {
                issueStatusLabel[
                  s === "in_progress"
                    ? "in-progress"
                    : s === "need_review"
                      ? "need-review"
                      : s
                ]
              }
            </option>
          ))}
        </select>
      </label>
      {warning && <p role="status">{warning}</p>}
      <label>
        Priority
        <select
          disabled={pending}
          value={draft.priority}
          onChange={(e) =>
            setDraft({
              ...draft,
              priority: issuePriority.parse(e.currentTarget.value),
            })
          }
        >
          {issuePriority.options.map((v) => (
            <option key={v} value={v}>
              {issuePriorityLabel[v]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Assignee
        <select
          disabled={pending}
          value={draft.assigneeId ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, assigneeId: e.currentTarget.value || null })
          }
        >
          {draft.assigneeId &&
            !members.some((m) => m.id === draft.assigneeId) && (
              <option value={draft.assigneeId} disabled>
                Current assignee
              </option>
            )}
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
          <option value="">No assignee</option>
        </select>
      </label>
      <label htmlFor={dueId}>
        Due date
        <Input
          id={dueId}
          type="date"
          disabled={pending}
          value={draft.dueDate ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, dueDate: e.currentTarget.value || null })
          }
        />
      </label>
    </TabletForm>
  );
}
