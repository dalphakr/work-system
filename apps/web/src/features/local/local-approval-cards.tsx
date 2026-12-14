import { ApprovalCard } from "@work-system/ui/patterns/agent/approval-card";
import { useRef, useState } from "react";
import { localCommand } from "./client";

type Decision = "allow" | "deny" | "session";
const decisionOrder: readonly Decision[] = ["allow", "session", "deny"];
type PendingApproval = {
  id: string;
  target: string;
  decisions?: Decision[];
  turnScoped?: boolean;
};
type Props = {
  threadId: string;
  memberId: string;
  approvals: readonly PendingApproval[];
  onResolved: () => unknown;
};

export function LocalApprovalCards({ approvals, ...props }: Props) {
  return (
    <>
      {approvals.map((approval) => (
        <LocalApproval
          key={JSON.stringify([props.memberId, props.threadId, approval.id])}
          approval={approval}
          {...props}
        />
      ))}
    </>
  );
}

function LocalApproval({
  threadId,
  memberId,
  approval,
  onResolved,
}: Omit<Props, "approvals"> & { approval: PendingApproval }) {
  const pending = useRef(false);
  const [sending, setSending] = useState(false);
  const [answered, setAnswered] = useState<Decision>();
  const [error, setError] = useState<{ message: string; decision: Decision }>();
  const choices = decisionOrder.filter((id) =>
    approval.decisions ? approval.decisions.includes(id) : id !== "session",
  );
  async function respond(decision: Decision) {
    if (pending.current || !choices.includes(decision)) return;
    pending.current = true;
    setSending(true);
    setError(undefined);
    try {
      await localCommand("local.agent.approve", {
        threadId,
        expectedMemberId: memberId,
        requestId: approval.id,
        decision,
      });
    } catch (e) {
      pending.current = false;
      setSending(false);
      setError({
        message:
          e instanceof Error && e.message
            ? e.message
            : "The approval could not be sent.",
        decision,
      });
      return;
    }
    // A refresh failure must never repeat an approval that was already accepted.
    setAnswered(decision);
    setSending(false);
    await onResolved();
  }
  return (
    <ApprovalCard
      id={approval.id}
      request={{ type: "local", target: approval.target }}
      choices={choices.map((id) => ({
        id,
        intent: id === "deny" ? "deny" : "allow",
        oneTime: id === "allow" && !approval.turnScoped,
        label:
          id === "deny"
            ? "Deny"
            : id === "session"
              ? "Allow for this session"
              : approval.turnScoped
                ? "Allow for this turn"
                : "Allow once",
      }))}
      status={answered ? "answered" : "pending"}
      resolution={answered === "deny" ? "Denied" : "Allowed"}
      sending={sending}
      sendError={error?.message}
      onRetry={
        error && choices.includes(error.decision)
          ? () => void respond(error.decision)
          : undefined
      }
      onDecide={({ choiceId }) => {
        const decision = choices.find((id) => id === choiceId);
        if (decision) void respond(decision);
      }}
    />
  );
}
