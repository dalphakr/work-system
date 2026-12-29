import { expect } from "@playwright/test";
import { issueCommands as c } from "@work-system/protocol/projects";
import {
  distinctIssues,
  issuePages,
  type ReadIssues,
} from "../src/issue-pages";
import { test } from "./samples";

test("a phone can reach the last issue after earlier issues move across a list boundary", async ({
  scenario,
}) => {
  const { owner, projectId, channelId, memberId } = scenario;
  const read: ReadIssues = async (input) =>
    c.list.output.parse(await owner(c.list.name, input));
  const create = async (
    title: string,
    priority: string,
    visibility = "public",
  ) =>
    c.create.output.parse(
      await (visibility === "private" ? scenario.guest : owner)(c.create.name, {
        channelId,
        title,
        body: title,
        assigneeId: memberId,
        priority,
        visibility,
        status: "todo",
      }),
    );
  const older = await create("Arrange the customer interview", "low");
  const first = await create("Confirm launch risks", "high");
  await create("Hidden agenda", "high", "private");
  const controller = new AbortController();
  const pages = issuePages(read, { projectId }, ["todo", "closed"], 2);
  const fetch = (pageParam: typeof pages.initialPageParam) =>
    pages.queryFn({ pageParam, signal: controller.signal });
  const start = await fetch(pages.initialPageParam);
  expect(start.issues.map((v) => v.threadId)).toEqual([
    first.threadId,
    scenario.threadId,
  ]);
  expect(start.next.map((v) => v.status)).toEqual(["todo"]);
  expect(start.next[0]?.cursor?.threadId).toEqual(scenario.threadId);
  await owner(c.update.name, {
    threadId: first.threadId,
    status: "in_progress",
  });
  // The previous offset-based request skipped the remaining issue.
  expect(
    (
      await read({
        projectId,
        status: "todo",
        offset: 2,
        limit: 2,
      })
    ).issues,
  ).toEqual([]);
  const end = await fetch(start.next);
  expect(end.issues.map((v) => v.threadId)).toEqual([older.threadId]);
  expect(pages.getNextPageParam(end)).toBeUndefined();
  const personal = issuePages(read, { mine: true }, ["todo"], 1);
  const one = await personal.queryFn({
    pageParam: personal.initialPageParam,
    signal: controller.signal,
  });
  await owner(c.update.name, {
    threadId: scenario.threadId,
    priority: "low",
    title: "Updated title",
  });
  const two = await personal.queryFn({
    pageParam: one.next,
    signal: controller.signal,
  });
  expect(two.issues.map((r) => r.threadId)).toEqual([older.threadId]);
  const three = await personal.queryFn({
    pageParam: two.next,
    signal: controller.signal,
  });
  expect(three.issues.map((r) => r.threadId)).toEqual([scenario.threadId]);
  const result = distinctIssues([one, two, three]);
  expect(result.map((r) => r.title)).toEqual(["Updated title", older.title]);
});

test("nested issues keep the author’s private page without disclosing it to the assigned member", async ({
  scenario,
}) => {
  const { owner, threadId, channelId } = scenario;
  for (const priority of ["low", "high"]) {
    const title = priority === "low" ? "Plan mobile QA" : "Private reminder";
    await owner(c.create.name, {
      channelId,
      parentThreadId: threadId,
      assigneeId: scenario.peerId,
      title,
      priority,
      body: title,
      visibility: priority === "low" ? "public" : "private",
      status: "todo",
    });
  }
  const read: ReadIssues = async ({ excludePrivateThreads, ...input }) => {
    expect(excludePrivateThreads).toBeUndefined();
    return c.list.output.parse(await owner(c.list.name, input));
  };
  const pages = issuePages(read, { ancestorId: threadId }, [], 1);
  const next = (pageParam: typeof pages.initialPageParam) =>
    pages.queryFn({ pageParam, signal: new AbortController().signal });
  const hidden = await next(pages.initialPageParam);
  expect(hidden.issues.map((row) => row.title)).toEqual(["Private reminder"]);
  const peer = c.list.output.parse(
    await scenario.guest(c.list.name, { ancestorId: threadId }),
  );
  expect(peer.issues.map((row) => row.title)).toEqual(["Plan mobile QA"]);
  expect(hidden.next[0]?.offset).toBe(1);
  const last = await next(hidden.next);
  expect(last.issues.map((row) => row.title)).toEqual(["Plan mobile QA"]);
  expect(distinctIssues([hidden, last])).toEqual([
    ...hidden.issues,
    ...last.issues,
  ]);
  expect(last.next).toEqual([]);
});
