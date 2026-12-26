import { expect } from "@playwright/test";
import {
  issueCommands,
  issuePullEffect,
  pullCommands,
} from "@work-system/protocol/projects";
import { test } from "./samples";

// Shared by both native suites. A real command race with no dependency on
// presentation, so running the server checks once is enough.
for (const [kind, state, status] of [
  ["files", "draft", "need_review"],
  ["data", "open", "closed"],
  ["mixed", "open", "completed"],
] as const) {
  test(`A late ${kind} pull prevents partial changes to an issue`, async ({
    scenario,
  }) => {
    const { owner, threadId } = scenario;
    const get = async () =>
      issueCommands.get.output.parse(
        await owner(issueCommands.get.name, { threadId }),
      );
    const prior = await get();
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
    expect(await pulls()).toHaveLength(0);
    expect(prior.status).toBe("todo");
    expect(await scenario.linkOnEdit(kind, state)).toBe("link-ready");
    await expect(
      owner(issueCommands.update.name, {
        threadId,
        status,
        issueOnly: true,
        priority: "low",
        title: "Leave this in the draft",
      }),
    ).rejects.toThrow(
      "409 This status would also change a linked pull request.",
    );
    const current = await get();
    expect(current.status).toBe(prior.status);
    expect(current.title).toBe(prior.title);
    expect(current.priority).toBe(prior.priority);
    expect(current.endedAt).toBe(prior.endedAt);
    const linked = await pulls();
    expect(linked).toHaveLength(1);
    expect(linked[0]?.state).toBe(state);
    expect(linked.map((p) => issuePullEffect(status, p.state))).toEqual([
      status === "need_review"
        ? "ready"
        : status === "closed"
          ? "close"
          : "merge",
    ]);
    if (kind === "mixed") expect(linked[0]?.dataVersion).toBe(1);
    await expect.poll(() => scenario.issueResponses).toEqual([409]);
    const edit = issueCommands.update.output.parse(
      await owner(issueCommands.update.name, {
        threadId,
        status: state === "open" ? "need_review" : "in_progress",
        issueOnly: true,
      }),
    );
    expect(edit.status).toBe(state === "open" ? "need_review" : "in_progress");
    expect((await pulls())[0]?.state).toBe(state);
    await expect.poll(() => scenario.issueResponses).toEqual([409, 200]);
  });
}
