import {
  type IssueStatus,
  issuePullEffect,
  type PullRequest,
  type pullCommands,
} from "@work-system/protocol/projects";
import type { CommandOutput } from "./api";

type Links = {
  pulls: readonly Pick<
    PullRequest,
    "threadId" | "state" | "number" | "dataVersion"
  >[];
  dataPull?: CommandOutput<typeof pullCommands.list>["dataPull"];
};

// Only explain a transition when the shared server rule finds a real
// side effect. File and standalone results can refer to the same pull.
export function consequences(
  status: IssueStatus | undefined,
  links: Links | undefined,
) {
  if (!status || !links) return [];
  const { pulls, dataPull } = links;
  const unique =
    dataPull && !pulls.some((p) => p.threadId === dataPull.threadId)
      ? [...pulls, dataPull]
      : pulls;
  return unique.flatMap((pull) => {
    const effect = issuePullEffect(status, pull.state);
    if (!effect) return [];
    const file = "number" in pull;
    const name = file ? `PR #${pull.number}` : "the linked data pull request";
    if (effect === "close") return [`close ${name}`];
    if (effect === "ready") return [`mark ${name} ready for review`];
    if (!file || effect === "apply") return [`apply data changes from ${name}`];
    return [
      "merge " +
        name +
        ((pull.dataVersion ?? 0) > 0 ? " and apply its data changes" : ""),
    ];
  });
}
