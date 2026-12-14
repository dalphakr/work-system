import {
  attachDevicePullUpload,
  attachedDevicePullReceipt,
} from "@work-system/protocol/device-data";
import { gitCommitSha } from "@work-system/protocol/git-ref";
import { attachFiles } from "@work-system/protocol/mixed-pull";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { localCommand } from "../local/client";
import type { Connection } from "./data";
import { pushSelectedPullFiles } from "./mixed-pull";
import type { PullPhase } from "./pull-draft";

export const attachPullFilesAttempt = z.strictObject({
  pullId: attachFiles.input.shape.pullId,
  issueId: attachFiles.input.shape.issueId,
  expectedDataVersion: attachFiles.input.shape.expectedDataVersion,
  headSha: gitCommitSha.optional(),
  attemptId: attachFiles.input.shape.requestId,
  expectedMemberId: attachDevicePullUpload.shape.expectedMemberId,
  expectedWorkspaceId: attachDevicePullUpload.shape.expectedWorkspaceId,
  projectId: attachDevicePullUpload.shape.projectId,
  fileBranch: z.string().min(1),
  paths: z.array(relativeFilePath),
  commitMessage: z.string().min(1),
  selection: attachDevicePullUpload
    .pick({ baseHash: true, targetIds: true })
    .optional(),
});
export type AttachPullFilesAttempt = z.output<typeof attachPullFilesAttempt>;

export async function submitAttachPullFiles(
  { command }: Connection,
  attempt: AttachPullFilesAttempt,
  persist: (next: AttachPullFilesAttempt) => void,
  phase: (step: PullPhase) => void,
  connected: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
) {
  const { pullId, issueId, attemptId, expectedDataVersion, selection } =
    attempt;
  const headSha = await pushSelectedPullFiles(
    attempt,
    persist,
    phase,
    connected,
  );
  phase("Opening pull request");
  const receipt = selection
    ? attachedDevicePullReceipt.parse(
        await localCommand(
          "local.data.upload",
          attachDevicePullUpload.parse({
            ...selection,
            destination: "attach_files_to_pull_request",
            branch: issueId,
            rdb: attempt.expectedWorkspaceId,
            expectedWorkspaceId: attempt.expectedWorkspaceId,
            expectedMemberId: attempt.expectedMemberId,
            projectId: attempt.projectId,
            pullRequestId: pullId,
            attemptId,
            headSha,
            expectedDataVersion,
          }),
        ),
      )
    : await command(attachFiles, {
        pullId,
        issueId,
        requestId: attemptId,
        headSha,
        expectedDataVersion,
      });
  if (
    receipt.pullId !== pullId ||
    receipt.headSha !== headSha ||
    (selection
      ? receipt.dataUpload?.requestId !== attemptId ||
        receipt.dataUpload?.dataVersion !== receipt.dataVersion ||
        receipt.dataVersion !== expectedDataVersion + 1
      : receipt.dataUpload !== undefined ||
        receipt.dataVersion !== expectedDataVersion)
  )
    throw new Error("The upload receipt does not match this pull request.");
  return { kind: "pull-request", id: pullId };
}
