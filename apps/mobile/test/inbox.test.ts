import assert from "node:assert/strict";
import test from "node:test";
import { contextCommands as context } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands as issues } from "@work-system/protocol/projects";
import { searchCommands as search } from "@work-system/protocol/search";

test("the mobile bridge requests matching list and badge filters without changing writes", async () => {
  const messages: { name: string; body: Record<string, unknown> }[] = [];
  const phone = {
    workSystemReceive(_data: string) {},
    WorkSystemMobile: {
      postMessage(value: string) {
        const message = JSON.parse(value);
        messages.push(message);
        queueMicrotask(() =>
          phone.workSystemReceive(
            JSON.stringify({ id: message.id, value: { status: 403 } }),
          ),
        );
      },
    },
  };
  Object.defineProperty(globalThis, "window", {
    value: phone,
    configurable: true,
  });
  const { Workspace } = await import("../src/api.ts");
  const api = new Workspace("https://reader.example.test", "android");
  const channelId = "example",
    threadId = "post";
  // A refusal at the native boundary is enough to inspect the serialized request.
  const rejected = (promise: Promise<unknown>) =>
    assert.rejects(promise, { status: 403 });
  for (const kind of [
    c.summary,
    c.notifications,
    c.followed,
    c.sent,
    c.later,
  ]) {
    await rejected(api.call(kind, {}));
    assert.deepEqual(messages.at(-1)?.name, kind.name);
    assert.equal(messages.at(-1)?.body.excludePrivateThreads, true);
    assert.equal(messages.at(-1)?.body.excludeRunEvents, true);
  }
  await rejected(api.call(c.sentChannels, {}));
  await rejected(api.call(c.savedCount, {}));
  await rejected(api.call(c.listThreads, { channelId }));
  await rejected(api.call(c.listReplies, { threadId }));
  await rejected(api.call(search.threads, { query: "review" }));
  await rejected(api.call(c.getThread, { threadId }));
  await rejected(api.call(c.listShares, { threadId }));
  await rejected(api.call(c.listFiles, { threadId }));
  await rejected(
    api.call(c.fileMentions, { projectId: "project", path: "brief.md" }),
  );
  await rejected(
    api.call(context.getThread, { threadId, summariesOnly: true }),
  );
  assert.equal(messages.at(-1)?.body.summariesOnly, true);
  for (const request of messages.slice(-10)) {
    assert.equal(request.body.excludePrivateThreads, true);
    assert.equal(request.body.excludeRunEvents, undefined);
  }
  await rejected(api.call(c.save, { threadId }));
  assert.deepEqual(messages.at(-1)?.body, { threadId });
  for (const status of ["need_review", "completed", "closed"] as const) {
    await rejected(api.call(issues.update, { threadId, status }));
    assert.deepEqual(messages.at(-1)?.body, {
      threadId,
      status,
      issueOnly: true,
    });
  }
  await rejected(api.call(issues.update, { threadId, priority: "low" }));
  assert.deepEqual(messages.at(-1)?.body, { threadId, priority: "low" });
  const before = messages.length;
  await assert.rejects(
    api.call(issues.update, {
      threadId,
      status: "completed",
      confirmMerges: [{ pullId: "pull" }],
    }),
    { code: "unsupported" },
  );
  assert.equal(messages.length, before);
});
