import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon,
  TriangleAlert,
} from "lucide-react";
import { type PullRequestState, pullRequestStateLabel } from "./pr-types";

type StaticState = Exclude<PullRequestState, "merging">;

// Icons and colors of the PR thread status table in the spec.
const stateIcon: Record<StaticState, { icon: LucideIcon; color: string }> = {
  merged: { icon: GitMerge, color: "text-muted-foreground" },
  closed: { icon: GitPullRequestClosed, color: "text-muted-foreground" },
  draft: { icon: GitPullRequestDraft, color: "text-muted-foreground" },
  conflicts: { icon: TriangleAlert, color: "text-destructive" },
  "data-conflicts": { icon: TriangleAlert, color: "text-destructive" },
  "data-not-applied": { icon: TriangleAlert, color: "text-destructive" },
  "changes-requested": { icon: TriangleAlert, color: "text-destructive" },
  "checks-failing": { icon: TriangleAlert, color: "text-destructive" },
  blocked: { icon: TriangleAlert, color: "text-destructive" },
  "checks-running": { icon: GitPullRequest, color: "text-muted-foreground" },
  "review-required": { icon: GitPullRequest, color: "text-muted-foreground" },
  "ready-for-review": { icon: GitPullRequest, color: "text-muted-foreground" },
  "ready-to-merge": { icon: GitPullRequest, color: "text-success-foreground" },
};

export type PRStatusProps = {
  state: PullRequestState;
  /** Branch named in "Conflicts with {base}". */
  baseBranch?: string;
  /** `default` is 32px high in the PR post. `sm` is 24px high in the PR reply. */
  size?: "default" | "sm";
  className?: string;
};

/** Icon and label of the pull request state. Figma: Status inside Review Summary. */
export function PRStatus({
  state,
  baseBranch,
  size = "default",
  className,
}: PRStatusProps) {
  return (
    <div
      data-slot="pr-status"
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-lg px-2.5",
        size === "default" ? "py-1.5" : "py-0.5",
        className,
      )}
    >
      {state === "merging" ? <Spinner /> : <StateIcon state={state} />}
      <span className="text-sm font-medium whitespace-nowrap">
        {pullRequestStateLabel(state, baseBranch)}
      </span>
    </div>
  );
}

function StateIcon({ state }: { state: StaticState }) {
  const { icon: Icon, color } = stateIcon[state];
  return <Icon aria-hidden className={cn("size-4", color)} />;
}
