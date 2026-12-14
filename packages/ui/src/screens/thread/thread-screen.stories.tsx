import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Composer,
  type ComposerProps,
} from "@work-system/ui/patterns/composer/composer";
import { claudeOpus } from "@work-system/ui/patterns/composer/story-data";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { ParentThread } from "@work-system/ui/patterns/thread/parent-thread";
import { ReplyListEmpty } from "@work-system/ui/patterns/thread/reply-list";
import { RootPost } from "@work-system/ui/patterns/thread/root-post";
import {
  dashboardOriginal,
  ShareRowExample,
} from "@work-system/ui/patterns/thread/share.fixtures";
import { SharedThreadCard } from "@work-system/ui/patterns/thread/shared-thread-card";
import {
  AgentAnswerBody,
  agent,
  agentSteps,
  anna,
  DashboardBody,
  dashboardFiles,
  issuePra002,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import {
  type ThreadFile,
  ThreadFileList,
} from "@work-system/ui/patterns/thread/thread-file-list";
import {
  type ThreadMenuAction,
  ThreadMenuItems,
} from "@work-system/ui/patterns/thread/thread-menu-items";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { channelThreads } from "@work-system/ui/screens/channel/channel.fixtures";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import { useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
import {
  channelContextBar,
  ReferenceWindow,
  referenceTabs,
  referenceTabsForThread,
  TabFrame,
  TabHeaderStandIn,
  threadContextBar,
  threadFloatingTabs,
} from "./reference-window.fixtures";
import {
  type ReferencePost,
  ThreadDetailFrame,
  type ThreadDetailPlacement,
} from "./thread-detail-frame.fixtures";
import { ThreadScreen } from "./thread-screen";

const meta = {
  title: "Screens/Thread",
  component: ThreadScreen,
  parameters: { layout: "fullscreen" },
  args: { rootPost: null, children: null },
} satisfies Meta<typeof ThreadScreen>;

export default meta;
type Story = StoryObj<typeof meta>;
type Play = NonNullable<Story["play"]>;

function frameLayout(frame: ThreadDetailPlacement, split = false): Play {
  return async ({ canvasElement }) => {
    const root = canvasElement.querySelector<HTMLElement>(
      '[data-slot="root-post"]',
    );
    const slot = {
      main: "tab-frame",
      floating: "floating-tab-dialog",
      drawer: "drawer-tab",
    }[frame];
    const tab = root?.closest<HTMLElement>(`[data-slot="${slot}"]`);
    if (!tab || !root)
      throw new Error(`The opened post must be in a ${frame} frame`);
    const header = tab.querySelector<HTMLElement>('[data-slot="tab-header"]');
    await expect(header).toHaveAttribute(
      "data-layout",
      { main: "wide", floating: "narrow", drawer: "drawer" }[frame],
    );
    await expect(
      within(root).queryByRole("button", { name: /^Share\b/ }),
    ).toBeNull();
    for (const actions of canvasElement.querySelectorAll<HTMLElement>(
      '[data-slot="thread-row-actions"]',
    )) {
      await expect(
        within(actions).queryByRole("button", { name: "More" }),
      ).toBeNull();
    }
    if (frame === "main") {
      await expect(
        canvasElement.querySelectorAll('[data-slot="tab-frame"]'),
      ).toHaveLength(split ? 2 : 1);
      if (!header) throw new Error("Missing thread tab header");
      await expect(
        within(header).getByRole("button", { name: "More" }),
      ).toBeVisible();
      return;
    }
    const actions = tab.querySelector<HTMLElement>(
      '[data-slot="header-actions"]',
    );
    if (!actions) throw new Error("Missing window header actions");
    const buttons = within(actions).getAllByRole("button");
    await expect(
      buttons.map((button) => button.getAttribute("aria-label")),
    ).toEqual(
      frame === "floating"
        ? ["More", "Minimize", "Open in split view", "Close"]
        : ["More", "Open in split view", "Close"],
    );
    const more = within(actions).getByRole("button", { name: "More" });
    const expand = within(actions).getByRole("button", {
      name: "Open in split view",
    });
    await expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(
      expand.getBoundingClientRect().left,
    );
    if (frame === "drawer")
      await expect(tab).toHaveAttribute("data-side", "right");
  };
}

function channelTab(
  size: ThreadSize,
  {
    withPrivateThread = false,
    showOldest = false,
    drawer,
  }: {
    withPrivateThread?: boolean;
    showOldest?: boolean;
    drawer?: React.ReactNode;
  } = {},
) {
  return (
    <TabFrame>
      <ChannelScreen
        className={
          showOldest ? "[&_[data-slot=thread-list]]:flex-col" : undefined
        }
        header={<TabHeaderStandIn kind="channel" />}
        composer={
          <Composer
            size={size}
            placeholder="Message Project A > # 잡담"
            showSendToChannel={false}
            contextBar={channelContextBar}
          />
        }
      >
        {channelThreads(size, { withPrivateThread })}
      </ChannelScreen>
      {drawer}
    </TabFrame>
  );
}

const dashboardPost: ReferencePost = {
  author: dashboardOriginal.author,
  timestamp: dashboardOriginal.timestamp,
  body: dashboardOriginal.body,
  children: <DashboardBody />,
  reactions: [
    { emoji: "👍", count: 3 },
    { emoji: "✅", count: 3 },
  ],
  sectionCounts: { replies: 1, shares: 1, issues: 1, files: 0 },
};

/** Thread detail of the reference screens: a post with an Issue reply. */
function dashboardThread(
  size: ThreadSize,
  frame: ThreadDetailPlacement = "main",
) {
  const original = { ...dashboardOriginal, location: "Project A > # 잡담" };
  return {
    post: dashboardPost,
    replies: [
      <ShareRowExample
        key="issue"
        size={size}
        original={original}
        context="thread"
        menu={{ frame }}
        attachments={
          <IssueItem
            issue={{
              ...issuePra002,
              title: "This is issue title generated by AI",
            }}
          />
        }
        replies={{ count: 1, people: [jinsu] }}
        shares={3}
      >
        <DashboardBody />
      </ShareRowExample>,
      <ShareRowExample
        key="reply"
        size={size}
        context="thread"
        menu={{ frame }}
        original={original}
        shares={3}
      >
        <DashboardBody />
      </ShareRowExample>,
    ],
  };
}

function threadTab(
  size: ThreadSize,
  thread: {
    parentIsPrivate?: boolean;
    canCreateIssue?: boolean;
    canEditAndResend?: boolean;
    onMenuAction?: (action: ThreadMenuAction) => void;
    /** The reference frame shows the replies at the instant a new row was posted. */
    postedReplyFrame?: boolean;
    parents?: React.ReactNode;
    post: ReferencePost;
    replies: React.ReactNode;
  },
  {
    frame,
    ...composer
  }: Partial<
    Pick<ComposerProps, "state" | "inputText" | "contextBar" | "editAndResend">
  > & {
    frame?: ThreadDetailPlacement;
  } = {},
) {
  const isPrivate = thread.post.status === "private";
  return (
    <ThreadDetailFrame
      frame={frame}
      className={
        thread.postedReplyFrame
          ? "[&_[data-slot=reply-list]]:min-h-0 [&_[data-slot=reply-list]]:overflow-y-auto"
          : undefined
      }
      parents={thread.parents}
      parentIsPrivate={thread.parentIsPrivate}
      canCreateIssue={thread.canCreateIssue}
      canEditAndResend={thread.canEditAndResend}
      onMenuAction={thread.onMenuAction}
      post={{ ...thread.post, size }}
      composer={
        <Composer
          size={size}
          placeholder="Reply..."
          isPrivate={isPrivate}
          privateDisabled={isPrivate}
          contextBar={threadContextBar}
          {...composer}
        />
      }
    >
      {thread.replies}
    </ThreadDetailFrame>
  );
}

const sideChatPrompt =
  "If you select write with ai in ai chat reply thread, another ai chat will start. Which is same as Codex or Claude Code side chat.";

const agentTitle = "Private AI Chat example 🧵";
const agentTabs = referenceTabsForThread(agentTitle);

/** The owner's AI thread, including the replies kept private by `Thread only`. */
function agentThread(
  size: ThreadSize,
  { withSideChat = false, rootIsPrivate = true } = {},
) {
  const replyStatus = rootIsPrivate ? undefined : "private";
  return {
    post: {
      author: jinsu,
      withAgent: true,
      timestamp: "1 day ago",
      status: rootIsPrivate ? "private" : undefined,
      body: agentTitle,
      sectionCounts: { replies: 10, shares: 0, issues: 0, files: 0 },
    } satisfies ReferencePost,
    replies: [
      <ThreadRow
        key="prompt"
        size={size}
        author={jinsu}
        timestamp="1 day ago"
        status={replyStatus}
        actions={<ThreadActions isPrivate />}
      >
        <p>Do something.</p>
      </ThreadRow>,
      <AgentReply
        key="answer"
        size={size}
        status="completed"
        duration="1m 44s"
        steps={agentSteps}
        showPrivateBadge={!rootIsPrivate}
        actions={<ThreadActions isPrivate />}
      >
        <AgentAnswerBody />
      </AgentReply>,
      withSideChat ? (
        <ThreadRow
          key="side-chat"
          size={size}
          author={jinsu}
          withAgent
          timestamp="1 day ago"
          status={replyStatus}
          actions={
            <ThreadActions isPrivate replies={{ count: 1, people: [agent] }} />
          }
        >
          <p>{sideChatPrompt}</p>
        </ThreadRow>
      ) : null,
    ],
  };
}

/** Figma: Macbook Pro 16 6 (180:5763). */
export const Reference: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab("standard", dashboardThread("standard"), { state: "focus" })}
    </ReferenceWindow>
  ),
  play: frameLayout("main"),
};

