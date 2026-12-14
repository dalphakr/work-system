import { firstLine } from "@work-system/markdown/first-line";
import {
  type Issue,
  type PullRequest,
  pullCommands,
  relativeFilePath,
  selectedFileMention,
} from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { readStorageJson } from "../../storage.ts";
import { createUuid } from "../../uuid";
import { localCommand } from "../local/client";
import { dataRequestId } from "./data-apply";

const receipt = z.object({
  id: z.uuid(),
  paths: z.array(relativeFilePath),
  dataTargets: z.array(z.uuidv7()).optional(),
  branch: z.string(),
  message: z.string(),
  committed: z.boolean(),
  pushed: z.boolean(),
  pullId: z.string().nullable(),
});
const draftSchema = z.object({
  body: z.string(),
  file_mentions: z.array(selectedFileMention).optional(),
  draft: z.boolean(),
  isPrivate: z.boolean(),
  sendToChannel: z.boolean().default(false),
  excludedData: z.array(z.uuid()).default([]),
  excluded: z.array(relativeFilePath),
  attempt: receipt.nullable(),
});
export type PullDraft = z.output<typeof draftSchema>;
export type PullPhase =
  | "Committing"
  | "Pushing"
  | "Opening pull request"
  | "Updating pull request"
  | "Saving private pull request";
export function pullDraftKey(
  p: ScreenProps,
  threadId: string,
  pullId: string | null,
) {
  return JSON.stringify([
    "pull-composer",
    p.session.workspace.id,
    p.session.member.id,
    threadId,
    pullId,
  ]);
}
export function loadDraft(
  key: string,
  defaults: Pick<PullDraft, "draft" | "isPrivate">,
): PullDraft {
  const parsed = draftSchema.safeParse(readStorageJson(key));
  if (parsed.success) return parsed.data;
  return {
    ...defaults,
    body: "",
    sendToChannel: false,
    excluded: [],
    excludedData: [],
    attempt: null,
  };
}

export async function submitPull(
  p: ScreenProps,
  issue: Issue,
  open: PullRequest | undefined,
  draft: PullDraft,
  paths: string[],
  persist: (value: PullDraft) => void,
  phase: (value: PullPhase) => void,
  // Opens Connect GitHub and pushes again when the account failed (LF-07).
  connected: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
  selection?: { dataTargets: string[]; files: boolean },
) {
  if (!issue.branch && !draft.isPrivate)
    throw new Error("Set this issue as current before sending.");
  let attempt = draft.attempt ?? {
    id: selection?.dataTargets.length ? dataRequestId() : createUuid(),
    branch: issue.branch ?? "",
    paths,
    ...(selection && {
      dataTargets: selection.dataTargets,
      branch: selection.files ? (issue.branch ?? "") : "",
    }),
    message: open ? draft.body : `${issue.identifier} ${issue.title}`,
    committed: false,
    pushed: false,
    pullId: open?.threadId ?? null,
  };
  const record = (patch: Partial<typeof attempt>) => {
    attempt = { ...attempt, ...patch };
    persist({ ...draft, attempt });
  };
  record({});
  const ref = {
    projectId: issue.projectId,
    expectedMemberId: p.session.member.id,
    branch: attempt.branch,
  };
  if (draft.isPrivate && attempt.dataTargets?.length) {
    phase("Saving private pull request");
    const result = pullCommands.createPrivate.output.parse(
      await localCommand("local.data.createPrivatePull", {
        expectedMemberId: p.session.member.id,
        expectedWorkspaceId: p.session.workspace.id,
        id: attempt.id,
        issueId: issue.threadId,
        branch: attempt.branch,
        paths: attempt.paths,
        data_targets: attempt.dataTargets,
        file_mentions: draft.file_mentions,
        draft: draft.draft,
        body: draft.body,
      }),
    );
    return {
      kind: "thread" as const,
      id: result.threadId,
      title: firstLine(draft.body),
    };
  }
  if (attempt.branch !== issue.branch)
    throw new Error(
      "The issue branch changed. Select the current changes again.",
    );
  const current = z
    .object({
      branch: z.string(),
      aheadOfBase: z.number().nullable(),
      comparisonError: z.string().optional(),
      changes: z.array(z.object({ path: z.string() })),
    })
    .parse(await localCommand("local.getStatus", ref));
  if (current.branch !== issue.branch)
    throw new Error("Switch to this issue branch first.");
  const stateOnly = attempt.pullId !== null && !attempt.paths.length;
  if (
    current.aheadOfBase === null &&
    !attempt.pushed &&
    !stateOnly &&
    !(draft.isPrivate && attempt.paths.length)
  )
    throw new Error(
      current.comparisonError ??
        "Cannot compare commits with the default branch. Retry the comparison.",
    );
  if (
    !attempt.committed &&
    !attempt.pushed &&
    !stateOnly &&
    !attempt.paths.length &&
    !current.aheadOfBase
  )
    throw new CommandError("no_commits", "No changes to include", 409);
  if (draft.isPrivate) {
    phase("Saving private pull request");
    const result = await p.command(pullCommands.createPrivate, {
      id: attempt.id,
      issueId: issue.threadId,
      branch: attempt.branch,
      body: draft.body,
      file_mentions: draft.file_mentions,
      draft: draft.draft,
      paths: attempt.paths,
    });
    return {
      kind: "thread",
      id: result.threadId,
      title: firstLine(draft.body),
    };
  }
  const binding = { ...ref, threadId: attempt.id };
  if (!stateOnly) {
    if (!attempt.committed) {
      phase("Committing");
      await localCommand("local.preparePullCommit", {
        ...binding,
        paths: attempt.paths,
        message: attempt.message,
      });
      record({ committed: true });
    }
    if (!attempt.pushed) {
      phase("Pushing");
      await connected(() =>
        localCommand("local.pushPullCommit", {
          projectId: ref.projectId,
          expectedMemberId: ref.expectedMemberId,
          threadId: attempt.id,
        }),
      );
      record({ pushed: true });
    }
  }
  // A creation retry always uses its original identity, including after the
  // first response was lost and the PR already appears in the refreshed list.
  if (attempt.pullId === null) {
    phase("Opening pull request");
    const pull = await p.command(pullCommands.create, {
      id: attempt.id,
      issueId: issue.threadId,
      body: draft.body,
      file_mentions: draft.file_mentions,
      draft: draft.draft,
      sendToChannel: draft.sendToChannel,
    });
    return { kind: "pull-request", id: pull.threadId, title: pull.title };
  }
  phase("Updating pull request");
  const refreshed = await p.command(pullCommands.refresh, {
    pullId: attempt.pullId,
  });
  if (refreshed.state !== "open" && refreshed.state !== "draft")
    throw new Error("This pull request is no longer open.");
  const result =
    draft.draft === (refreshed.state === "draft")
      ? refreshed
      : await p.command(pullCommands.change, {
          pullId: refreshed.threadId,
          action: draft.draft ? "draft" : "ready",
        });
  return { kind: "pull-request", id: result.threadId, title: result.title };
}
