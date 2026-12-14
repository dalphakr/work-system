import { pluginCommands } from "@work-system/protocol/plugins";
import { issueCommands } from "@work-system/protocol/projects";
import { searchCommands } from "@work-system/protocol/search";
import { CommandError, callCommand } from "../../api.ts";
import { issueAtAddress } from "../structured-data/issue-address.ts";

export const isIssueReference = (raw: string) => raw.startsWith("issue://");

export async function readFileIssue(
  raw: string,
  viewId: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
  read = callCommand,
) {
  const [target, identifier] =
    /^issue:\/\/([A-Z][A-Z0-9]{1,9}-\d{3,})$/.exec(raw) ?? [];
  const current = () => !signal.aborted && isCurrent();
  if (target !== raw || !identifier || !current()) return;
  try {
    // The signed File view binds these workspace reads to the current member and session.
    const status = await read(pluginCommands.viewStatus, { viewId }, signal);
    if (status.state !== "active" || !current()) return;
    const threadId = await issueAtAddress(identifier, (input) =>
      current()
        ? read(searchCommands.threads, { ...input, sort: "relevance" }, signal)
        : Promise.resolve({
            results: [],
            nextOffset: null,
            count: 0,
            countCapped: false,
          }),
    );
    if (!threadId || !current()) return;
    const issue = await read(issueCommands.get, { threadId }, signal);
    if (
      issue.threadId !== threadId ||
      issue.identifier !== identifier ||
      !current()
    )
      return;
    const checked = await read(pluginCommands.viewStatus, { viewId }, signal);
    if (checked.state === "active" && current()) return issue;
  } catch (error) {
    if (
      !current() ||
      (error instanceof CommandError && [401, 403, 404].includes(error.status))
    )
      return;
    throw error;
  }
}
