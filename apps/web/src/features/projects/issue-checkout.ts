import type { Project } from "@work-system/protocol/projects";
import type { Session } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { account } from "../../ipad/repository/identity";
import { LocalCommandError } from "../local/client";

/** Bind both ways of switching an Issue to the checkout that displayed
 * the changes. Mac commands keep their original input schemas. */
export function issueCheckout(
  session: Session,
  project?: Pick<Project, "repository" | "defaultBranch">,
  tip?: { branch: string; headSha?: string | null },
) {
  if (!isIPad()) return;
  return {
    ...account(session),
    repository: project?.repository,
    defaultBranch: project?.defaultBranch,
    expectedBranch: tip?.branch,
    expectedHeadSha: tip?.headSha,
  };
}

export type IssueCheckout = ReturnType<typeof issueCheckout>;

export function checkIssueAccount(session: Session, checkout: IssueCheckout) {
  if (
    checkout &&
    (checkout.expectedMemberId !== session.member.id ||
      checkout.expectedWorkspaceId !== session.workspace.id)
  ) {
    throw new LocalCommandError(
      "wrong_account",
      "Your workspace account changed. Reopen the issue.",
    );
  }
}
