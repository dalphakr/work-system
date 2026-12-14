import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { expect, waitFor, within } from "storybook/test";
import { DeleteThreadDialog } from "./delete-thread-dialog";
import {
  MakePublicDialog,
  type MakePublicDialogProps,
  type MakePublicScope,
} from "./make-public-dialog";

// Make public (01 공개 전환 Dialog, 04 11-2~11-4, 04 공개 전환 Dialog) and Delete thread (01 삭제 확인).

const meta = {
  title: "Patterns/Thread/Dialogs",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="h-screen bg-sidebar">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type MakePublicStoryProps = Omit<
  MakePublicDialogProps,
  "open" | "location" | "scope" | "onScopeChange" | "agent"
> & {
  defaultScope?: MakePublicScope;
  agent?: { running?: boolean };
};

function MakePublicStory({
  defaultScope = "thread_only",
  agent,
  ...props
}: MakePublicStoryProps) {
  const [scope, setScope] = React.useState(defaultScope);
  const [includeWorkLogs, setIncludeWorkLogs] = React.useState(true);
  return (
    <MakePublicDialog
      open
      location="# 잡담"
      scope={scope}
      onScopeChange={setScope}
      agent={
        agent && {
          running: agent.running,
          includeWorkLogs,
          onIncludeWorkLogsChange: setIncludeWorkLogs,
        }
      }
      {...props}
    />
  );
}

/** A Private thread without Private replies. The Dialog doesn't ask the scope (01 V-06). */
export const MakePublic: Story = {
  render: () => <MakePublicStory privateReplyCount={0} />,
};

/** Private replies under the thread: Thread only is the default. */
export const MakePublicWithReplies: Story = {
  render: () => <MakePublicStory privateReplyCount={3} />,
};

/** A thread written with the local Agent, with all replies picked: Include work logs is on (04 11-3). */
export const MakePublicAgentThread: Story = {
  render: () => (
    <MakePublicStory
      privateReplyCount={10}
      defaultScope="with_replies"
      agent={{}}
    />
  ),
};

/** A run hasn't finished, so only the thread can be made public (04 11-4). */
export const MakePublicAgentRunning: Story = {
  render: () => (
    <MakePublicStory privateReplyCount={10} agent={{ running: true }} />
  ),
};

/** Posts that aren't on the server yet block publishing (04 11-4, 13-4). */
export const MakePublicWaitingToSync: Story = {
  render: () => (
    <MakePublicStory privateReplyCount={10} agent={{}} waitingToSync />
  ),
};

export const MakePublicInProgress: Story = {
  render: () => <MakePublicStory privateReplyCount={3} publishing />,
};

/** The failed step and why (04 공개 전환 Dialog). */
export const MakePublicFailed: Story = {
  render: () => (
    <MakePublicStory
      privateReplyCount={3}
      error={{
        step: "Couldn't make this thread public",
        reason: "Can't reach the server.",
      }}
    />
  ),
};

/** A Private PR thread from the local Agent: the branch, the files, and the Private Issue (04, 03). */
export const CreatePullRequest: Story = {
  render: () => (
    <MakePublicStory
      privateReplyCount={4}
      agent={{}}
      target={{
        kind: "pull-request",
        branch: "PRA-006-draft-the-agenda-for-the-follow-up-meeting",
        fileCount: 2,
        tableCount: 1,
        privateIssueId: "PRA-006",
      }}
    />
  ),
};

/** Pushing failed (04 공개 전환 Dialog). */
export const CreatePullRequestFailed: Story = {
  render: () => (
    <MakePublicStory
      privateReplyCount={4}
      agent={{}}
      target={{
        kind: "pull-request",
        branch: "PRA-001-redesign-the-client-dashboard",
        fileCount: 7,
      }}
      error={{
        step: "Couldn't push PRA-001-redesign-the-client-dashboard",
        reason:
          "Updates were rejected because the remote contains work that you do not have locally.",
      }}
    />
  ),
};

/** A Private review: its result and inline comments go to GitHub (04, 03). */
export const SubmitReview: Story = {
  render: () => (
    <MakePublicStory
      privateReplyCount={2}
      agent={{}}
      target={{ kind: "review", result: "approve", inlineCommentCount: 3 }}
    />
  ),
};

export const DeleteThread: Story = {
  render: () => <DeleteThreadDialog open hasReplies={false} />,
};

/** Replies stay, and the thread shows as deleted (01 T-21). */
export const DeleteThreadWithReplies: Story = {
  render: () => <DeleteThreadDialog open hasReplies />,
};

/** An Issue thread without PR threads. Deleting it removes the Issue (03 IS-18). */
export const DeleteIssueThread: Story = {
  render: () => (
    <DeleteThreadDialog open hasReplies={false} issueId="PRA-004" />
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const description = await page.findByText(
      "This can't be undone. The issue PRA-004 will be removed. Its ID won't be reused.",
    );
    // The dialog fades in from opacity 0, so wait until it has shown.
    await waitFor(() => expect(description).toBeVisible());
  },
};

/** The same Issue thread with replies. */
export const DeleteIssueThreadWithReplies: Story = {
  render: () => <DeleteThreadDialog open hasReplies issueId="PRA-004" />,
};