/** Channel and thread detail in a split. Figma: Macbook Pro 16 5 (180:4192). */
export const SplitWithChannel: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.split}
      floatingTabs={threadFloatingTabs}
    >
      {channelTab("compact")}
      {threadTab("compact", dashboardThread("compact"))}
    </ReferenceWindow>
  ),
  play: frameLayout("main", true),
};

/** Thread detail in a floating tab. Figma: Macbook Pro 16 4 (180:3332). */
export const FloatingTabThread: Story = {
  render: () => (
    <ReferenceWindow
      floatingTabs={threadFloatingTabs}
      floating={threadTab("floating", dashboardThread("floating", "floating"), {
        frame: "floating",
      })}
    >
      {channelTab("standard", { showOldest: true })}
    </ReferenceWindow>
  ),
  play: frameLayout("floating"),
};

/** The same post opened in the channel's right-hand Drawer (T-45, S-91). */
export const DrawerTabThread: Story = {
  render: () => (
    <ReferenceWindow floatingTabs={threadFloatingTabs}>
      {channelTab("standard", {
        drawer: threadTab("floating", dashboardThread("floating", "drawer"), {
          frame: "drawer",
        }),
      })}
    </ReferenceWindow>
  ),
  play: frameLayout("drawer"),
};

/** Private thread with the local Agent. Figma: Macbook Pro 16 17 (319:25937). */
export const PrivateAgentThread: Story = {
  render: () => (
    <ReferenceWindow tabs={agentTabs.split} floatingTabs={threadFloatingTabs}>
      {channelTab("compact", { withPrivateThread: true })}
      {threadTab("compact", agentThread("compact"), {
        state: "focus",
        inputText: "Need to do later. Create issue.",
      })}
    </ReferenceWindow>
  ),
};

