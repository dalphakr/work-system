import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  annaMember,
  jinsuMember,
  projectMembers,
} from "@work-system/ui/screens/my-issues/issues.fixtures";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { dashboardOriginal, ShareRowExample } from "./share.fixtures";
import { anna, DashboardBody, jinsu } from "./thread.fixtures";
import type { ThreadMenuItemsProps } from "./thread-menu-items";

// The right-click menu of a thread (01 스레드의 우클릭 메뉴, 02 S-91~S-93, 03).

const meta = {
  title: "Patterns/Thread/Thread Menu",
  parameters: { layout: "fullscreen" },
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole("article");
    const { left, top, width, height } = row.getBoundingClientRect();
    await userEvent.pointer({
      keys: "[MouseRight]",
      target: row,
      coords: { clientX: left + width / 2, clientY: top + height / 2 },
    });
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function MenuRow({
  frame = "main",
  inChannelFeed,
  isPrivate,
  isAuthor,
  ...menu
}: Omit<ThreadMenuItemsProps, "frame"> & {
  frame?: ThreadMenuItemsProps["frame"];
}) {
  return (
    <div className="w-full max-w-356 bg-background">
      <ShareRowExample
        original={{ ...dashboardOriginal, author: isAuthor ? jinsu : anna }}
        context={inChannelFeed ? "channel" : "thread"}
        isPrivate={isPrivate}
        shares={isPrivate ? 0 : 3}
        menu={{ ...menu, frame }}
      >
        <DashboardBody />
      </ShareRowExample>
    </div>
  );
}

/** Someone else's thread in a channel feed. */
export const ChannelFeedRow: Story = {
  render: () => <MenuRow inChannelFeed canReply canReact canCreateIssue />,
};

/** The viewer's own thread: Edit and Delete. */
export const OwnThread: Story = {
  render: () => (
    <MenuRow inChannelFeed canReply canReact canCreateIssue isAuthor />
  ),
};

/** A followed thread in Later: Unfollow thread and Remove from Later (05 메뉴와 단축키에 더하는 항목). */
export const FollowedAndSaved: Story = {
  render: () => <MenuRow canReply canReact followed saved />,
};

/** The Private thread's Share item explains that the author must make it public. */
export const PrivateThread: Story = {
  render: () => <MenuRow canReply canReact isAuthor isPrivate />,
};

/** A Private reply under a Private parent: Make public waits for the parent. */
export const PrivateReplyUnderPrivateParent: Story = {
  render: () => (
    <MenuRow canReply canReact isAuthor isPrivate parentIsPrivate />
  ),
};

/** A row inside a drawer tab, where Open in drawer is left out (02 S-91). */
export const InDrawerTab: Story = {
  render: () => <MenuRow frame="drawer" canReply canReact isAuthor />,
};

/** The owner's AI thread while this device runs its Agent: Stop agent (04 우클릭 메뉴). */
export const AIThreadRunning: Story = {
  render: () => (
    <MenuRow canReply canReact isAuthor isPrivate canViewContext canStopAgent />
  ),
};

/** An Agent reply that failed: Retry (04 6-3). */
export const AgentReplyFailed: Story = {
  render: () => (
    <MenuRow canReply canReact isPrivate agentReply={{ canRetry: true }} />
  ),
};

const renameIssue = fn();

function IssueMenuRow({
  partial = false,
  canEdit = true,
  hasPullRequests,
}: {
  partial?: boolean;
  canEdit?: boolean;
  hasPullRequests?: boolean;
}) {
  const [assigneeId, setAssigneeId] = useState<string | null>(jinsuMember.id);
  const assigneeMenu = {
    members: projectMembers,
    assigneeId,
    onAssigneeChange: setAssigneeId,
    onClearAssignee: () => setAssigneeId(null),
  };
  const issue: ThreadMenuItemsProps["issue"] = partial
    ? {
        mode: "partial",
        onRename: canEdit ? renameIssue : undefined,
        assigneeMenu: canEdit ? assigneeMenu : undefined,
      }
    : {
        canSetCurrent: true,
        branch: "PRA-002-add-retries-and-typed-errors",
        canEdit: true,
        statusMenu: { status: "in-progress" },
        priorityMenu: { priority: "high" },
        assigneeMenu,
        branchAssigned: true,
        canRemove: !hasPullRequests,
        hasPullRequests,
      };
  return <MenuRow canReply canReact isAuthor canCreateIssue issue={issue} />;
}

/** An Issue without a PR: its author can remove the designation or delete the thread (IS-17, IS-18). */
export const IssueThread: Story = {
  render: () => <IssueMenuRow hasPullRequests={false} />,
  play: async (context) => {
    await meta.play(context);
    const page = within(context.canvasElement.ownerDocument.body);
    const copyIssueId = await page.findByRole("menuitem", {
      name: "Copy issue ID",
    });
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() => expect(copyIssueId).toBeVisible());
    await expect(
      page.getByRole("menuitem", { name: "Remove issue" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /Assign to…/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /^Delete/ }),
    ).not.toHaveAttribute("aria-disabled", "true");
  },
};

