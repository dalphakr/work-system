import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createElement as h, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, watch: null, hmr: false },
  appType: "custom",
});
test.after(() => vite.close());
const ui = (name) => vite.ssrLoadModule(`@work-system/ui/patterns/${name}`);
const render = (component, props) =>
  JSDOM.fragment(renderToStaticMarkup(h(component, props)));

test("Only project threads expose Issues and its count, even with a stale section link", async () => {
  const { RootPost } = await ui("thread/root-post");
  const args = {
    author: { name: "Kim" },
    timestamp: "Dec 13",
    children: "Original",
    section: "issues",
    sectionCounts: { issues: 42, files: 3, shares: 1, replies: 2 },
  };
  const outside = render(RootPost, { ...args, showIssues: false });
  assert.deepEqual(
    [...outside.querySelectorAll('[role="tab"]')].map((tab) =>
      tab.textContent.trim(),
    ),
    ["Replies2", "Shares1", "Files3"],
  );
  assert.match(
    outside.querySelector('[role="tab"][aria-selected="true"]').textContent,
    /Replies/,
  );
  assert.match(
    render(RootPost, args).querySelector('[role="tab"][aria-selected="true"]')
      .textContent,
    /Issues42/,
  );
});

test("zero issues leave no pill or gap and never hide the PR group or Issues tab", async () => {
  const { ThreadActions } = await ui("thread/thread-actions");
  const { RootPost } = await ui("thread/root-post");
  const labels = ["Add reaction", "Reply", "Share, 0 shares"];
  for (const issues of [0, 1, 2]) {
    for (const openPullRequests of [0, 1]) {
      const links = {
        issues,
        draftPullRequests: 0,
        openPullRequests,
        mergedPullRequests: 0,
      };
      const row = render(ThreadActions, { links }).firstElementChild;
      const expected = [...labels];
      if (issues) expected.push(issues === 1 ? "1 issue" : "2 issues");
      if (openPullRequests)
        expected.push(
          "0 draft pull requests",
          "1 open pull requests",
          "0 merged pull requests",
        );
      assert.deepEqual(
        [...row.querySelectorAll("button")].map((b) => b.ariaLabel),
        expected,
      );
      assert.equal(
        row.childElementCount,
        3 + Number(!!(issues || openPullRequests)),
      );
      assert.equal(
        row.querySelectorAll('[data-slot="thread-links"]').length,
        openPullRequests,
      );
    }
  }
  const detail = render(RootPost, {
    author: { name: "Mina" },
    timestamp: "Today",
    sectionCounts: { replies: 1, shares: 0, issues: 0, files: 0 },
  });
  assert.ok(
    [...detail.querySelectorAll('[role="tab"]')].some(
      (tab) => tab.textContent.trim() === "Issues0",
    ),
  );
});

test("a posted recording keeps its ordinary controls throughout organization", async () => {
  const { PostedThreadActions } = await conversation(
    "posted-thread-actions.tsx",
  );
  const thread = { id: "root", type: "thread", replyCount: 0, shareCount: 0 };
  const controls = (post, reactions = []) =>
    render(PostedThreadActions, {
      thread: post,
      viewer: { id: "m", name: "Mina" },
      reactions,
      showLinks: false,
    }).querySelectorAll("button");
  for (const status of [
    "selecting",
    "receiving",
    "separating",
    "organizing",
    "failed",
    "ready",
  ]) {
    const post = { ...thread, transcription: { rootId: thread.id, status } };
    const labels = [...controls(post)].map((button) =>
      button.getAttribute("aria-label"),
    );
    assert.deepEqual(labels, ["Add reaction", "Reply", "Share, 0 shares"]);
    assert.equal(
      controls({ ...post, isPrivate: true })[2].getAttribute("aria-disabled"),
      "true",
    );
  }
  for (const count of [1, 2]) {
    const [reaction] = controls(thread, [{ emoji: "👍", count }]);
    assert.equal(
      reaction.getAttribute("aria-label"),
      count === 1 ? "1 reaction" : "2 reactions",
    );
  }
  assert.equal(controls({ ...thread, deletedAt: "2026-12-26" }).length, 0);
  assert.equal(controls({ ...thread, type: "activity" }).length, 0);
});

