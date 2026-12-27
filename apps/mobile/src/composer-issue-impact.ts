import {
  type IssueStatus,
  issuePullEffect,
  type PullRequest,
  type pullCommands,
} from "@work-system/protocol/projects";
import type { CommandOutput } from "./api";
import type { IssueValues } from "./issue-changes";

type FilePull = Pick<
  PullRequest,
  "threadId" | "state" | "number" | "dataVersion" | "checksState"
>;
type DataPull = NonNullable<
  CommandOutput<typeof pullCommands.list>["dataPull"]
>;
export type Links = {
  pulls: readonly FilePull[];
  dataPull?: DataPull | null;
};

export function activePull(links: Links) {
  const active: (FilePull | DataPull)[] = links.pulls.filter(
    (p) => p.state !== "closed" && p.state !== "merged",
  );
  const data = links.dataPull;
  if (data && !links.pulls.some((p) => p.threadId === data.threadId))
    active.push(data);
  // Never guess which conversation to open from ambiguous results.
  return active.length === 1 ? active[0] : undefined;
}

export function desktopEffect(status: IssueStatus, links: Links | undefined) {
  const pull = links && activePull(links);
  if (!pull) return;
  const effect = issuePullEffect(status, pull.state);
  if (!effect) return;
  const { threadId } = pull;
  const number = "number" in pull ? pull.number : undefined;
  const short = number == null ? "its pull request" : `#${number}`;
  const name = number == null ? short : `pull request ${short}`;
  const limit = "The mobile app can't change pull requests.";
  if (effect === "ready") {
    const draft = number == null ? "its draft pull request" : `draft ${name}`;
    const clause = `marks ${draft} as ready for review`;
    return {
      threadId,
      kind: "ready",
      label: `Marks ${short} ready`,
      clause,
      message: `Moving this issue to Need review also ${clause}. ${limit}`,
    };
  }
  if (effect === "close")
    return {
      threadId,
      kind: "close",
      label: `Closes ${short}`,
      clause: `closes ${name}`,
      message: `Closing this issue also closes ${name}. ${limit}`,
    };

  const apply = effect === "apply" || number == null;
  const mixed =
    !apply &&
    ((pull.dataVersion ?? 0) > 0 ||
      links?.dataPull?.threadId === pull.threadId);
  const suffix = mixed ? " and applies its data changes" : "";
  const clause = apply
    ? `applies the data changes in ${name}`
    : `merges ${name}${suffix}`;
  const reason = apply
    ? "The mobile app can't apply data changes."
    : mixed
      ? "The mobile app can't change pull requests or apply data changes."
      : limit;
  let label = apply ? "Applies its data changes" : `Merges ${short}${suffix}`;
  let message = `Completing this issue also ${clause}. ${reason}`;
  // A held completion remains actionable so its explanation can be read.
  if (
    pull.state === "draft" ||
    (pull.state === "open" &&
      "checksState" in pull &&
      pull.checksState === "pending")
  ) {
    const draft = pull.state === "draft";
    label = draft ? "Pull request is a draft" : "Checks are running";
    const held = draft
      ? `${name.charAt(0).toUpperCase() + name.slice(1)} is still a draft.`
      : `Checks are still running on ${name}.`;
    const action = apply ? "applies its data changes" : `merges it${suffix}`;
    message = `${held} Completing this issue also ${action}, which the mobile app can't do.`;
  }
  return {
    threadId,
    kind: apply ? "apply" : mixed ? "mixed" : "merge",
    label,
    clause,
    message,
  };
}

type Effect = NonNullable<ReturnType<typeof desktopEffect>>;

export function desktopSubtitle(effect: Effect, apple: boolean) {
  // UIKit controls the menu width. Keep the dot with the first line and
  // the number with the verb, even for a long mixed-pull consequence.
  const label = apple ? effect.label.replace(" #", "\u00a0#") : effect.label;
  return `Desktop only\u00a0·${apple ? "\n" : " "}${label}`;
}

export function issueIdText(identifier: string) {
  return identifier.replace(/-(?=\d+$)/, "\u2011");
}

function operation(status: IssueStatus, identifier: string) {
  const id = issueIdText(identifier);
  if (status === "need_review")
    return {
      action: `move ${id} to Need review`,
      doing: "Moving it to Need review",
    };
  if (status === "closed")
    return { action: `close ${id}`, doing: "Closing it" };
  return { action: `complete ${id}`, doing: "Completing it" };
}

const finish = "Finish this in Work System on a computer.";

export function desktopNotice(
  status: IssueStatus,
  identifier: string,
  effect: Effect,
) {
  const { action } = operation(status, identifier);
  return {
    title: `${action.charAt(0).toUpperCase()}${action.slice(1)} on desktop`,
    message: `${effect.message} ${finish}`,
    threadId: effect.threadId,
    dismiss: "Cancel",
  };
}

export type Refusal = "linked_pull_change" | "issue_guard_unsupported";

export function refusalNotice(
  code: Refusal,
  status: IssueStatus,
  identifier: string,
  stored: string | undefined,
  unchanged: boolean,
  links?: Links,
) {
  const { action, doing } = operation(status, identifier);
  const unsupported = code === "issue_guard_unsupported";
  const effect = unsupported ? undefined : desktopEffect(status, links);
  const explanation = unsupported
    ? "This workspace's server needs an update before the mobile app can change this status."
    : "This issue's pull requests changed after you opened it.";
  const detail = effect
    ? ` ${doing} now also ${effect.clause}, which the mobile app can't do.`
    : "";
  // Don't assert a stored value or offer a destination based on stale reads.
  const guidance = stored
    ? `${issueIdText(identifier)} is ${unchanged ? "still " : ""}${stored}, so finish this in Work System on a computer.`
    : finish;
  return {
    title: `Couldn't ${action}`,
    message: `${explanation}${detail} ${guidance}`,
    threadId: effect?.threadId,
    dismiss: "OK",
  };
}

export type IssueEdit = {
  original: IssueValues & { threadId: string };
  draft: IssueValues;
  refused?: IssueStatus;
};

// A live status change can update the selected row without manufacturing a
// second transition. Keep the user's own selection if one is pending.
export function syncStoredStatus(
  edit: IssueEdit,
  status: IssueStatus,
): IssueEdit {
  if (edit.original.status === status) return edit;
  return {
    ...edit,
    original: { ...edit.original, status },
    draft:
      edit.draft.status === edit.original.status
        ? { ...edit.draft, status }
        : edit.draft,
  };
}

// Retain the attempted transition for guidance, never in the next patch.
// Rebase only status. Rebasing untouched fields against a coworker's latest
// values would make those fields look edited and overwrite the coworker.
export function recoverIssueEdit(
  edit: IssueEdit,
  status: IssueStatus,
): IssueEdit {
  return {
    original: { ...edit.original, status },
    draft: { ...edit.draft, status },
    refused: edit.draft.status,
  };
}
