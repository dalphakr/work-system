import { reservePrivatePullPublication } from "@work-system/protocol/private-pull-publication";
import { LocalCommandError } from "../features/local/client.ts";
import { tabletData } from "./data/index.ts";
import { repositoryChanged, repositoryEvents } from "./events.ts";
import { transfer, transfers } from "./files/transfer.ts";
import { tabletRequest } from "./git/disk.ts";
import { tabletGit } from "./git/operations.ts";
import { padAction } from "./native.ts";
import {
  setTabletPluginSnapshot,
  tabletPluginFile,
} from "./plugin-files/index.ts";

setTabletPluginSnapshot((scope, signal) =>
  tabletData("local.data.getChanges", scope, signal),
);

const changes = new Set([
  "clone",
  "connectFolder",
  "link",
  "unlink",
  "disconnectFolder",
  "discard",
  "files.discard",
  "files.restore",
  "files.write",
  "files.create",
  "files.move",
  "files.trash",
  "files.mkdir",
  "files.copyAttachment",
  "files.export",
  "saveImage",
  "customFile.create",
  "switchBranch",
  "setCurrentIssue",
  "clearCurrentIssue",
  "createBranch",
  "commit",
  "push",
  "fetch",
  "commitAndPush",
  "preparePullCommit",
  "preparePrivatePullCommit",
  "pushPullCommit",
  "pushPrivatePullCommit",
  "merge",
  "pull",
  "cleanupMerged",
  "resolve",
  "completeMerge",
  "abortMerge",
  "startBaseMerge",
  "abortBaseMerge",
  "writeResolution",
  "completeBaseMerge",
]);

export async function tabletCommand(
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  if (
    name === "local.folder.grantInfo" &&
    typeof input === "object" &&
    input &&
    "grantId" in input
  )
    return tabletRequest("folder", { grantId: input.grantId }, signal);
  if (
    (name === "local.revealFolder" || name === "local.files.reveal") &&
    input &&
    typeof input === "object" &&
    "projectId" in input
  ) {
    await padAction("reveal", {
      projectId: input.projectId,
      path: "path" in input ? input.path : undefined,
    });
    return { ok: true };
  }
  if (name.startsWith("local.data.")) return tabletData(name, input, signal);
  if (name === "local.repo.events") return repositoryEvents(input, signal);
  if (
    name.startsWith("local.plugin.") ||
    name === "local.customFile.listByExtension"
  ) {
    return tabletPluginFile(name, input, signal);
  }
  const command = name.replace(/^local\.(?:repo\.)?/, "");
  if (
    !name.startsWith("local.") ||
    /^(agent|harness|codex|subscription|models?)\./.test(command)
  )
    throw new LocalCommandError(
      "not_found",
      "This operation isn't available on iPad.",
    );
  try {
    if (transfers.has(name)) return await transfer(name, input, signal);
    return await tabletGit(name, input, signal, async (reservation, abort) =>
      tabletRequest(
        "runtime",
        { name: reservePrivatePullPublication.name, input: reservation },
        abort,
      ),
    );
  } finally {
    if (
      changes.has(command) &&
      input &&
      typeof input === "object" &&
      "projectId" in input &&
      typeof input.projectId === "string"
    ) {
      const folder = [
        "clone",
        "connectFolder",
        "link",
        "unlink",
        "disconnectFolder",
      ].includes(command);
      repositoryChanged(input.projectId, folder);
    }
  }
}
