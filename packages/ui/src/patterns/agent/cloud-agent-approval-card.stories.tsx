import type { Meta, StoryObj } from "@storybook/react-vite";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import type {
  ThreadPerson,
  ThreadSize,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  CloudAgentApprovalCard,
  type CloudAgentApprovalCardProps,
  CloudPostTarget,
} from "./cloud-agent-approval-card";

const dot: ThreadPerson = {
  name: "Dot",
  cloudAgent: { service: "ChatGPT Dot", connectedBy: "Jinsu Choi" },
};

type Request = Omit<
  CloudAgentApprovalCardProps,
  "canDecide" | "onAllow" | "onDeny" | "onRetry"
>;

interface Example {
  mention: string;
  answer: string;
  request: Request;
}

const merge: Example = {
  mention: "@Dot Merge PRA-002 once the checks pass.",
  answer: "The checks passed. Merging needs approval.",
  request: {
    id: "cloud-merge",
    title: "Merge PRA-002?",
    group: "Pull requests",
    requestedBy: "Jinsu Choi",
    target: (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">
          PRA-002 Add retries and typed errors to outbound payment calls
        </span>
        <span className="font-mono text-xs text-muted-foreground">
          pra-002-add-retries-and-typed-errors → main
        </span>
      </div>
    ),
    reason: "You asked me to merge PRA-002 once the checks pass.",
  },
};

const deletePost: Example = {
  mention: "@Dot Delete the duplicate thread about the release date.",
  answer: "I found the duplicate. Deleting it needs approval.",
  request: {
    id: "cloud-delete",
    title: "Delete this thread?",
    group: "Posts",
    requestedBy: "Jinsu Choi",
    target: (
      <CloudPostTarget
        author="Anna"
        channel="#잡담"
        postedAt="2026-11-18T09:14:00+09:00"
        excerpt="The release moves to Dec 11. I'll update the schedule…"
        moreLines={4}
      />
    ),
    affected: ["Everyone in #잡담"],
    reason:
      "The same announcement was posted twice. The other thread has the replies.",
  },
};

const archive: Example = {
  mention: "@Dot Archive #공지. Announcements go to #전체 공지 now.",
  answer: "Archiving a channel needs approval.",
  request: {
    id: "cloud-archive",
    title: "Archive #공지?",
    group: "Channels and conversations",
    requestedBy: "Jinsu Choi",
    changes: [{ property: "Channel", from: "Active", to: "Archived" }],
    affected: ["12 members of #공지"],
    reason:
      "You asked me to archive #공지 now that announcements go to #전체 공지.",
  },
};

const manage: Example = {
  mention: "@Dot Make Anna an admin of this workspace.",
  answer: "Changing a role needs approval.",
  request: {
    id: "cloud-manage",
    title: "Change Anna's role?",
    group: "Members",
    requestedBy: "Jinsu Choi",
    changes: [{ property: "Role", from: "Member", to: "Admin" }],
    reason: "You asked me to make Anna an admin.",
  },
};

const deleteProject: Example = {
  mention: "@Dot Delete the archived Payments Migration project for good.",
  answer: "Deleting a project permanently needs its owner's approval.",
  request: {
    id: "cloud-delete-project",
    title: "Delete Payments Migration permanently?",
    group: "Projects",
    requestedBy: "Jinsu Choi",
    target: (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">Payments Migration</span>
        <span className="font-mono text-xs text-muted-foreground">
          work-system/payments-migration · Archived
        </span>
      </div>
    ),
    affected: [
      "All channels, threads, and issues will be permanently deleted. The GitHub repository is not deleted.",
    ],
    reason: "You asked me to delete the archived Payments Migration project.",
    confirmName: "Payments Migration",
  },
};

function Conversation({
  example,
  size = "compact",
  card,
}: {
  example: Example;
  size?: ThreadSize;
  card: CloudAgentApprovalCardProps;
}) {
  return (
    <ThreadList>
      <ThreadRow
        author={jinsu}
        size={size}
        timestamp="10:02 AM"
        actions={<ThreadActions context="channel" />}
      >
        <p>{example.mention}</p>
      </ThreadRow>
      <ThreadRow
        author={dot}
        size={size}
        timestamp="10:03 AM"
        attachments={<CloudAgentApprovalCard {...card} />}
        actions={<ThreadActions context="channel" />}
      >
        <p>{example.answer}</p>
      </ThreadRow>
    </ThreadList>
  );
}