test("a date and New occupy separate rows and announce one unread boundary", async () => {
  const { ConversationDay, UnreadBoundary } = await conversation(
    "conversation-dividers.tsx",
  );
  const { DateDivider } = await ui("thread/date-divider");
  for (const size of ["standard", "compact", "floating"]) {
    const day = h(
      ConversationDay,
      { size, key: "date" },
      h(DateDivider, { label: "Today", onClick() {} }),
    );
    const tree = render("div", {
      children: [
        day,
        h(UnreadBoundary, { size, key: "new", afterDay: true, detail: false }),
      ],
    });
    const row = tree.querySelector('[data-slot="conversation-day"]');
    assert.equal(row.querySelector("button").textContent, "Today");
    assert.ok(row.querySelector('[data-slot="separator"]'));
    assert.equal(row.nextElementSibling.dataset.slot, "unread-boundary");
    assert.equal(tree.querySelectorAll('hr[aria-label="New"]').length, 1);
    assert.equal(row.nextElementSibling.textContent, "New");
    const detail = render(UnreadBoundary, {
      size,
      afterDay: false,
      detail: true,
    });
    assert.ok(detail.querySelector('hr[aria-label="New"]'));
    assert.equal(detail.querySelector("button"), null);
  }
});

test("only the reply button carries unread state and Share starts counting at one", async () => {
  const { ThreadActions } = await ui("thread/thread-actions");
  for (const context of ["channel", "thread"]) {
    for (const shares of [0, 1, 0]) {
      const unreadReplies = shares === 1;
      const tree = render(ThreadActions, {
        context,
        shares,
        unreadReplies,
        replies: { count: 2, people: [] },
      });
      const reply = tree.querySelector(
        `button[aria-label="2 replies${unreadReplies ? ", unread" : ""}"]`,
      );
      assert.ok(reply);
      assert.equal(reply.textContent, "2");
      assert.equal(reply.hasAttribute("aria-describedby"), unreadReplies);
      const marks = tree.querySelectorAll('[data-slot="unread-replies"]');
      assert.equal(marks.length, Number(unreadReplies));
      if (unreadReplies) {
        const dot = marks[0];
        assert.equal(dot.closest("button"), reply);
        assert.equal(dot.getAttribute("aria-hidden"), "true");
        assert.equal(
          dot.previousElementSibling,
          reply.querySelector("svg.lucide-message-circle"),
        );
        assert.match(dot.className, /pointer-events-none/);
        assert.match(dot.className, /size-1\.5/);
        assert.match(dot.className, /bg-primary/);
      }
      assert.equal(tree.querySelector('[data-slot="badge"]'), null);
      assert.equal(tree.textContent.includes("New"), false);
      const share = tree.querySelector('button[aria-label^="Share,"]');
      assert.equal(reply.nextElementSibling, share);
      assert.equal(share.textContent, shares ? "1" : "");
    }
  }
});
test("unread replies preserve avatar groups, singular, empty and custom action labels", async () => {
  const { ThreadActions } = await ui("thread/thread-actions");
  for (const [props, label, avatars] of [
    [
      { replies: { count: 1, people: [{ name: "Anna" }] } },
      "1 reply, unread",
      1,
    ],
    [
      {
        replies: {
          count: 12,
          people: [{ name: "Anna" }, { name: "Sam" }, { name: "Kim" }],
        },
      },
      "12 replies, unread",
      3,
    ],
    [{ context: "thread" }, "Reply, unread replies", 0],
    [
      {
        context: "review",
        replies: { count: 3, people: [{ name: "Anna" }] },
        replyLabel: "Reply to review",
      },
      "Reply to review, unread replies",
      0,
    ],
  ]) {
    const tree = render(ThreadActions, {
      ...props,
      unreadReplies: true,
      replyOnly: true,
    });
    const dot = tree.querySelector('[data-slot="unread-replies"]');
    const reply = dot.closest("button");
    const graphic = reply.querySelector(
      avatars ? '[data-slot="replier-stack"]' : "svg.lucide-message-circle",
    );
    assert.ok(graphic);
    assert.equal(dot.previousElementSibling, graphic);
    assert.equal(dot.parentElement.parentElement, reply);
    assert.equal(tree.querySelectorAll("button").length, 1);
    assert.equal(reply.getAttribute("aria-label"), label);
    assert.equal(
      reply.querySelectorAll('[data-slot="avatar"]').length,
      avatars,
    );
    assert.equal(!!reply.querySelector("svg"), !avatars);
  }
});
test("Queued prompt controls describe their own first line and keep recovery actions separate", async () => {
  const { ComposerPromptQueue } = await ui("composer/composer-prompt-queue");
  const tree = render(ComposerPromptQueue, {
    prompts: [
      { id: "a", preview: "Check the dashboard\nDetails", canManage: true },
      {
        id: "b",
        preview: "Check the sidebar",
        canManage: true,
        settingsLabel: "Model B",
      },
      {
        id: "c",
        preview: "Try again",
        canManage: true,
        state: "not_delivered",
      },
      { id: "d", preview: "Other device" },
    ],
    onEdit() {},
    onCancel() {},
    onSendNow() {},
    onQueueNext() {},
  });
  const rows = tree.querySelectorAll("li");
  assert.equal(rows.length, 4);
  for (const [index, preview] of [
    "Check the dashboard",
    "Check the sidebar",
  ].entries()) {
    const row = rows[index];
    const target = `queued prompt ${index + 1}`;
    for (const name of ["Edit", "Remove from queue"]) {
      const button = row.querySelector(`button[aria-label="${name}"]`);
      const edit = name === "Edit";
      assert.equal(button.textContent, edit ? "Edit" : "Remove");
      assert.ok(
        button.querySelector(
          edit
            ? 'svg.lucide-square-pen[aria-hidden="true"]'
            : 'svg.lucide-x[aria-hidden="true"]',
        ),
      );
      const ids = button.getAttribute("aria-describedby").split(" ");
      assert.deepEqual(
        ids.map((id) => tree.getElementById(id)?.textContent).filter(Boolean),
        index ? [target, preview, "Model B"] : [target, preview],
      );
    }
  }
  assert.deepEqual(
    [...rows[2].querySelectorAll("button")].map((button) =>
      button.getAttribute("aria-label"),
    ),
    [
      "Send now: queued prompt 3",
      "Queue next: queued prompt 3",
      "Remove from queue",
    ],
  );
  assert.equal(rows[3].querySelector("button"), null);
});

