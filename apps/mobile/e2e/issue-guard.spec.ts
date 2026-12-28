import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands as chat } from "@work-system/protocol/conversations";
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
    expect(
      await owner(issueCommands.get.name, {
        threadId,
        excludePrivateThreads: true,
      }),
    ).toMatchObject({ canRemove: false });
    await expect(
      owner(issueCommands.remove.name, { threadId }),
    ).rejects.toThrow("409 Close this issue instead.");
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
    const mobileSummary = async () =>
      dataPullCommands.get.output.parse(
        await guest(dataPullCommands.get.name, {
          pullRequestId,
          includeReviewState: true,
        }),
      );
    await owner(rdbCommands.update.name, { ...input, visibility: "public" });
    expect(await read()).toMatchObject({
      databases: [{ access: "visible", displayName: "Warehouse" }],
    });
    const visible = await mobileSummary();
    expect(visible.databases).toMatchObject([
      { access: "visible", displayName: "Warehouse" },
    ]);
    expect(visible.reviewState?.state).toBe("open");
    await owner(rdbCommands.update.name, { ...input, visibility: "private" });
    expect(await read()).toEqual({
      dataVersion: 1,
      databases: [{ access: "restricted" }],
    });
    const hidden = await mobileSummary();
    expect(hidden.databases).toEqual([{ access: "restricted" }]);
    expect(hidden.updateActivity).toBeUndefined();
    expect(hidden.resolutionActivity).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain("Warehouse");
    expect(hidden.reviewState?.awaitingApproval?.rdbIds ?? []).not.toContain(
      database,
    );
    expect(hidden.reviewState?.uncountedApproval?.rdbIds ?? []).not.toContain(
      database,
    );
  });
}

test("removing issue properties retains the original message and its replies", async ({
  scenario,
}) => {
  const { owner, guest, channelId, threadId, peerId } = scenario;
  const target = { threadId, excludePrivateThreads: true };
  const thread = async () =>
    chat.getThread.output.parse(await owner(chat.getThread.name, target))
      .thread;
  const replies = async () =>
    chat.listReplies.output
      .parse(await owner(chat.listReplies.name, target))
      .threads.map(({ id, body }) => ({ id, body }));
  const post = await thread();
  const original = await replies();
  expect(post.authorId).toBe(peerId);
  expect(original.length).toBeGreaterThan(0);
  for (const member of [owner, guest])
    expect(await member(issueCommands.get.name, target)).toMatchObject({
      canRemove: true,
    });
  await owner(issueCommands.remove.name, { threadId });
  expect(await thread()).toMatchObject({ authorId: peerId, body: post.body });
  expect(await replies()).toEqual(original);
  await expect(owner(issueCommands.get.name, target)).rejects.toThrow("404");

  const next = chat.createThread.output.parse(
    await owner(chat.createThread.name, {
      id: randomUUID(),
      channelId,
      body: "Review a new proposal",
      issue: {
        title: "Review the proposal",
        priority: "medium",
        status: "todo",
      },
    }),
  );
  const other = { threadId: next.id };
  expect(await guest(issueCommands.get.name, other)).toMatchObject({
    canRemove: false,
  });
  await expect(guest(issueCommands.remove.name, other)).rejects.toThrow("403");
  expect(await owner(issueCommands.get.name, other)).toMatchObject({
    title: "Review the proposal",
  });
});
