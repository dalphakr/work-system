import { expect } from "@playwright/test";
import { issueCommands } from "@work-system/protocol/projects";
import { startIssueRace } from "./issue-race";
import { test } from "./samples";

for (const kind of ["files", "data", "mixed"] as const) {
  test(`A late ${kind} pull prevents partial changes to an issue`, async ({
    scenario,
  }) => {
    const { owner, threadId } = scenario;
    const race = await startIssueRace(scenario, kind);
    const draft = {
      priority: "low",
      title: "Leave this in the draft",
      dueDate: "2027-06-14",
      assigneeId: scenario.peerId,
    } as const;
    await expect(
      owner(issueCommands.update.name, {
        threadId,
        status: race.status,
        issueOnly: true,
        ...draft,
      }),
    ).rejects.toThrow(
      "409 This status would also change a linked pull request.",
    );
    await race.verifyRefused(draft);
    const status = kind === "files" ? "in_progress" : "need_review";
    const edit = issueCommands.update.output.parse(
      await owner(issueCommands.update.name, {
        threadId,
        status,
        issueOnly: true,
      }),
    );
    expect(edit.status).toBe(status);
    await race.verifyExplicitSave({ status });
  });
}
