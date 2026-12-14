import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import { ShareDialogPreview, type ShareOriginal } from "./share.fixtures";
import type { ShareDialogProps, ShareTargetGroup } from "./share-dialog";
import { anna } from "./thread.fixtures";
import { ThreadActions } from "./thread-actions";
import { ThreadMenuItems } from "./thread-menu-items";
import { ThreadRow } from "./thread-row";

// A data channel thread becomes an Issue of a project by sharing it to a
// project channel (08 DC-11, P-163). The Dialog follows the share Dialog.

const meta = {
  title: "Patterns/Thread/Create Issue In Project",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const customersThread: ShareOriginal = {
  author: anna,
  location: "Workspace > public > customers",
  timestamp: "1 day ago",
  body: "Churned customers in November have no last_login_at. Can we backfill it from the events table?",
};

// The viewer's project channels, grouped by project (08 화면 절).
const projectChannelGroups: ShareTargetGroup[] = [
  {
    label: "Project A",
    targets: [
      { id: "project-a-discussion", kind: "channel", name: "# 논의" },
      { id: "project-a-notice", kind: "channel", name: "# 공지" },
      { id: "project-a-chat", kind: "channel", name: "# 잡담" },
    ],
  },
  {
    label: "Project B",
    targets: [{ id: "project-b-discussion", kind: "channel", name: "# 논의" }],
  },
];

const channelName = (targetId: string) =>
  projectChannelGroups
    .flatMap((group) => group.targets)
    .find((target) => target.id === targetId)?.name;

/** The data channel row. Its menu opens the Dialog, and creating shows the result notice. */
function DataChannelRow({ isPrivate = false }: { isPrivate?: boolean }) {
  const [open, setOpen] = useState(false);
  const [toasts] = useState(() => createToastManager());

  function showCreated(targetId: string) {
    toasts.add({
      title: `Created PRA-004 in ${channelName(targetId)}`,
      actionProps: { children: "View" },
    });
  }

  return (
    <div className="h-screen bg-background">
      <ContextMenu>
        <ContextMenuTrigger render={<div />} className="block select-text">
          <ThreadRow
            author={customersThread.author}
            timestamp={customersThread.timestamp}
            status={isPrivate ? "private" : undefined}
            actions={
              <ThreadActions
                context="channel"
                shares={isPrivate ? 0 : 1}
                isPrivate={isPrivate}
                showLinks={false}
              />
            }
          >
            <p>{customersThread.body}</p>
          </ThreadRow>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">
          <ThreadMenuItems
            frame="main"
            inChannelFeed
            canReply
            canReact
            isPrivate={isPrivate}
            canCreateIssueInProject
            onAction={(action) => {
              if (action === "create-issue-in-project") setOpen(true);
            }}
          />
        </ContextMenuContent>
      </ContextMenu>
      <ShareDialogPreview
        variant="create-issue-in-project"
        open={open}
        onOpenChange={setOpen}
        original={customersThread}
        groups={projectChannelGroups}
        onSend={showCreated}
      />
      <Toaster toastManager={toasts} timeout={0} />
    </div>
  );
}

async function openRowMenu(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const row = canvas.getByRole("article");
  const { left, top, width, height } = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      clientX: left + width / 2,
      clientY: top + height / 2,
    }),
  );
  return within(canvasElement.ownerDocument.body).findByRole("menuitem", {
    name: /Create issue in project…/,
  });
}

/**
 * Create issue in project… sits where Create new issue goes. Picking a
 * project channel and sending creates the Issue there, and the viewer stays
 * in the data channel with the result notice.
 */
