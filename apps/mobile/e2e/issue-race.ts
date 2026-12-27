import { expect } from "@playwright/test";
import {
  issueCommands,
  issuePullEffect,
  pullCommands,
} from "@work-system/protocol/projects";
import type { Scenario } from "./samples";

const transitions = {
  files: { state: "draft", status: "need_review", operation: "ready" },
  data: { state: "open", status: "closed", operation: "close" },
  mixed: { state: "open", status: "completed", operation: "merge" },
} as const;

// The server attaches a pull between the phone's read and the first edit.
// Keep these assertions independent of the native navigation controls.
export async function startIssueRace(
  scenario: Scenario,
  kind: keyof typeof transitions,
) {
  const { owner, threadId } = scenario;
  const { state, status, operation } = transitions[kind];
  const get = async () =>
    issueCommands.get.output.parse(
      await owner(issueCommands.get.name, { threadId }),
    );
  const pulls = async () => {
    const { pulls, dataPull } = pullCommands.list.output.parse(
      await owner(pullCommands.list.name, {
        issueId: threadId,
        includeDataPull: true,
      }),
    );
    return [
      ...pulls,
      ...(dataPull && !pulls.some((p) => p.threadId === dataPull.threadId)
        ? [dataPull]
        : []),
    ];
  };
  const prior = await get();
  expect(await pulls()).toHaveLength(0);
  expect(prior.status).toBe("todo");
  expect(scenario.issueResponses).toEqual([]);
  expect(scenario.issueAttempts).toEqual([]);
  expect(await scenario.linkOnEdit(kind, state)).toBe("link-ready");
  const assertPullUnchanged = async () => {
    const linked = await pulls();
    expect(linked).toHaveLength(1);
    expect(linked[0]?.state).toBe(state);
    expect(linked.map((p) => issuePullEffect(status, p.state))).toEqual([
      operation,
    ]);
    if (kind === "mixed") expect(linked[0]?.dataVersion).toBe(1);
  };
  return {
    status,
    async verifyRefused(draft: Partial<typeof prior> = {}) {
      await expect.poll(() => scenario.issueResponses).toEqual([409]);
      const attempt = issueCommands.update.input.parse(
        scenario.issueAttempts[0],
      );
      expect(attempt).toMatchObject({
        ...draft,
        threadId,
        status,
        issueOnly: true,
      });
      expect(attempt).not.toHaveProperty("requestId");
      expect(attempt).not.toHaveProperty("confirmMerges");
      const current = await get();
      for (const key of [
        "status",
        "title",
        "priority",
        "endedAt",
        "assigneeId",
        "dueDate",
      ] as const) {
        expect(current[key], key).toBe(prior[key]);
      }
      await assertPullUnchanged();
      expect(scenario.issueResponses).toEqual([409]);
      expect(scenario.issueAttempts).toHaveLength(1);
    },
    async verifyExplicitSave(changes: Partial<typeof prior>) {
      await expect.poll(() => scenario.issueResponses).toEqual([409, 200]);
      expect(scenario.issueAttempts).toHaveLength(2);
      const correction = issueCommands.update.input.parse(
        scenario.issueAttempts[1],
      );
      expect(correction).toMatchObject({ threadId, ...changes });
      expect(correction).not.toHaveProperty("requestId");
      expect(correction).not.toHaveProperty("confirmMerges");
      if (
        correction.status === "need_review" ||
        correction.status === "closed" ||
        correction.status === "completed"
      ) {
        expect(correction.issueOnly).toBe(true);
      }
      const current = await get();
      expect(current).toMatchObject({
        status: prior.status,
        title: prior.title,
        priority: prior.priority,
        assigneeId: prior.assigneeId,
        dueDate: prior.dueDate,
        ...changes,
      });
      await assertPullUnchanged();
      expect(scenario.issueResponses).toEqual([409, 200]);
    },
  };
}
