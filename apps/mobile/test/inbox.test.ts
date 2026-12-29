import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { accountCommands } from "@work-system/protocol/account";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { contextCommands as context } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { getEntity } from "@work-system/protocol/entities";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import {
  issueCommands as issues,
  privateReviewCommands,
} from "@work-system/protocol/projects";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { searchCommands as search } from "@work-system/protocol/search";
import { channelPages } from "../src/channel-pages.ts";
import { commentDestination, readDiscussion } from "../src/discussion.ts";

test("the mobile bridge requests matching list and badge filters without changing writes", async () => {
  const messages: { name: string; body: Record<string, unknown> }[] = [];
  const responses = new Map<string, unknown>();
  const failures = new Map<string, { status: number; body: unknown }>();
  let current = false;
  const phone = {
    workSystemReceive(_data: string) {},
    WorkSystemMobile: {
      postMessage(payload: string) {
        const message = JSON.parse(payload);
        messages.push(message);
        const value =
          message.name === "me.get"
            ? {
                status: 200,
                body: {
                  member: {
                    id: "member",
                    email: "reader@example.test",
                    name: "Reader",
                    role: "member",
                    active: true,
                  },
                  workspace: { id: "workspace", name: "Sample" },
                  preferences: { navigation: {} },
                  ...(current && { supportsDiscussionScope: true }),
                },
              }
            : (failures.get(message.name) ??
              (responses.has(message.name)
                ? { status: 200, body: responses.get(message.name) }
                : { status: 403 }));
        queueMicrotask(() =>
          phone.workSystemReceive(JSON.stringify({ id: message.id, value })),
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
  await api.call(accountCommands.getSession, {});
  assert.deepEqual(messages.at(-1)?.body, { includeDiscussionScope: true });
  assert.equal(api.scopedDiscussions, false);
  await rejected(
    api.call(tableCommands.rows, {
      rdb: "workspace",
      schema: "sales",
      table: "orders",
    }),
  );
  assert.equal("excludePrivateThreads" in (messages.at(-1)?.body ?? {}), false);
  await rejected(api.call(issues.update, { threadId, status: "closed" }));
  assert.equal(messages.at(-1)?.body.issueOnly, true);
  const receipt = {
    threadId,
    lastVisibleReplyId: null,
    detailNoticeKeys: ["a".repeat(32)],
  };
  await rejected(api.call(c.readThread, receipt));
  assert.deepEqual(messages.at(-1)?.body.detailNoticeKeys, []);
  current = true;
  await api.call(accountCommands.getSession, {});
  assert.equal(api.scopedDiscussions, true);
  for (const kind of [
    c.summary,
    c.notifications,
    c.followed,
    c.sent,
    c.later,
  ]) {
    await rejected(api.call(kind, {}));
    assert.deepEqual(messages.at(-1)?.name, kind.name);
    assert.equal(messages.at(-1)?.body.excludePrivateThreads, undefined);
    assert.equal(messages.at(-1)?.body.excludeRunEvents, true);
  }
  for (const request of [c.getThread, c.readThread]) {
    await rejected(
      api.call(request, request === c.getThread ? { threadId } : receipt),
    );
    assert.equal(messages.at(-1)?.body.excludePrivateThreads, undefined);
    assert.equal(messages.at(-1)?.body.excludeRunEvents, true);
  }
  assert.deepEqual(
    messages.at(-1)?.body.detailNoticeKeys,
    receipt.detailNoticeKeys,
  );
  await rejected(api.call(dataPullCommands.get, { pullRequestId: threadId }));
  assert.equal(messages.at(-1)?.name, "pullRequest.getDataChanges");
  assert.deepEqual(messages.at(-1)?.body, { pullRequestId: threadId });
  const publish = {
    threadId,
    scope: "thread_only" as const,
    includeWorkLogs: false,
    expectedMemberId: "member",
    expectedWorkspaceId: "workspace",
  };
  const privatePost = {
    channelId,
    body: "Author note",
    visibility: "private" as const,
    id: randomUUID(),
  };
  const pullId = randomUUID();
  await rejected(api.call(privateReviewCommands.list, { pullId }));
  assert.deepEqual(messages.at(-1)?.body, { pullId });
  await rejected(api.call(agentRunCommands.list, { state: "active" }));
  const initialCount = messages.length;
  await assert.rejects(api.call(agentRunCommands.list, { state: "recent" }), {
    code: "unsupported",
  });
  await assert.rejects(
    api.call(c.createThread, { ...privatePost, sendToChannel: true }),
    { code: "unsupported" },
  );
  await assert.rejects(api.call(c.publishThread, { threadId }), {
    code: "unsupported",
  });
  await assert.rejects(api.call(c.publishThread, { ...publish, draft: true }), {
    code: "unsupported",
  });
  assert.equal(messages.length, initialCount);
  await rejected(api.call(c.createThread, privatePost));
  assert.deepEqual(messages.at(-1)?.body, {
    ...privatePost,
    sendToChannel: false,
  });
  await rejected(api.call(c.publishThread, publish));
  assert.deepEqual(messages.at(-1)?.body, publish);
  const guarded = { ...publish, expectedPublicationRevision: "c".repeat(64) };
  await rejected(api.call(c.publishThread, guarded));
  assert.deepEqual(messages.at(-1)?.body, guarded);
  for (const extra of [
    { expectedPublicationRevision: "short" },
    { expectedPaths: ["private.txt"] },
    { includeWorkLogs: "no" },
  ]) {
    await assert.rejects(
      api.call(c.publishThread, { ...guarded, ...extra } as typeof guarded),
      { code: "unsupported" },
    );
    assert.deepEqual(messages.at(-1)?.body, guarded);
  }
  const summary = { channelId, summary: "Launch timeline and plans" };
  await rejected(api.call(context.editChannel, summary));
  assert.deepEqual(messages.at(-1)?.body, summary);
  const at = "2026-12-20T19:00:05.000Z";
  const sourceRoom = {
    id: channelId,
    projectId: "project",
    type: "project",
  } as const;
  const signal = new AbortController().signal;
  const plan = channelPages(api, sourceRoom, at, 20);
  assert.ok(plan.files.enabled);
  await rejected(
    plan.files.queryFn({ pageParam: plan.files.initialPageParam, signal }),
  );
  assert.equal(messages.at(-1)?.name, "fileChannel.listActivity");
  assert.deepEqual(messages.at(-1)?.body, { channelId, around: at, limit: 20 });
  await rejected(
    plan.posts.queryFn({
      pageParam: { after: "file-change", eventCursor: true },
      signal,
    }),
  );
  assert.deepEqual(messages.at(-1)?.body, {
    channelId,
    after: "file-change",
    limit: 20,
    subChannels: "events",
  });
  for (const subChannelDisplay of ["hidden", "threads"] as const)
    assert.equal(
      channelPages(api, { ...sourceRoom, subChannelDisplay }).files.enabled,
      false,
    );
  assert.equal(
    channelPages(api, { ...sourceRoom, type: "dm", projectId: null }).files
      .enabled,
    false,
  );
  const start = messages.length;
  await rejected(api.call(issues.get, { threadId }));
  await rejected(api.call(issues.list, { mine: true, includeCounts: true }));
  await rejected(api.call(c.sentChannels, {}));
  await rejected(api.call(c.savedCount, {}));
  await rejected(api.call(c.listThreads, { channelId }));
  await rejected(api.call(c.listReplies, { threadId }));
  await rejected(api.call(search.threads, { query: "review" }));
  await rejected(api.call(c.listShares, { threadId }));
  await rejected(api.call(c.listFiles, { threadId }));
  await rejected(
    api.call(c.fileMentions, { projectId: "project", path: "brief.md" }),
  );
  const file = { projectId: "project", path: "brief.md" };
  const source = { rdb: "workspace", schema: "sales" };
  await rejected(readDiscussion(api, { kind: "file", file }));
  assert.equal(messages.at(-1)?.name, "fileChannel.get");
  await rejected(readDiscussion(api, { kind: "data", data: source }));
  assert.equal(messages.at(-1)?.name, "dataChannel.get");
  await rejected(api.call(tableCommands.list, source));
  await rejected(api.call(tableCommands.rows, { ...source, table: "orders" }));
  await rejected(
    api.call(getEntity, { rdb: source.rdb, entity: "orders", key: ["1001"] }),
  );
  await rejected(
    api.call(context.getThread, { threadId, summariesOnly: true }),
  );
  assert.equal(messages.at(-1)?.body.summariesOnly, true);
  const part = "preceding" as const;
  const edit = { threadId, part, summary: "Updated project brief" };
  const reset = {
    editedBy: randomUUID(),
    updatedAt: at,
    summary: edit.summary,
  };
  for (const mutation of [edit, { threadId, part, reset }]) {
    await rejected(api.call(context.editThread, mutation));
    assert.deepEqual(messages.at(-1)?.body, {
      ...mutation,
      excludePrivateThreads: true,
    });
  }
  for (const request of messages.slice(start)) {
    assert.equal(
      request.body.excludePrivateThreads,
      request.name === context.editThread.name ? true : undefined,
    );
    assert.equal(request.body.excludeRunEvents, undefined);
  }
  await rejected(api.call(c.save, { threadId }));
  assert.deepEqual(messages.at(-1)?.body, { threadId });
  await rejected(api.call(issues.remove, { threadId }));
  assert.equal(messages.at(-1)?.name, "projects.issue.remove");
  assert.deepEqual(messages.at(-1)?.body, { threadId });
  const count = messages.length;
  const table = { ...source, table: "orders" };
  assert.deepEqual(
    await commentDestination(api, { kind: "data", data: table }),
    { data_channel: table },
  );
  assert.equal(messages.length, count);
  await rejected(commentDestination(api, { kind: "file", file }));
  assert.equal(messages.at(-1)?.name, "fileChannel.ensure");
  assert.deepEqual(messages.at(-1)?.body, file);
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
  // A server from before the guard rejects this key at the schema boundary.
  // Distinguish it from both a linked pull and an invalid user edit.
  for (const [status, code, issue, expected] of [
    [
      400,
      "invalid_input",
      'Unrecognized key: "issueOnly"',
      "issue_guard_unsupported",
    ],
    [400, "invalid_input", 'Unrecognized key: "title"', "invalid_input"],
    [409, "linked_pull_change", "", "linked_pull_change"],
  ] as const) {
    failures.set(issues.update.name, {
      status,
      body: {
        error: {
          code,
          message: "The update could not be saved.",
          details: { inputIssues: [{ path: "", message: issue }] },
        },
      },
    });
    const here = messages.length;
    await assert.rejects(
      api.call(issues.update, { threadId, status: "closed" }),
      {
        status,
        code: expected,
      },
    );
    assert.equal(messages.length, here + 1);
    assert.equal(messages.at(-1)?.body.issueOnly, true);
  }
  failures.delete(issues.update.name);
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

  // Older servers return marked file anchors, but entity previews carry
  // no per-thread visibility. Do not guess which of them are shared.
  const anchor = (isPrivate: boolean) => ({
    threadId: isPrivate ? "draft" : "visible",
    authorId: "member",
    isPrivate,
    postedAt: "2026-12-27T00:00:00Z",
    anchor: { quote: "Review", prefix: "", suffix: "", line: 4 },
  });
  const entity = {
    id: randomUUID(),
    rdb_id: randomUUID(),
    name: "customers",
    display_name: "Customers",
    description: "",
    synonyms: [],
    key_schema: "sales",
    key_table: "orders",
    key_columns: ["id"],
    label_column: null,
    broken: false,
    links: [],
  };
  const preview = { id: "visible", firstLine: "Approved for the team" };
  for (current of [false, true]) {
    const client = new Workspace(api.origin, "ios");
    await client.call(accountCommands.getSession, {});
    assert.equal(client.scopedDiscussions, current);
    responses.set(fileCommentCommands.get.name, {
      canPost: false,
      channelId: "file-comments",
      threadCount: current ? 1 : 2,
      parents: [],
      anchors: current ? [anchor(false)] : [anchor(true), anchor(false)],
    });
    responses.set(getEntity.name, {
      entity,
      state: "ready",
      row: { values: { id: "1001" } },
      linked: [],
      threads: current
        ? [preview]
        : [preview, { id: "draft", firstLine: "An unshared draft" }],
    });
    const info = await client.call(fileCommentCommands.get, file);
    assert.deepEqual(
      info.anchors,
      current ? [anchor(false)] : [anchor(true), anchor(false)],
    );
    assert.equal(info.canPost, false);
    const detail = await client.call(getEntity, {
      rdb: "workspace",
      entity: "customers",
      key: ["1001"],
    });
    assert.deepEqual(detail.threads, current ? [preview] : []);
    assert.equal(detail.row?.values.id, "1001");
    client.dispose();
  }
});