test("Small author avatars keep the agent glyph distinct from an unread dot", async () => {
  const { ThreadAvatar } = await ui("thread/thread-parts");
  const props = { person: { name: "Kim" }, size: "floating" };
  const plain = render(ThreadAvatar, props);
  assert.equal(plain.querySelector('[data-slot="avatar-badge"]'), null);
  const assisted = render(ThreadAvatar, { ...props, withAgent: true });
  const badge = assisted.querySelector(
    '[data-size="sm"] [role="img"][aria-label="Written with Agent"]',
  );
  assert.ok(badge.querySelector("svg.lucide-bot"));
  assert.doesNotMatch(
    badge.className,
    /group-data-\[size=sm\]\/avatar:\[&>svg\]:hidden/,
  );
});

test("A date without navigation has neither a focus stop nor a dropdown icon", async () => {
  const { DateDivider } = await ui("thread/date-divider");
  const label = "Tuesday, November 10th";
  const sent = render(DateDivider, { label });
  assert.equal(sent.textContent, label);
  assert.equal(sent.querySelector("button, [tabindex], svg"), null);
  assert.equal(
    render(DateDivider, { label, onClick() {} }).querySelector("button")
      .textContent,
    label,
  );
});

test("Composer keeps the body, announces the last failure before the tools, and blocks a second share", async () => {
  const { Composer } = await ui("composer/composer");
  const { useComposerError } = await vite.ssrLoadModule(
    "/src/features/conversations/composer-error.ts",
  );
  function Draft() {
    const [step, next] = useState(0);
    const error = useComposerError(
      step ? "Network failure" : undefined,
      "Draft failure",
    );
    if (!step) next(1);
    return h(Composer, {
      size: "floating",
      contextBar: { context: "channel" },
      inputText: "Keep this draft",
      error,
      sending: true,
    });
  }
  const tree = render(Draft, {});
  assert.match(tree.textContent, /Keep this draft/);
  const errors = tree.querySelectorAll('[role="alert"]');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].textContent, "Network failure");
  assert.equal(errors[0].nextElementSibling.dataset.slot, "composer-toolbar");
  const send = tree.querySelector('button[aria-busy="true"]');
  assert.ok(send.disabled || send.getAttribute("aria-disabled") === "true");
});
test("a blocked AI draft keeps its tools, one lookup alert and unrelated errors", async () => {
  const { Composer } = await ui("composer/composer");
  const draft = (agentLookup, error) =>
    render(Composer, {
      contextBar: {
        context: "channel",
        writingMode: {
          value: "write-with-ai",
          transcription: { onSelect() {} },
          agentLookup,
        },
      },
      sendDisabled: true,
      inputText: "Keep the notes",
      error,
    });
  const loading = draft({ state: "loading" });
  assert.ok(
    loading.querySelector('[role="status"][aria-label="Loading agents"]'),
  );
  assert.equal(loading.querySelector('[role="alert"]'), null);
  const failure = { state: "failed", reason: "Access denied." };
  const blocked = draft(failure);
  assert.equal(blocked.querySelectorAll('[role="alert"]').length, 1);
  assert.match(blocked.textContent, /Couldn't load agents\.Access denied\./);
  for (const tree of [loading, blocked]) {
    assert.match(tree.textContent, /Keep the notes/);
    assert.doesNotMatch(tree.textContent, /Set up agent|Try again|Full access/);
    assert.equal(tree.querySelector('[role="checkbox"]'), null);
    for (const name of ["Attach", "Mention", "Send options", "Send"]) {
      const action = tree.querySelector(`button[aria-label="${name}"]`);
      assert.equal(action.disabled, name === "Send");
    }
  }
  const retry = draft({ ...failure, onRetry() {} }, "Failed to save draft.");
  assert.ok(retry.querySelector('button[aria-label="Try again"]'));
  assert.match(retry.textContent, /Failed to save draft/);
});

test("agent permissions, usage and delivery are independent of each other", async () => {
  const { Composer } = await ui("composer/composer");
  const prompt = (props) =>
    render(Composer, {
      contextBar: { context: "thread" },
      isPrivate: true,
      agentRun: { state: "running" },
      agentPrompt: {
        permissionMode: "ask",
        planMode: false,
        delivery: { value: "queue", onValueChange() {} },
        ...props,
      },
    });
  const context = 'button[aria-label^="Context,"]';
  const permission = 'button[aria-label^="Thread permissions"]';
  const fresh = prompt({});
  assert.ok(fresh.querySelector(permission));
  assert.equal(fresh.querySelector(context), null);
  assert.doesNotMatch(fresh.textContent, /Full access is unavailable/);
  assert.match(
    prompt({ fullAccessUnavailable: true }).textContent,
    /Full access is unavailable/,
  );
  for (const contextUsage of [
    { lastTotalTokens: 0 },
    { modelContextWindow: 100000 },
    { limits: [{ id: "hour", label: "Hourly" }] },
    { warnings: [{ id: "near", message: "Approaching limit" }] },
    { onCompact() {} },
  ]) {
    const tree = prompt({ hidePermissions: true, contextUsage });
    assert.ok(tree.querySelector(context));
    assert.equal(tree.querySelector(permission), null);
    assert.equal(tree.querySelector('[role="checkbox"]'), null);
    assert.ok(tree.querySelector('button[aria-label="Queue next"]'));
  }
});

test("Focused desktop and tablet composers reserve space for recording controls and alerts", async () => {
  const { Composer } = await ui("composer/composer");
  for (const tablet of [false, true]) {
    for (const status of [
      h("button", { type: "button" }, "Attach audio"),
      h("p", { role: "alert" }, "Microphone unavailable"),
    ]) {
      const tree = render(Composer, {
        state: "focus",
        contextBar: { context: "channel", tablet },
        recordingStatus: status,
      });
      const composer = tree.querySelector('[data-slot="composer"]');
      const row = composer.querySelector(
        ':scope > [data-slot="composer-recording-status"]',
      );
      assert.equal(row.textContent, status.props.children);
      assert.equal(row.nextElementSibling.dataset.slot, "composer-panel");
      assert.ok(composer.querySelector('[data-slot="composer-context-area"]'));
      assert.equal(
        !!composer.querySelector('[data-slot="composer-writing-controls"]'),
        !tablet,
      );
    }
  }
});

test("Attachment loading and failed uploads keep a bounded inline action and a readable full name", async () => {
  const { ComposerUpload, ComposerAttachmentLoading } = await ui(
    "composer/composer-uploads",
  );
  const loading = render(ComposerAttachmentLoading, {});
  assert.equal(
    loading.querySelector('[role="status"]').textContent,
    "Loading attachment…",
  );
  const name = `${"국문 검토 자료 ".repeat(10)}-002.pdf`;
  const failed = render(ComposerUpload, { name, state: "failed", size: 123 });
  assert.equal(failed.querySelector("[title]").title, name);
  assert.equal(failed.querySelectorAll("button").length, 2);
  assert.equal(
    failed.querySelector("button[aria-label]").getAttribute("aria-label"),
    `Remove ${name}`,
  );
});

const session = {
  workspace: { id: "workspace" },
  member: { id: "member", name: "Lee" },
};
const access = {
  session,
  command: () => {
    throw Error("Unexpected command");
  },
};
const conversation = (file) =>
  vite.ssrLoadModule(`/src/features/conversations/${file}`);
// Inspect settled queries, without starting a mount-time fetch during server rendering.
function settledClient() {
  return new QueryClient({
    defaultOptions: { queries: { refetchOnMount: false, retryOnMount: false } },
  });
}

function probe(client, hook) {
  let result;
  function Probe() {
    result = hook();
    return null;
  }
  renderToStaticMarkup(h(QueryClientProvider, { client }, h(Probe)));
  return result;
}

test("Identically named device and public attachments are removed by ID, without widening delivery", async () => {
  const { useUploads, withoutAttachment } =
    await conversation("upload-queue.tsx");
  const { attachmentMetaKey } = await conversation("data.ts");
  const client = settledClient();
  const remote = "a64173b2-7776-4672-8c21-62bd16d74b30";
  const device = "b64173b2-7776-4672-8c21-62bd16d74b31";
  const name = "design-final-long-document-name-v004.pdf";
  const file = { ready: true, name };
  client.setQueryData(attachmentMetaKey(access, remote, false), {
    file,
    source: "remote",
  });
  client.setQueryData([...attachmentMetaKey(access, device, false), "device"], {
    file,
    source: "local",
  });
  const link = (id) => `[${name}](attachment://${id})`;
  let body = `${link(remote)} ${link(device)}`;
  const draft = {
    key: "origins",
    storage: {
      getItem: () =>
        JSON.stringify({ [device]: "device", [remote]: Date.now() }),
    },
    remove: (id) => {
      body = withoutAttachment(body, id);
    },
  };
  const read = (local) =>
    probe(client, () => useUploads(access, body, local, draft));
  assert.equal(read(true).notice, undefined);
  const queue = read(false);
  assert.equal(queue.busy, true);
  assert.ok(queue.notice.message.includes(`Attachment 2 (${name})`));
  queue.notice.action.onClick();
  assert.equal(body.trim(), link(remote));
  assert.equal(read(false).busy, false);
  client.clear();
});

test("A revoked attachment is not called expired, and an expired node keeps exactly one remove action", async () => {
  const { useUploads } = await conversation("upload-queue.tsx");
  const { attachmentMetaKey } = await conversation("data.ts");
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const client = settledClient();
  const id = "c64173b2-7776-4672-8c21-62bd16d74b32";
  await assert.rejects(
    client.fetchQuery({
      queryKey: attachmentMetaKey(access, id, false),
      queryFn: async () => {
        throw new CommandError("not_found", "Unavailable", 404);
      },
    }),
  );
  const body = `[example.pdf](attachment://${id})`;
  const removed = [];
  const read = (origin) =>
    probe(client, () =>
      useUploads(access, body, false, {
        key: "origins",
        storage: { getItem: () => JSON.stringify({ [id]: origin }) },
        remove: (key) => removed.push(key),
      }),
    );
  assert.equal(
    read(Date.now()).notice.message,
    "This attachment is unavailable.",
  );
  const expired = read(0);
  assert.equal(expired.status, null);
  assert.equal(expired.busy, true);
  const item = expired.body.get(id);
  assert.equal(item.state, "expired");
  item.onRemove();
  assert.deepEqual(removed, [id]);
  client.clear();
});

test("An issue page denial hides previously cached project rows", async () => {
  const { useThreadIssuePages } = await conversation("thread-issue-pages.ts");
  const { key } = await conversation("data.ts");
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const client = settledClient();
  const queryKey = [...key(access), "issue-pages", "thread"];
  client.setQueryData(queryKey, {
    pages: [{ issues: [{ threadId: "restricted" }], hasMore: true }],
    pageParams: [0],
  });
  const read = () =>
    probe(client, () => useThreadIssuePages(access, "thread", true));
  assert.equal(read().data.issues.length, 1);
  await assert.rejects(
    client.fetchQuery({
      queryKey,
      queryFn: async () => {
        throw new CommandError("forbidden", "Access revoked", 403);
      },
    }),
  );
  assert.equal(read().data, undefined);
  assert.equal(read().hasMore, false);
  assert.equal(read().denied, true);
  assert.equal(read().error.status, 403);
  client.clear();
});

test("DM failures name the exact action and conversation", async () => {
  const { dmFailureTitle } = await conversation("direct.tsx");
  assert.equal(
    dmFailureTitle("mark-as-read", "Lee"),
    "Couldn't mark Lee as read.",
  );
  for (const action of ["mute", "unmute", "close"]) {
    assert.equal(dmFailureTitle(action, "Lee"), `Couldn't ${action} Lee.`);
  }
});

test("Only successful unready metadata identifies an incomplete upload", async () => {
  const { useUploads } = await conversation("upload-queue.tsx");
  const { attachmentMetaKey } = await conversation("data.ts");
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const client = settledClient();
  const id = "df82fe95-9182-457e-8119-4b3526903c04";
  const queryKey = attachmentMetaKey(access, id, false);
  client.setQueryData(queryKey, {
    file: { name: "draft.txt", ready: false },
    source: "remote",
  });
  const read = () =>
    probe(client, () =>
      useUploads(access, `[file](attachment://${id})`, false, {
        storage: {},
        remove() {},
      }),
    );
  assert.equal(read().notice.message, "draft.txt: This upload is incomplete.");
  assert.equal(read().busy, true);
  await assert.rejects(
    client.fetchQuery({
      queryKey,
      queryFn: async () => {
        throw new CommandError("forbidden", "Access revoked", 403);
      },
    }),
  );
  assert.equal(read().notice.message, "This attachment is unavailable.");
  client.clear();
});

test("DM notices offer retry only when the command can be retried", async () => {
  const { dmFailureTitle } = await conversation("direct.tsx");
  const { notifyFailure } = await vite.ssrLoadModule("/src/action-failure.ts");
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const title = dmFailureTitle("mute", "Lee");
  let attempts = 0;
  const notices = {
    add(value) {
      notices.last = value;
      return "notice";
    },
    close(id) {
      assert.equal(id, "notice");
    },
  };
  const retry = () => {
    attempts++;
  };
  notifyFailure(
    notices,
    title,
    new CommandError("forbidden", "Not a participant.", 403),
    retry,
  );
  assert.equal(notices.last.title, "Couldn't mute Lee.");
  assert.equal(notices.last.description, "Not a participant.");
  assert.equal(notices.last.actionProps, undefined);
  notifyFailure(
    notices,
    title,
    new CommandError("server_unreachable", "Connection lost.", 0),
    retry,
  );
  assert.equal(notices.last.actionProps.children, "Try again");
  notices.last.actionProps.onClick();
  assert.equal(attempts, 1);
});