function shareFromBothMenus(
  frame: ThreadDetailPlacement,
  post: ReferencePost,
): Play {
  return async ({ canvasElement, userEvent }) => {
    const root = canvasElement.querySelector<HTMLElement>(
      '[data-slot="root-post"]',
    );
    const tab = root?.closest<HTMLElement>(
      '[data-slot="drawer-tab"], [data-slot="floating-tab-dialog"], [data-slot="tab-frame"]',
    );
    const header = tab?.querySelector<HTMLElement>(
      frame === "main"
        ? '[data-slot="tab-header"]'
        : '[data-slot="header-actions"]',
    );
    if (!root || !header)
      throw new Error("Missing the opened post or its header");
    const host = within(canvasElement.ownerDocument.body);
    const more = within(header).getByRole("button", { name: "More" });
    let headerItems: (string | null)[] = [];
    for (const trigger of ["header", "root"]) {
      if (trigger === "header") {
        await userEvent.click(more);
      } else {
        const at = root.getBoundingClientRect();
        fireEvent.contextMenu(root, {
          clientX: at.left + 8,
          clientY: at.top + 8,
        });
      }
      const menu = within(await host.findByRole("menu"));
      const items = menu
        .getAllByRole("menuitem")
        .map((item) => item.textContent);
      if (trigger === "header") headerItems = items;
      else await expect(items).toEqual(headerItems);
      menu.getByRole("menuitem", { name: /^Open in$/ }).focus();
      await userEvent.keyboard("{ArrowRight}");
      await host.findByRole("menuitem", { name: /^Split view$/ });
      const openInDrawer = host.queryByRole("menuitem", {
        name: /^Drawer$/,
      });
      if (frame === "drawer") await expect(openInDrawer).toBeNull();
      else await waitFor(() => expect(openInDrawer).toBeVisible());
      await userEvent.keyboard("{ArrowLeft}");
      const share = menu.getByRole("menuitem", { name: /^Share\b/ });
      if (post.status === "private") {
        await expect(share).toHaveAttribute("aria-disabled", "true");
        await waitFor(() =>
          expect(
            within(share).getByText("Make this thread public to share it."),
          ).toBeVisible(),
        );
        await expect(
          host.queryByRole("dialog", { name: "Share thread" }),
        ).toBeNull();
      } else {
        await userEvent.click(share);
        const dialog = await host.findByRole("dialog", {
          name: "Share thread",
        });
        const original = dialog.querySelector(
          '[data-slot="composer-shared-thread"]',
        );
        await expect(original).toHaveTextContent(post.author.name);
        await expect(original).toHaveTextContent("Project A > # 잡담");
        await expect(original).toHaveTextContent(post.timestamp);
        await expect(original).toHaveTextContent(
          post.body.split("\n")[0] ?? post.body,
        );
      }
      await userEvent.keyboard("{Escape}");
      await waitFor(() => {
        expect(host.queryByRole("menu")).toBeNull();
        expect(host.queryByRole("dialog", { name: "Share thread" })).toBeNull();
      });
    }
  };
}