const meta = {
  title: "Patterns/Agent/Cloud Agent Approval Card",
  component: CloudAgentApprovalCard,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      // token-check-ignore-next-line: split tab width 710.
      <div className="w-[710px] max-w-full bg-background">
        <Story />
      </div>
    ),
  ],
  args: { ...merge.request, canDecide: true, onAllow: fn(), onDeny: fn() },
  render: (args) => <Conversation example={merge} card={args} />,
} satisfies Meta<typeof CloudAgentApprovalCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A member who can merge in Project A sees Allow and Deny under the pull request and the agent's reason. */
export const Merge: Story = {
  play: async ({ canvas }) => {
    for (const name of ["Allow", "Deny"]) {
      await expect(canvas.getByRole("button", { name })).toHaveAttribute(
        "data-variant",
        name === "Allow" ? "default" : "outline",
      );
    }
  },
};

/** Deleting a post shows the post and who will stop seeing it. */
export const Delete: Story = {
  args: { target: undefined, ...deletePost.request },
  render: (args) => <Conversation example={deletePost} card={args} />,
};

/** Archiving a channel shows the change and the members it reaches. */
export const Archive: Story = {
  args: { target: undefined, ...archive.request },
  render: (args) => <Conversation example={archive} card={args} />,
};

/** Managing a workspace, such as a member's role, shows each old and new value. */
export const Manage: Story = {
  args: { target: undefined, ...manage.request },
  render: (args) => <Conversation example={manage} card={args} />,
};

/** Members without the permission read the request and see who can answer it. */
export const WaitingForDecider: Story = {
  args: {
    canDecide: false,
    waitingFor:
      "Waiting for a member who can merge pull requests in Project A.",
  },
};

/** After Allow, the card is locked while the action runs. */
export const Sending: Story = { args: { sending: true } };

export const SendError: Story = {
  args: {
    sendError: "The server didn't respond.",
    onRetry: fn(),
  },
};

/** The answer, who gave it, and when. The request details fold under the summary. */
export const Allowed: Story = {
  args: {
    status: "allowed",
    respondedBy: "Anna",
    respondedAt: "2m ago",
    respondedAtTitle: "December 4, 2026 at 10:05 AM",
  },
};

/** An allowed action that didn't complete keeps its reason visible. */
export const AllowedButFailed: Story = {
  args: {
    title: "Merge PRA-003?",
    target: (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">
          PRA-003 Simplify the navigation menu
        </span>
        <span className="font-mono text-xs text-muted-foreground">
          pra-003-simplify-the-navigation-menu → main
        </span>
      </div>
    ),
    status: "allowed",
    respondedBy: "Anna",
    respondedAt: "2m ago",
    failure: "Couldn't merge PRA-003. Conflicts with main.",
  },
};

export const Denied: Story = {
  args: {
    status: "denied",
    respondedBy: "Jinsu Choi",
    respondedAt: "Just now",
  },
};

/** Disconnecting the agent cancels its open requests (04 rule 9-17). */
export const Canceled: Story = { args: { status: "canceled" } };

/** Permanent project deletion: Allow turns on when the owner types the project name (04 rule 9-17, P-277). */
export const DeleteProject: Story = {
  args: { ...deleteProject.request },
  render: (args) => <Conversation example={deleteProject} card={args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Allow" })).toBeDisabled();
  },
};

/** A name that doesn't match exactly keeps Allow off. */
export const DeleteProjectMistyped: Story = {
  ...DeleteProject,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      canvas.getByLabelText("Type Payments Migration to confirm."),
      "payments migration",
    );
    await expect(canvas.getByRole("button", { name: "Allow" })).toBeDisabled();
  },
};

export const DeleteProjectNameMatched: Story = {
  ...DeleteProject,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      canvas.getByLabelText("Type Payments Migration to confirm."),
      "Payments Migration",
    );
    await expect(canvas.getByRole("button", { name: "Allow" })).toBeEnabled();
  },
};

/** Members who aren't the project owner don't see the name input. */
export const DeleteProjectWaitingForOwner: Story = {
  args: {
    ...deleteProject.request,
    canDecide: false,
    waitingFor: "Waiting for Anna, the owner of Payments Migration.",
  },
  render: (args) => <Conversation example={deleteProject} card={args} />,
};

const widths: ReadonlyArray<{ width: string; size: ThreadSize }> = [
  { width: "w-356", size: "standard" },
  // token-check-ignore-next-line: split tab width 710.
  { width: "w-[710px]", size: "compact" },
  { width: "w-120", size: "floating" },
];

/** Each kind in a main tab (1424), a split tab (710), and a floating tab or Drawer (480). */
export const Widths: Story = {
  decorators: [(Story) => <Story />],
  render: () => (
    <div className="flex items-start gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div key={size} className={`${width} shrink-0 bg-background`}>
          {[merge, deletePost, archive, manage, deleteProject].map(
            (example) => (
              <Conversation
                key={example.request.id}
                example={example}
                size={size}
                card={{
                  ...example.request,
                  canDecide: true,
                  onAllow: () => {},
                  onDeny: () => {},
                }}
              />
            ),
          )}
        </div>
      ))}
    </div>
  ),
};
