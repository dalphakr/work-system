import { Button } from "@work-system/ui/components/ui/button";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import { type ReactNode, useEffect, useId, useState } from "react";
import { RequestFrame, type RequestFrameProps } from "./request-frame";

export type PlanRequestDecision =
  | { action: "start"; version: number }
  | { action: "continue"; version: number; feedback: string };

export interface PlanRequestCardProps
  extends Omit<RequestFrameProps, "title" | "actions" | "children"> {
  version: number;
  /** Only the latest completed plan may start a turn or receive feedback. */
  isLatest?: boolean;
  /** The plan rendered by the Markdown presenter. */
  children: ReactNode;
  onDecide?: (decision: PlanRequestDecision) => void;
}

function PlanActions({
  version,
  onDecide,
}: Pick<PlanRequestCardProps, "version" | "onDecide">) {
  const fieldId = useId();
  const [feedback, setFeedback] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const canRespond = Boolean(onDecide);
  const locked = submitted || !canRespond;
  const changes = feedback.trim();

  // Once the owner takes over sending or retrying, its next pending state is authoritative.
  useEffect(() => {
    if (!canRespond) setSubmitted(false);
  }, [canRespond]);

  function decide(decision: PlanRequestDecision) {
    if (submitted || !onDecide) return;
    // The transcript supplies the acknowledged response; block a second click in the meantime.
    setSubmitted(true);
    onDecide(decision);
  }

  return (
    <form
      className="flex w-full min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (changes) decide({ action: "continue", version, feedback: changes });
      }}
    >
      <Field className="gap-1">
        <FieldLabel htmlFor={fieldId}>What should change?</FieldLabel>
        <Textarea
          id={fieldId}
          rows={2}
          required
          disabled={locked}
          value={feedback}
          onChange={(event) => setFeedback(event.currentTarget.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={locked}
          onClick={() => decide({ action: "start", version })}
        >
          Start implementation
        </Button>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={locked || !changes}
        >
          Continue planning
        </Button>
      </div>
    </form>
  );
}

/** Codex plan follow-up or a harness plan decision (04, 5-10). */
export function PlanRequestCard({
  id,
  version,
  isLatest = true,
  status = "pending",
  kindLabel = "Plan",
  sending,
  sendError,
  onRetry,
  onDecide,
  children,
  ...frame
}: PlanRequestCardProps) {
  const currentStatus = status === "pending" && !isLatest ? "expired" : status;
  const pending = currentStatus === "pending";
  return (
    <RequestFrame
      {...frame}
      id={id}
      title={
        <>
          Review plan{" "}
          <span className="text-xs font-normal text-muted-foreground">
            Version {version}
          </span>
        </>
      }
      kindLabel={kindLabel}
      status={currentStatus}
      sending={pending && sending}
      sendError={pending ? sendError : undefined}
      onRetry={pending && !sending ? onRetry : undefined}
      actions={
        pending && (
          <PlanActions
            key={`${id}:${version}`}
            version={version}
            onDecide={sending || sendError ? undefined : onDecide}
          />
        )
      }
    >
      <ThreadBody className="overflow-x-auto">{children}</ThreadBody>
    </RequestFrame>
  );
}
