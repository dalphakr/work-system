import {
  mixedDevicePullReceipt,
  mixedDevicePullUpload,
} from "@work-system/protocol/device-data";
import { gitCommitSha } from "@work-system/protocol/git-ref";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { localCommand } from "../local/client";
import type { PullPhase } from "./pull-draft";

export const mixedPullAttempt = mixedDevicePullUpload
  .omit({ headSha: true })
  .extend({
    attemptId: z.uuidv7(),
    fileBranch: z.string().min(1),
    paths: z.array(relativeFilePath),
    commitMessage: z.string().min(1),
    headSha: gitCommitSha.optional(),
  });
export type MixedPullAttempt = z.output<typeof mixedPullAttempt>;

type SelectedPullFiles = Pick<
  MixedPullAttempt,
  | "attemptId"
  | "projectId"
  | "expectedMemberId"
  | "fileBranch"
  | "paths"
  | "commitMessage"
  | "headSha"
>;

export async function pushSelectedPullFiles<T extends SelectedPullFiles>(
  attempt: T,
  persist: (next: T) => void,
  phase: (step: PullPhase) => void,
  // Opens Connect GitHub and pushes again when the account failed (LF-07).
  connected: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
) {
  if (attempt.headSha) return attempt.headSha;
  const { fileBranch, paths, commitMessage } = attempt;
  const binding = {
    projectId: attempt.projectId,
    expectedMemberId: attempt.expectedMemberId,
    threadId: attempt.attemptId,
  };
  phase("Committing");
  await localCommand("local.preparePullCommit", {
    ...binding,
    branch: fileBranch,
    paths,
    message: commitMessage,
  });
  phase("Pushing");
  const pushed = z
    .object({ branch: z.literal(fileBranch), sha: gitCommitSha })
    .parse(
      await connected(() => localCommand("local.pushPullCommit", binding)),
    );
  persist({ ...attempt, headSha: pushed.sha });
  return pushed.sha;
}

export async function submitMixedPull(
  attempt: MixedPullAttempt,
  persist: (next: MixedPullAttempt) => void,
  phase: (step: PullPhase) => void,
  connected: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
) {
  const {
    fileBranch: _branch,
    paths: _paths,
    commitMessage: _message,
    ...input
  } = attempt;
  const headSha = await pushSelectedPullFiles(
    attempt,
    persist,
    phase,
    connected,
  );
  phase("Opening pull request");
  const upload = mixedDevicePullUpload.parse({ ...input, headSha });
  const receipt = mixedDevicePullReceipt.parse(
    await localCommand("local.data.upload", upload),
  );
  if (receipt.pullId !== attempt.attemptId || receipt.headSha !== headSha)
    throw new Error("The upload receipt does not match this pull request.");
  return { kind: "pull-request", id: receipt.pullId };
}
