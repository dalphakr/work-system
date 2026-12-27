import { expect } from "@playwright/test";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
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
    const pullRequestId = await race.verifyExplicitSave({ status });
    if (kind === "files") return;
    // Project access alone cannot disclose a private database. Repeat the
    // same pull read after the member loses access to the original table.
    const { database, guest } = scenario;
    const membership = rdbCommands.list.output
      .parse(await guest(rdbCommands.list.name, {}))
      .rdbs.find((v) => v.id === database);
    const input = { rdbId: database };
    if (membership?.my_role) await guest(rdbCommands.leave.name, input);
    const read = () => guest(dataPullCommands.get.name, { pullRequestId });
    await owner(rdbCommands.update.name, { ...input, visibility: "public" });
    expect(await read()).toMatchObject({
      databases: [{ access: "visible", displayName: "Warehouse" }],
    });
    await owner(rdbCommands.update.name, { ...input, visibility: "private" });
    expect(await read()).toEqual({
      dataVersion: 1,
      databases: [{ access: "restricted" }],
    });
  });
}
