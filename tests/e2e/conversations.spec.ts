import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as conversation } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "./setup-accounts";
import { test } from "./workspace";

test("an invited member can browse general before explicitly joining it", async ({
  playwright,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  const member = await playwright.request.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner, member, modelProvider);
    const ownerChannels = await invoke(owner, conversation.listChannels, {
      joinedOnly: true,
    });
    expect(ownerChannels).toHaveLength(1);
    const [general] = ownerChannels;
    expect(general).toMatchObject({
      name: "general",
      isDefault: true,
      joined: true,
    });
    const channel = { channelId: general.id };
    const post = await invoke(owner, conversation.createThread, {
      ...channel,
      body: "Welcome",
    });
    expect(
      await invoke(member, conversation.listChannels, { joinedOnly: true }),
    ).toEqual([]);
    expect(await invoke(member, conversation.listChannels, {})).toContainEqual(
      expect.objectContaining({
        id: general.id,
        joined: false,
        canPost: false,
      }),
    );
    expect(
      (await invoke(member, conversation.listThreads, channel)).threads.map(
        (row) => row.id,
      ),
    ).toContain(post.id);
    expect(
      await invoke(member, conversation.listChannels, { joinedOnly: true }),
    ).toEqual([]);
    await invoke(member, conversation.joinChannel, channel);
    await invoke(member, conversation.joinChannel, channel);
    const joined = await invoke(member, conversation.listChannels, {
      joinedOnly: true,
    });
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({
      id: general.id,
      joined: true,
      canPost: true,
    });
    expect((await invoke(owner, conversation.getChannel, channel)).joined).toBe(
      true,
    );
  } finally {
    await member.dispose();
    await owner.dispose();
  }
});

test("two accounts see the published thread while unpublished replies remain private", async ({
  playwright,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  const member = await playwright.request.newContext({ baseURL: workspaceURL });
  const secondDevice = await playwright.request.newContext({
    baseURL: workspaceURL,
  });
  try {
    const { ownerPassword } = await setupAccounts(owner, member, modelProvider);
    const channel = await invoke(owner, conversation.createChannel, {
      name: "Integration",
    });
    await invoke(member, conversation.joinChannel, { channelId: channel.id });

    const root = await invoke(owner, conversation.createThread, {
      channelId: channel.id,
      body: "Review the wording",
      visibility: "private",
    });
    const privateReply = await invoke(owner, conversation.createThread, {
      parentThreadId: root.id,
      body: "Private working draft",
      visibility: "private",
    });
    await invoke(secondDevice, account.signIn, {
      email: "owner@example.test",
      password: ownerPassword,
    });
    const ownPrivate = await invoke(secondDevice, conversation.getThread, {
      threadId: root.id,
    });
    expect(ownPrivate.thread.isPrivate).toBe(true);
    const ownReplies = await invoke(secondDevice, conversation.listReplies, {
      threadId: root.id,
    });
    expect(ownReplies.threads.map((thread) => thread.id)).toContain(
      privateReply.id,
    );
    const before = await invoke(member, conversation.listThreads, {
      channelId: channel.id,
    });
    expect(before.threads).toEqual([]);
    await invoke(owner, conversation.publishThread, {
      threadId: root.id,
      scope: "thread_only",
    });
    const after = await invoke(member, conversation.listThreads, {
      channelId: channel.id,
    });
    expect(after.threads).toContainEqual(
      expect.objectContaining({ id: root.id, replyCount: 0 }),
    );
    const replies = await invoke(member, conversation.listReplies, {
      threadId: root.id,
    });
    expect(replies.threads).toEqual([]);
    const reply = await invoke(member, conversation.createThread, {
      parentThreadId: root.id,
      body: "Looks good.",
    });
    const ownView = await invoke(owner, conversation.listReplies, {
      threadId: root.id,
    });
    expect(ownView.threads.map((thread) => thread.id).sort()).toEqual(
      [privateReply.id, reply.id].sort(),
    );
    const otherView = await invoke(member, conversation.listReplies, {
      threadId: root.id,
    });
    expect(otherView.threads.map((thread) => thread.id)).toEqual([reply.id]);
  } finally {
    await secondDevice.dispose();
    await owner.dispose();
    await member.dispose();
  }
});
