import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { type GitHubCredential, request } from "./github.ts";
import { changedPull } from "./merge-policy.ts";

// A rollup includes optional checks. GitHub resolves isRequired for this PR,
// including the source app of each check and legacy commit statuses.
const query = `query CompletionChecks($pull: ID!, $after: String) {
  node(id: $pull) {
    ... on PullRequest {
      headRefOid mergeStateStatus reviewDecision
      repository { viewerPermission }
      statusCheckRollup {
        contexts(first: 100, after: $after) {
          nodes {
            __typename
            ... on CheckRun { isRequired(pullRequestId: $pull) status conclusion }
            ... on StatusContext { isRequired(pullRequestId: $pull) state }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }
}`;
const check = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("CheckRun"),
    isRequired: z.boolean(),
    status: z.string(),
    conclusion: z.string().nullable(),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    isRequired: z.boolean(),
    state: z.string(),
  }),
]);
const snapshot = z.object({
  headRefOid: z.string(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(),
  repository: z.object({ viewerPermission: z.string().nullable() }),
  statusCheckRollup: z
    .object({
      contexts: z.object({
        nodes: z.array(check),
        pageInfo: z.object({
          hasNextPage: z.boolean(),
          endCursor: z.string().nullable(),
        }),
      }),
    })
    .nullable(),
});
function checkState(c: z.infer<typeof check>): "pass" | "pending" | "fail" {
  if (c.__typename === "CheckRun") {
    if (c.status !== "COMPLETED") return "pending";
    return ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(c.conclusion ?? "")
      ? "pass"
      : "fail";
  }
  if (c.state === "SUCCESS") return "pass";
  return c.state === "EXPECTED" || c.state === "PENDING" ? "pending" : "fail";
}

type CheckState = "none" | "passing" | "pending" | "failing";
function combine(
  current: CheckState,
  state: ReturnType<typeof checkState>,
): CheckState {
  if (current === "failing" || state === "fail") return "failing";
  if (current === "pending" || state === "pending") return "pending";
  return "passing";
}

export async function readPullRequirements(
  nodeId: string,
  headSha: string,
  token: GitHubCredential,
) {
  let cursor: string | null = null;
  const visited = new Set<string>();
  let checksState: CheckState = "none";
  let required: CheckState = "none";
  for (;;) {
    const response = z
      .object({
        data: z.object({ node: snapshot.nullable() }).nullish(),
        errors: z.array(z.unknown()).optional(),
      })
      .parse(
        await request("/graphql", token, "POST", {
          query,
          variables: { pull: nodeId, after: cursor },
        }),
      );
    const pr = response.data?.node;
    if (response.errors?.length || !pr)
      throw new CommandError(
        "github_error",
        "Couldn't verify the pull request's merge requirements.",
        502,
      );
    if (pr.headRefOid !== headSha) throw changedPull();
    const page = pr.statusCheckRollup?.contexts;
    for (const check of page?.nodes ?? []) {
      const state = checkState(check);
      checksState = combine(checksState, state);
      if (check.isRequired) required = combine(required, state);
    }
    if (!page?.pageInfo.hasNextPage)
      return {
        canWrite: ["ADMIN", "MAINTAIN", "WRITE"].includes(
          pr.repository.viewerPermission ?? "",
        ),
        checksState,
        required,
        mergeState: pr.mergeStateStatus,
        reviewDecision: pr.reviewDecision,
        reviewRequired: pr.reviewDecision === "REVIEW_REQUIRED",
      };
    const next = page.pageInfo.endCursor;
    if (!next || visited.has(next))
      throw new CommandError(
        "github_error",
        "Couldn't read the next page of required checks.",
        502,
      );
    visited.add(next);
    cursor = next;
  }
}

export function policyBlock(
  result: Awaited<ReturnType<typeof readPullRequirements>>,
  baseBranch: string,
) {
  if (result.mergeState === "DRAFT") return "Pull request is still a draft";
  if (result.mergeState === "DIRTY") return `Conflicts with ${baseBranch}`;
  const protectedBranch =
    result.mergeState === "BLOCKED" || result.mergeState === "BEHIND";
  if (protectedBranch && result.required === "failing")
    return "Checks are failing";
  if (protectedBranch && result.required === "pending")
    return "Checks are running";
  if (result.reviewRequired) return "Review required";
  return protectedBranch ? "Blocked by branch protection" : null;
}

export function requireMergePermission(canWrite: boolean) {
  if (!canWrite)
    throw new CommandError(
      "forbidden",
      "You don't have permission to merge",
      403,
    );
}

export async function completionChecks(
  nodeId: string,
  headSha: string,
  baseBranch: string,
  token: GitHubCredential,
) {
  const result = await readPullRequirements(nodeId, headSha, token);
  requireMergePermission(result.canWrite);
  if (
    result.mergeState !== "DRAFT" &&
    result.mergeState !== "DIRTY" &&
    result.reviewDecision === "CHANGES_REQUESTED"
  )
    return "Changes requested in review";
  return policyBlock(result, baseBranch);
}
