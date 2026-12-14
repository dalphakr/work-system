import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import {
  ArrowUpIcon,
  MessageCircleQuestionMarkIcon,
  ShieldQuestionMarkIcon,
} from "lucide-react";

export type ComposerAgentRunState =
  | "running"
  | "waiting_approval"
  | "waiting_input";

export interface ComposerPendingRequest {
  requestId: string;
  /** Approval includes permission and plan decisions. A form or question needs an answer. */
  kind: "approval" | "question";
  /** True while the expanded card intersects this thread pane. */
  inView: boolean;
}

export interface ComposerRequestNavigation {
  /** All unanswered cards, in work-log order. A folded card is outside the viewport. */
  pending: readonly ComposerPendingRequest[];
  /** Reveal the card in the work log and move keyboard focus to it. */
  onReveal: (requestId: string) => void;
}

/**
 * State of this AI thread's active run. Omit it when the run ends.
 * The Agent reply in the thread shows the run's progress (P-177). The composer only swaps
 * its send button for Stop while the input is empty.
 */
export interface ComposerAgentRun {
  state: ComposerAgentRunState;
  /** @deprecated The composer no longer shows the run's activity (P-177). The Agent reply does. */
  activity?: string;
  /** The device running the Agent, when viewing the run from elsewhere. */
  deviceName?: string;
  /** Available to the owner on the device running the Agent. Shown in place of Send while the input is empty. */
  onStop?: () => void;
  stopDisabled?: boolean;
  requests?: ComposerRequestNavigation;
}

function requestLabel(requests: readonly ComposerPendingRequest[]) {
  const approvals = requests.filter((r) => r.kind === "approval").length;
  const questions = requests.length - approvals;
  if (requests.length === 1) {
    return approvals ? "Approval needed" : "Question from the agent";
  }
  const labels = [];
  if (approvals)
    labels.push(`${approvals} approval${approvals === 1 ? "" : "s"}`);
  if (questions)
    labels.push(`${questions} question${questions === 1 ? "" : "s"}`);
  return labels.join(" · ");
}

export function ComposerRequestNotice({
  pending,
  onReveal,
  className,
}: ComposerRequestNavigation & { className?: string }) {
  const first = pending[0];
  if (!first || pending.every((request) => request.inView)) return null;
  const Icon =
    first.kind === "approval"
      ? ShieldQuestionMarkIcon
      : MessageCircleQuestionMarkIcon;
  return (
    <Button
      type="button"
      data-slot="composer-request-notice"
      variant="ghost"
      className={cn(
        "h-auto min-h-8 w-full justify-start gap-2 rounded-none bg-muted py-1.5 text-start",
        className,
      )}
      onClick={() => onReveal(first.requestId)}
    >
      <Icon aria-hidden />
      <span className="min-w-0 flex-1 truncate">{requestLabel(pending)}</span>
      <span className="text-xs text-muted-foreground">
        {pending.length === 1
          ? "View request"
          : `View ${pending.length} requests`}
      </span>
      <ArrowUpIcon aria-hidden className="size-3.5" />
    </Button>
  );
}