export const ShareFromDrawerMenus: Story = {
  ...DrawerTabThread,
  play: shareFromBothMenus("drawer", dashboardPost),
};

export const PrivateThreadShareMenus: Story = {
  ...PrivateAgentThread,
  play: shareFromBothMenus("main", agentThread("compact").post),
};

/** A side chat drafted in the private thread's composer (Figma 374:16869). */
export const PrivateAgentThreadSideChatDraft: Story = {
  render: () => (
    <ReferenceWindow tabs={agentTabs.split} floatingTabs={threadFloatingTabs}>
      {channelTab("compact", { withPrivateThread: true })}
      {threadTab("compact", agentThread("compact"), {
        state: "focus",
        inputText: sideChatPrompt,
        contextBar: {
          ...threadContextBar,
          writingMode: { value: "write-with-ai", aiModel: claudeOpus },
        },
      })}
    </ReferenceWindow>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const draft = canvas.getByText(sideChatPrompt);
    await expect(draft.closest('[data-slot="composer-field"]')).toBeTruthy();
    const thread = draft.closest<HTMLElement>('[data-slot="thread-screen"]');
    if (!thread) throw new Error("The draft must be in the thread composer");
    const reply = within(thread);
    await expect(
      reply.getByRole("tab", { name: "Write with AI" }),
    ).toHaveAttribute("aria-selected", "true");
    const model = reply.getByRole("navigation", { name: "AI model" });
    for (const value of ["ChatGPT", "Claude Opus 5.5", "Extra High"]) {
      await expect(within(model).getByText(value)).toBeVisible();
    }
    // A prompt to a local Agent is always private, so the composer drops both options.
    await expect(reply.queryByRole("checkbox", { name: "Private" })).toBeNull();
    await expect(
      reply.queryByRole("checkbox", { name: "Send to channel" }),
    ).toBeNull();
  },
};