export const CreateIssue: Story = {
  render: () => <DataChannelRow />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const item = await openRowMenu(canvasElement);
    await expect(item).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.click(item);
    const dialog = within(await page.findByRole("dialog"));
    // The dialog fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(
        dialog.getByRole("heading", { name: "Create issue in project" }),
      ).toBeVisible(),
    );
    await userEvent.click(
      dialog.getAllByRole("option", { name: "# 논의" })[0] as HTMLElement,
    );
    await userEvent.click(dialog.getByRole("button", { name: "Create issue" }));
    // The result notice is a toast with the dialog role, so name the dialog that closes.
    await waitFor(() =>
      expect(
        page.queryByRole("dialog", { name: "Create issue in project" }),
      ).not.toBeInTheDocument(),
    );
    const notice = await page.findByText("Created PRA-004 in # 논의");
    await waitFor(() => expect(notice).toBeVisible());
    await waitFor(() =>
      expect(page.getByRole("button", { name: "View" })).toBeVisible(),
    );
  },
};

/** A Private thread is made public first, so the item is off with its reason (01 T-45). */
export const PrivateThread: Story = {
  render: () => <DataChannelRow isPrivate />,
  play: async ({ canvasElement }) => {
    const item = await openRowMenu(canvasElement);
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveTextContent(
      "Make this thread public to share it.",
    );
  },
};

function DialogStory({
  groups = projectChannelGroups,
  query,
  selectedTargetId,
  loading,
  loadError,
  error,
  message,
  sending,
}: Partial<
  Pick<
    ShareDialogProps,
    "groups" | "query" | "selectedTargetId" | "loading" | "loadError" | "error"
  >
> & { message?: string; sending?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="flex h-screen items-center justify-center bg-sidebar">
      {!open && (
        <Button onClick={() => setOpen(true)}>Create issue in project</Button>
      )}
      <ShareDialogPreview
        variant="create-issue-in-project"
        open={open}
        onOpenChange={setOpen}
        original={customersThread}
        groups={groups}
        initialQuery={query}
        initialTargetId={selectedTargetId}
        initialMessage={message}
        loading={loading}
        loadError={loadError}
        error={error}
        sending={sending}
      />
    </div>
  );
}

/** Project channels the viewer can post to, grouped by project. Send stays off until one is picked. */
export const DialogChooseChannel: Story = {
  render: () => <DialogStory />,
};

/** Searching by channel or project name. */
export const DialogSearch: Story = {
  render: () => <DialogStory query="Project B" />,
};

/** A channel is picked and a message is added. */
export const DialogChannelSelected: Story = {
  render: () => (
    <DialogStory
      selectedTargetId="project-a-discussion"
      message="Let's backfill last_login_at before the churn report."
    />
  ),
};

/** Creating the Issue. Create issue holds a Spinner and can't be pressed again. */
export const DialogCreating: Story = {
  render: () => (
    <DialogStory
      selectedTargetId="project-a-discussion"
      message="Let's backfill last_login_at before the churn report."
      sending
    />
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await expect(
      await page.findByRole("button", { name: "Create issue" }),
    ).toBeDisabled();
  },
};

/** Someone in the channel can't view the original and will see a locked card (01 D-31). */
export const DialogChannelWithoutAccess: Story = {
  render: () => (
    <DialogStory
      groups={[
        {
          label: "Project A",
          targets: [
            {
              id: "project-a-discussion",
              kind: "channel",
              name: "# 논의",
              hasViewersWithoutAccess: true,
            },
          ],
        },
      ]}
      selectedTargetId="project-a-discussion"
    />
  ),
};

/** Channels are loading. */
export const DialogLoading: Story = {
  render: () => <DialogStory groups={[]} loading />,
};

/** The channels couldn't load. Retry asks for them again. */
export const DialogLoadFailed: Story = {
  render: () => <DialogStory groups={[]} loadError />,
};

/** The viewer has no project channel to post to. */
export const DialogNoChannels: Story = {
  render: () => <DialogStory groups={[]} />,
};

/** Creating failed. The Dialog stays open and sends again with the same share_id. */
export const DialogFailed: Story = {
  render: () => (
    <DialogStory
      selectedTargetId="project-a-discussion"
      message="Let's backfill last_login_at before the churn report."
      error="Couldn't create the issue. Can't reach the server."
    />
  ),
};
