import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import { ArrowRightIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import type { ApprovalPropertyChange } from "./approval-card";
import { type ApprovalChoice, ApprovalChoices } from "./approval-choices";
import { RequestFrame } from "./request-frame";

export type CloudAgentRequestStatus =
  | "pending"
  | "allowed"
  | "denied"
  | "canceled";

/**
 * A merge, delete, archive, or manage action a cloud agent asks for in the thread (P-134, 04 rule 9-17).
 * The card is attached to the agent's post. Every member who can read the thread sees it,
 * and only members with the permission the action needs answer it.
 */
export interface CloudAgentApprovalCardProps {
  id: string;
  /** The action as a question, for example "Merge PRA-002?". */
  title: string;
  /** Action group from Work System actions (04 rule 9-7), for example "Pull requests". */
  group: string;
  /** The member whose mention led to this request. */
  requestedBy: string;
  /** The pull request, post, or file the action applies to. */
  target?: ReactNode;
  changes?: readonly ApprovalPropertyChange[];
  /** People and channels the action reaches. */
  affected?: readonly string[];
  /** The agent's reason for the action. */
  reason?: string;
  /**
   * A name the decider types before Allow turns on, such as the project name of a
   * permanent project deletion (04 rule 9-17, P-277). Shown only to members who can decide.
   */
  confirmName?: string;
  status?: CloudAgentRequestStatus;
  /** Whether the viewer has the permission the action needs. */
  canDecide: boolean;
  /** Shown instead of the buttons when the viewer can't answer, for example "Waiting for a member who can merge pull requests in Project A." */
  waitingFor?: string;
  respondedBy?: string;
  /** Relative response time. */
  respondedAt?: string;
  /** Exact date and time in the viewer's time zone, shown on hover or focus. */
  respondedAtTitle?: string;
  /** The allowed action didn't complete, for example "Couldn't merge PRA-003. Conflicts with main." */
  failure?: string;
  sending?: boolean;
  sendError?: string;
  onRetry?: () => void;
  onAllow?: () => void;
  onDeny?: () => void;
  className?: string;
}

const choices: readonly ApprovalChoice[] = [
  { id: "allow", intent: "allow", label: "Allow", oneTime: true },
  { id: "deny", intent: "deny", label: "Deny" },
];

const frameStatus = {
  pending: "pending",
  allowed: "answered",
  denied: "answered",
  canceled: "canceled",
} as const;

export function CloudAgentApprovalCard({
  id,
  title,
  group,
  requestedBy,
  target,
  changes,
  affected,
  reason,
  confirmName,
  status = "pending",
  canDecide,
  waitingFor,
  respondedBy,
  respondedAt,
  respondedAtTitle,
  failure,
  sending,
  sendError,
  onRetry,
  onAllow,
  onDeny,
  className,
}: CloudAgentApprovalCardProps) {
  const inputId = useId();
  const [typedName, setTypedName] = useState("");
  const askName =
    confirmName !== undefined && canDecide && status === "pending";
  const nameConfirmed = !askName || typedName === confirmName;
  function choose(choice: ApprovalChoice) {
    if (choice.intent === "allow") onAllow?.();
    else onDeny?.();
  }
  return (
    <RequestFrame
      id={id}
      title={title}
      status={frameStatus[status]}
      kindLabel={group}
      source={`Requested by ${requestedBy}`}
      resolution={status === "denied" ? "Denied" : "Allowed"}
      respondedBy={respondedBy}
      respondedAt={respondedAt}
      respondedAtTitle={respondedAtTitle}
      sending={sending}
      sendError={sendError}
      onRetry={onRetry}
      className={className}
      actions={
        canDecide ? (
          <ApprovalChoices
            choices={choices}
            canGrant={nameConfirmed}
            layout="row"
            allowFeedback={false}
            onChoose={onAllow || onDeny ? choose : undefined}
          />
        ) : (
          waitingFor && (
            <p className="text-sm text-muted-foreground">{waitingFor}</p>
          )
        )
      }
      outcome={
        failure &&
        status === "allowed" && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {failure}
          </p>
        )
      }
    >
      {target && (
        <div className="min-w-0 rounded-md border px-3 py-2 text-sm wrap-anywhere">
          {target}
        </div>
      )}
      {changes && changes.length > 0 && (
        <dl className="flex flex-col gap-1 text-sm">
          {changes.map((change) => (
            <div
              key={change.property}
              className="flex flex-wrap items-center gap-x-2"
            >
              <dt className="min-w-20 text-muted-foreground">
                {change.property}
              </dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-x-2 wrap-anywhere">
                <span className="text-muted-foreground">
                  {change.from ?? "None"}
                </span>
                <ArrowRightIcon aria-label="to" className="size-3.5 shrink-0" />
                {change.to}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {affected && affected.length > 0 && (
        <Detail label="Affects">{affected.join(", ")}</Detail>
      )}
      {reason && <Detail label="Reason">{reason}</Detail>}
      {askName && (
        <Field>
          <FieldLabel htmlFor={inputId} className="wrap-anywhere">
            Type {confirmName} to confirm.
          </FieldLabel>
          <Input
            id={inputId}
            value={typedName}
            autoComplete="off"
            spellCheck={false}
            disabled={sending}
            onChange={(event) => setTypedName(event.target.value)}
          />
        </Field>
      )}
    </RequestFrame>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <p className="whitespace-pre-wrap wrap-anywhere">{children}</p>
    </div>
  );
}

export function CloudPostTarget({
  author,
  channel,
  postedAt,
  excerpt,
  moreLines,
}: {
  author: string;
  channel: string;
  postedAt: string;
  excerpt: string;
  moreLines?: number;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs text-muted-foreground wrap-anywhere">
        {author} in {channel} ·{" "}
        <time dateTime={postedAt}>{formatExactDateTime(postedAt)}</time>
      </span>
      <span className="wrap-anywhere">{excerpt}</span>
      {!!moreLines && (
        <span className="text-xs text-muted-foreground">
          {moreLines} more {moreLines === 1 ? "line" : "lines"}
        </span>
      )}
    </div>
  );
}