/** The posted side chat alongside the ordinary prompt (Figma 374:17888). */
export const PrivateAgentThreadFollowUp: Story = {
  render: () => (
    <ReferenceWindow tabs={agentTabs.split} floatingTabs={threadFloatingTabs}>
      {channelTab("compact", { withPrivateThread: true })}
      {threadTab("compact", {
        ...agentThread("compact", { withSideChat: true }),
        postedReplyFrame: true,
      })}
    </ReferenceWindow>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const sideChat = canvas.getByText(sideChatPrompt).closest("article");
    const promptRow = canvas.getByText("Do something.").closest("article");
    if (!sideChat || !promptRow) throw new Error("Both replies must be shown");
    await expect(
      within(promptRow).queryByLabelText("Written with Agent"),
    ).toBeNull();
    await expect(
      within(sideChat).getByLabelText("Written with Agent"),
    ).toBeVisible();
    await expect(
      within(sideChat).getByRole("button", { name: /^1 repl/ }),
    ).toBeVisible();
    const list = sideChat.closest<HTMLElement>('[data-slot="reply-list"]');
    if (!list) throw new Error("The side chat must be in the reply list");
    // 374:17888 was drawn immediately after sending, with the latest reply fully in view.
    list.scrollTop = list.scrollHeight;
    await expect(list.querySelector('[data-slot="thread-status"]')).toBeNull();
    await expect(sideChat.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      list.getBoundingClientRect().bottom + 1,
    );
  },
};

/** Both writing modes in the same private reply list, with enough room to read both rows. */
export const PromptAndSideChat: Story = {
  render: () => (
    <div className="h-dvh bg-background">
      {threadTab("standard", agentThread("standard", { withSideChat: true }))}
    </div>
  ),
  globals: { viewport: { value: "wide" } },
};

/** The owner's replies after publishing only the AI thread's root (01 T-08, 04 §11-2). */
export const PublicAgentThreadPrivateSideChat: Story = {
  render: () => (
    <ReferenceWindow
      tabs={agentTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab(
        "standard",
        agentThread("standard", { withSideChat: true, rootIsPrivate: false }),
      )}
    </ReferenceWindow>
  ),
  play: async ({ canvasElement }) => {
    const sideChat = within(canvasElement)
      .getByText(sideChatPrompt)
      .closest("article");
    if (!sideChat) throw new Error("The side chat must be a reply");
    await expect(
      within(sideChat).getByLabelText("Written with Agent"),
    ).toBeVisible();
    await expect(within(sideChat).getByText("Private")).toBeVisible();
    await expect(
      canvasElement.querySelector(
        '[data-slot="root-post"] [data-slot="thread-status"]',
      ),
    ).toBeNull();
    await expect(
      canvasElement.querySelectorAll(
        '[data-slot="reply-list"] [data-slot="thread-status"]',
      ),
    ).toHaveLength(3);
  },
};

/**
 * A reply opened as its own Agent thread, under its collapsed parent.
 * Figma: Macbook Pro 16 21 (374:18987).
 */