/** An Issue with PR threads under it: Delete is off and says why (IS-18). */
export const IssueWithPullRequests: Story = {
  render: () => <IssueMenuRow hasPullRequests />,
  play: async (context) => {
    await meta.play(context);
    const page = within(context.canvasElement.ownerDocument.body);
    const deleteItem = await page.findByRole("menuitem", { name: /^Delete/ });
    await expect(deleteItem).toHaveAttribute("aria-disabled", "true");
    await expect(deleteItem).toHaveTextContent(
      "This issue has pull requests and can't be deleted",
    );
    await expect(
      page.queryByRole("menuitem", { name: "Remove issue" }),
    ).toBeNull();
  },
};

/** Choose a member, then clear the assignment from the same thread's submenu (IS-19). */
export const AssignTo: Story = {
  render: () => <IssueMenuRow partial />,
  play: async (context) => {
    const page = within(context.canvasElement.ownerDocument.body);
    const { userEvent } = context;
    const trigger = { name: /Assign to…/ };
    async function openAssignees() {
      await waitFor(() =>
        expect(page.queryByRole("menuitem", trigger)).toBeNull(),
      );
      await meta.play(context);
      const item = await page.findByRole("menuitem", trigger);
      item.focus();
      await userEvent.keyboard("{ArrowRight}");
    }
    function option(name: string) {
      return page.findByRole("menuitem", { name: new RegExp(name) });
    }
    async function expectCurrent(name: string) {
      const item = within(await option(name));
      await waitFor(() => expect(item.getByLabelText("Current")).toBeVisible());
    }
    renameIssue.mockClear();
    await meta.play(context);
    await expect(
      page.queryByRole("menuitem", { name: "Copy issue ID" }),
    ).toBeNull();
    await userEvent.click(
      await page.findByRole("menuitem", { name: "Rename issue" }),
    );
    await expect(renameIssue).toHaveBeenCalledTimes(1);
    await openAssignees();
    await expectCurrent(jinsuMember.name);
    await userEvent.click(await option(annaMember.name));
    await openAssignees();
    await expectCurrent(annaMember.name);
    (await option("No assignee")).focus();
    await userEvent.keyboard("{Enter}");
    await openAssignees();
    await expectCurrent("No assignee");
  },
};

export const ReadOnlyIssue: Story = {
  render: () => <IssueMenuRow partial canEdit={false} />,
  play: async (context) => {
    await meta.play(context);
    const page = within(context.canvasElement.ownerDocument.body);
    await expect(
      await page.findByRole("menuitem", { name: /^Delete/ }),
    ).toHaveAttribute("aria-disabled", "true");
    for (const name of [
      /Assign to…/,
      /Rename issue/,
      /Copy issue ID/,
      /Create new issue/,
      /Remove issue/,
    ]) {
      await expect(page.queryByRole("menuitem", { name })).toBeNull();
    }
  },
};

/** A PR thread on GitHub. Delete is off (03 PR-14). */
export const PullRequestThread: Story = {
  render: () => (
    <MenuRow
      canReply
      canReact
      isAuthor
      pullRequest={{ state: "open", canChangeState: true, onGitHub: true }}
    />
  ),
};

/** Right-click the row to open the menu. */
export const RightClickRow: Story = {
  render: () => <MenuRow inChannelFeed canReply canReact canCreateIssue />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Share, 3 shares" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: /more/i }),
    ).not.toBeInTheDocument();
  },
};
