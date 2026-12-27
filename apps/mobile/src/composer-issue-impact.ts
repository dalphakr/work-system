import {
  type IssueStatus,
  issuePullEffect,
  type PullRequest,
} from "@work-system/protocol/projects";

type FilePull = Pick<
  PullRequest,
  "threadId" | "state" | "number" | "dataVersion" | "checksState"
>;
type DataPull = Pick<FilePull, "threadId" | "state" | "dataVersion"> & {
  number?: never;
  checksState?: never;
};
type Links = { pulls: readonly FilePull[]; dataPull?: DataPull | null };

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
  const name =
    "number" in pull ? `pull request #${pull.number}` : "its pull request";
  const limit = "The mobile app can't change pull requests.";
  const threadId = pull.threadId;
  if (effect === "ready") {
    const draft = "number" in pull ? `draft ${name}` : "its draft pull request";
    return {
      threadId,
      kind: "ready",
      label: `Marks ${name} ready`,
      message: `Moving this issue to Need review also marks ${draft} as ready for review. ${limit}`,
    };
  }
  if (effect === "close")
    return {
      threadId,
      kind: "close",
      label: `Closes ${name}`,
      message: `Closing this issue also closes ${name}. ${limit}`,
    };
  if (effect === "apply" || !("number" in pull))
    return {
      threadId,
      kind: "apply",
      label: "Applies data changes",
      message: `Completing this issue also applies the data changes in ${name}. The mobile app can't apply data changes.`,
    };
  if ((pull.dataVersion ?? 0) > 0)
    return {
      threadId,
      kind: "mixed",
      label: `Merges ${name} and applies its data`,
      message: `Completing this issue also merges ${name} and applies its data changes. The mobile app can't change pull requests or apply data changes.`,
    };
  return {
    threadId,
    kind: "merge",
    label: `Merges ${name}`,
    message: `Completing this issue also merges ${name}. ${limit}`,
  };
}