export const NestedAgentThread: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabsForThread(sideChatPrompt).split}
      floatingTabs={threadFloatingTabs}
    >
      {channelTab("compact", { withPrivateThread: true })}
      {threadTab("compact", {
        parentIsPrivate: true,
        parents: (
          <ParentThread
            size="compact"
            author={jinsu}
            withAgent
            timestamp="1 day ago"
            status="private"
          >
            <p>{agentTitle}</p>
          </ParentThread>
        ),
        post: {
          author: jinsu,
          withAgent: true,
          timestamp: "1 day ago",
          status: "private",
          afterParentThread: true,
          sectionCounts: { replies: 1, shares: 0, issues: 0, files: 0 },
          body: sideChatPrompt,
        },
        replies: [
          <AgentReply
            key="answer"
            size="compact"
            status="completed"
            duration="3s"
            actions={<ThreadActions isPrivate />}
          >
            <p>Correct 👍</p>
          </AgentReply>,
        ],
      })}
    </ReferenceWindow>
  ),
};

const sideChatFollowUp = "Can a side chat start another side chat?";

/**
 * Edit and resend inside a side chat (04 4-13, D-36, P-157). The right-click
 * menu of an earlier prompt and the More menu of the side chat's root prompt
 * both offer it. It fills the composer, and the send button reads Send as
 * side chat.
 */
function SideChatEditAndResend() {
  const [resend, setResend] = useState<string>();
  function resendOn(body: string) {
    return (action: ThreadMenuAction) => {
      if (action === "edit-and-resend") setResend(body);
    };
  }
  return (
    <ReferenceWindow
      tabs={referenceTabsForThread(sideChatPrompt).split}
      floatingTabs={threadFloatingTabs}
    >
      {channelTab("compact", { withPrivateThread: true })}
      {threadTab(
        "compact",
        {
          parentIsPrivate: true,
          canEditAndResend: true,
          onMenuAction: resendOn(sideChatPrompt),
          parents: (
            <ParentThread
              size="compact"
              author={jinsu}
              withAgent
              timestamp="1 day ago"
              status="private"
            >
              <p>{agentTitle}</p>
            </ParentThread>
          ),
          post: {
            author: jinsu,
            withAgent: true,
            timestamp: "1 day ago",
            status: "private",
            afterParentThread: true,
            sectionCounts: { replies: 3, shares: 0, issues: 0, files: 0 },
            body: sideChatPrompt,
          },
          replies: [
            <AgentReply
              key="answer"
              size="compact"
              status="completed"
              duration="3s"
              actions={<ThreadActions isPrivate />}
            >
              <p>Correct 👍</p>
            </AgentReply>,
            <ContextMenu key="follow-up">
              <ContextMenuTrigger
                render={<div />}
                className="block select-text"
              >
                <ThreadRow
                  size="compact"
                  author={jinsu}
                  timestamp="1 day ago"
                  actions={<ThreadActions isPrivate />}
                >
                  <p>{sideChatFollowUp}</p>
                </ThreadRow>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-64">
                <ThreadMenuItems
                  frame="main"
                  canReply
                  isAuthor
                  isPrivate
                  canEditAndResend
                  onAction={resendOn(sideChatFollowUp)}
                />
              </ContextMenuContent>
            </ContextMenu>,
            <AgentReply
              key="follow-up-answer"
              size="compact"
              status="completed"
              duration="5s"
              actions={<ThreadActions isPrivate />}
            >
              <p>
                Yes. Write with AI in a reply of this side chat starts one under
                it.
              </p>
            </AgentReply>,
          ],
        },
        resend === undefined
          ? {}
          : { editAndResend: true, inputText: resend, state: "focus" },
      )}
    </ReferenceWindow>
  );
}

