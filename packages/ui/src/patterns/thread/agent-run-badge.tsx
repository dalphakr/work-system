import { Badge } from "@work-system/ui/components/ui/badge";
import {
  CircleAlertIcon,
  MessageCircleQuestionMarkIcon,
  ShieldQuestionMarkIcon,
} from "lucide-react";
import type { AgentRunStatus } from "./agent-reply";

export interface PendingRequestCounts {
  approvals: number;
  questions: number;
}

/** The same badges accompany the row's Private badge and the tab title. */
export function AgentRunBadge({
  status,
  pending,
  statusIconShown = false,
}: {
  /** Activity already identifies the current run state at the start of the row. */
  statusIconShown?: boolean;
  status: AgentRunStatus;
  pending?: PendingRequestCounts;
}) {
  if (status === "failed")
    return (
      <Badge variant="destructive">
        {!statusIconShown && <CircleAlertIcon />}
        Failed
      </Badge>
    );
  if (status === "completed" || status === "interrupted") return null;
  return (
    <span className="inline-flex items-center gap-1 in-data-[layout=drawer]:flex-col in-data-[layout=drawer]:items-start in-data-[layout=narrow]:flex-col in-data-[layout=narrow]:items-start">
      {(status === "queued" || status === "running") && (
        <Badge variant="secondary">Working</Badge>
      )}
      {(status === "waiting_approval" || (pending?.approvals ?? 0) > 0) && (
        <Badge variant="amber">
          {(!statusIconShown || status !== "waiting_approval") && (
            <ShieldQuestionMarkIcon />
          )}
          Needs approval
        </Badge>
      )}
      {(status === "waiting_input" || (pending?.questions ?? 0) > 0) && (
        <Badge variant="blue">
          {(!statusIconShown || status !== "waiting_input") && (
            <MessageCircleQuestionMarkIcon />
          )}
          Needs your answer
        </Badge>
      )}
    </span>
  );
}
