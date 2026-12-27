import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { Scenario } from "./samples";

export const mirrored = "Please check the delivery date.";
export const replyOnly = "I will check the numbers here.";

// Read as a second member so the check covers the channel projection, not
// just the sending phone's selected state or an optimistic reply.
export async function checkDestinations({
  guest,
  threadId,
  channelId,
}: Scenario) {
  const replies = async () =>
    c.listReplies.output
      .parse(await guest(c.listReplies.name, { threadId }))
      .threads.filter((row) => row.body === mirrored || row.body === replyOnly);
  await expect.poll(async () => (await replies()).length).toBe(2);
  const sent = await replies();
  expect(
    sent.map((row) => [row.body, row.parentThreadId, row.sendToChannel]),
  ).toEqual([
    [mirrored, threadId, true],
    [replyOnly, threadId, false],
  ]);
  const channel = c.listThreads.output.parse(
    await guest(c.listThreads.name, { channelId }),
  ).threads;
  expect(
    channel.filter((row) => row.body === mirrored).map((row) => row.id),
  ).toEqual([sent[0]?.id]);
  expect(
    channel.some((row) => row.id === sent[1]?.id || row.body === replyOnly),
  ).toBe(false);
}