export const SideChatEditAndResendPrompt: Story = {
  render: () => <SideChatEditAndResend />,
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const host = within(canvasElement.ownerDocument.body);
    const thread = canvasElement.querySelector<HTMLElement>(
      '[data-slot="root-post"]',
    );
    const header = thread
      ?.closest<HTMLElement>('[data-slot="tab-frame"]')
      ?.querySelector<HTMLElement>('[data-slot="tab-header"]');
    if (!thread || !header) throw new Error("Missing the side chat detail");

    // The side chat's root prompt: the tab header's More menu.
    await userEvent.click(within(header).getByRole("button", { name: "More" }));
    await userEvent.click(
      await host.findByRole("menuitem", { name: "Edit and resend" }),
    );
    // The More menu fades out before it leaves, so wait until it is gone
    // before looking for the right-click menu.
    await waitFor(() => expect(host.queryByRole("menu")).toBeNull());
    const composer = within(
      thread.closest<HTMLElement>('[data-slot="thread-screen"]') ?? thread,
    );
    await waitFor(() =>
      expect(
        composer.getByRole("button", { name: "Send as side chat" }),
      ).toBeVisible(),
    );

    // An earlier prompt inside the side chat: its right-click menu.
    const row = canvas.getByText(sideChatFollowUp).closest("article");
    if (!row) throw new Error("Missing the earlier prompt");
    const at = row.getBoundingClientRect();
    fireEvent.contextMenu(row, { clientX: at.left + 8, clientY: at.top + 8 });
    const menu = within(await host.findByRole("menu"));
    const item = menu.getByRole("menuitem", { name: "Edit and resend" });
    await expect(item).not.toHaveAttribute("aria-disabled", "true");
    await expect(
      host.queryByText(
        "Editing previous prompts is unavailable in side conversations.",
      ),
    ).toBeNull();
    await userEvent.click(item);
    await waitFor(() =>
      expect(
        composer
          .getAllByText(sideChatFollowUp)
          .some((text) => text.closest('[data-slot="composer-field"]')),
      ).toBe(true),
    );
  },
};

/** The Agent is still answering. Figma: Macbook Pro 16 16 (319:22891). */
export const AgentWorking: Story = {
  render: () => {
    const thread = agentThread("compact");
    return (
      <ReferenceWindow tabs={agentTabs.split} floatingTabs={threadFloatingTabs}>
        {channelTab("compact", { withPrivateThread: true })}
        {threadTab("compact", {
          ...thread,
          replies: [
            thread.replies[0],
            <AgentReply
              key="working"
              size="compact"
              status="running"
              duration="32s"
              steps={agentSteps}
              defaultOpen
            />,
          ],
        })}
      </ReferenceWindow>
    );
  },
};

function sharedThread(
  body: string,
  originalCard: React.ReactNode,
  reply: string,
) {
  return (
    <ReferenceWindow
      tabs={referenceTabsForThread(body).thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab("standard", {
        canCreateIssue: false,
        post: {
          author: anna,
          timestamp: "November 19, 2026",
          attachments: originalCard,
          sectionCounts: { replies: 1, shares: 0, issues: 0, files: 0 },
          body,
        },
        replies: (
          <ThreadRow
            author={jinsu}
            timestamp="November 19, 2026"
            actions={<ThreadActions />}
          >
            <p>{reply}</p>
          </ThreadRow>
        ),
      })}
    </ReferenceWindow>
  );
}

/** A shared thread opened in its destination channel. Sharing it attaches this post (T-41, T-44). */
export const SharedThread: Story = {
  render: () =>
    sharedThread(
      "참고하세요",
      <SharedThreadCard
        status="available"
        author={dashboardOriginal.author}
        location={dashboardOriginal.location}
        timestamp={dashboardOriginal.timestamp}
        onOpen={() => {}}
      >
        <DashboardBody />
      </SharedThreadCard>,
      "Thanks. I'll pick up the navigation menu first.",
    ),
};

/** A shared thread whose original the viewer can't see. The card is locked and the discussion shows (P-056). */
export const SharedThreadNoAccess: Story = {
  render: () =>
    sharedThread(
      "Sharing the plan from Project B. Ask me if you need the details.",
      <SharedThreadCard status="no-access" />,
      "Thanks. Could you paste the timeline here?",
    ),
};

/** The original's Shares section with each shared thread's place (01 T-43). */
function sharesThread(shares: number, rows: React.ReactNode) {
  return {
    post: {
      ...dashboardPost,
      section: "shares",
      sectionCounts: { ...dashboardPost.sectionCounts, shares },
    } satisfies ReferencePost,
    replies: rows,
  };
}

/** Shared threads the viewer can see, newest first. One more is in a channel they can't view. */
export const SharesSection: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab(
        "standard",
        sharesThread(3, [
          <ThreadRow
            key="dm"
            author={jinsu}
            timestamp="November 19, 2026"
            location="Anna"
            actions={
              <ThreadActions replies={{ count: 2, people: [anna, jinsu] }} />
            }
          >
            <p>Let's talk here</p>
          </ThreadRow>,
          <ThreadRow
            key="channel"
            author={anna}
            timestamp="November 18, 2026"
            location="Project A > # 잡담"
            actions={<ThreadActions replies={{ count: 1, people: [jinsu] }} />}
          >
            <p>참고하세요</p>
          </ThreadRow>,
        ]),
      )}
    </ReferenceWindow>
  ),
};

/** The thread hasn't been shared yet. */
export const SharesEmpty: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab(
        "standard",
        sharesThread(0, <ReplyListEmpty>Not shared yet</ReplyListEmpty>),
      )}
    </ReferenceWindow>
  ),
};

/** Shared only to places the viewer can't view. */
export const SharesHidden: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab(
        "standard",
        sharesThread(
          2,
          <ReplyListEmpty>Shared in channels you can't view.</ReplyListEmpty>,
        ),
      )}
    </ReferenceWindow>
  ),
};

/** The Files section with the files mentioned in the post and its replies (P-043, 06 FN-09). */
function filesThread(size: ThreadSize, files: ThreadFile[]) {
  return {
    post: {
      ...dashboardPost,
      section: "files",
      sectionCounts: { ...dashboardPost.sectionCounts, files: files.length },
    } satisfies ReferencePost,
    replies: (
      <ThreadFileList
        size={size}
        status="ready"
        files={files}
        onOpenFile={() => {}}
      />
    ),
  };
}

export const FilesSection: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab("standard", filesThread("standard", dashboardFiles))}
    </ReferenceWindow>
  ),
};

/** The Files section in the thread tab beside a channel. */
export const FilesSectionSplit: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.split}
      floatingTabs={threadFloatingTabs}
    >
      {channelTab("compact")}
      {threadTab("compact", filesThread("compact", dashboardFiles))}
    </ReferenceWindow>
  ),
};

/** No post in the thread mentions a project file. */
export const FilesEmpty: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.thread}
      activeTabId="thread-dashboard"
      floatingTabs={threadFloatingTabs}
    >
      {threadTab("standard", filesThread("standard", []))}
    </ReferenceWindow>
  ),
};

/** 01 L-03: replies arrived below while an earlier part of the thread is in view. */
export const NewRepliesBelow: Story = {
  args: { rootPost: null, children: null, onShowNewReplies: fn() },
  render: (args) => (
    <ReferenceWindow>
      <TabFrame>
        <ThreadScreen
          header={<TabHeaderStandIn kind="thread" />}
          rootPost={
            <RootPost
              author={jinsu}
              timestamp="2:14 PM"
              sectionCounts={{ replies: 12, shares: 0, issues: 0, files: 0 }}
            >
              <p>Can someone check the dashboard numbers?</p>
            </RootPost>
          }
          composer={
            <Composer placeholder="Reply..." contextBar={threadContextBar} />
          }
          onShowNewReplies={args.onShowNewReplies}
        >
          {channelThreads("standard")}
        </ThreadScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "New replies" }),
    );
    await expect(args.onShowNewReplies).toHaveBeenCalledOnce();
  },
};
