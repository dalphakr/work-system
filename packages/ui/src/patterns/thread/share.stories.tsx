import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { type ReactNode, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ReplyList } from "./reply-list";
import {
  dashboardOriginal,
  ShareDialogPreview,
  type ShareOriginal,
  ShareRowExample,
} from "./share.fixtures";
import type { ShareDialogProps } from "./share-dialog";
import { SharedThreadCard } from "./shared-thread-card";
import {
  anna,
  customerDataShareTargets,
  DashboardBody,
  dashboardFileShareTargets,
  jinsu,
  mina,
  shareTargetGroups,
} from "./thread.fixtures";

// Sharing a thread to another channel, DM, or the self chat (P-024, 01 T-40~T-45, 05 DM-12, DM-13).

const meta = {
  title: "Patterns/Thread/Share",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const originalCard = {
  author: dashboardOriginal.author,
  location: dashboardOriginal.location,
  timestamp: dashboardOriginal.timestamp,
  children: <DashboardBody />,
};

const replyOriginal: ShareOriginal = {
  author: anna,
  location: dashboardOriginal.location,
  timestamp: "November 19, 2026",
  body: "Follow-up meeting scheduled for next Tuesday",
};

const privateOriginal: ShareOriginal = {
  author: jinsu,
  location: "Project A > # 잡담",
  timestamp: "1 day ago",
  body: "Private AI Chat example 🧵",
};

const sharedPost: ShareOriginal = {
  author: anna,
  location: "Project A > # 잡담",
  timestamp: "November 19, 2026",
  body: "참고하세요",
};

function openDashboardStory() {
  window.open("./?path=/story/screens-thread--reference", "_blank", "noopener");
}

function Frame({
  children,
  narrow = false,
}: {
  children: ReactNode;
  narrow?: boolean;
}) {
  return (
    <div
      className={
        narrow
          ? "w-full max-w-120 bg-background"
          : "w-full max-w-356 bg-background"
      }
    >
      {children}
    </div>
  );
}

async function openRowMenu(row: HTMLElement) {
  const { left, top, width, height } = row.getBoundingClientRect();
  await userEvent.pointer({
    keys: "[MouseRight]",
    target: row,
    coords: { clientX: left + width / 2, clientY: top + height / 2 },
  });
  return within(await within(row.ownerDocument.body).findByRole("menu"));
}

function checkShareEntryPoints(
  original: ShareOriginal,
  count: number,
): NonNullable<Story["play"]> {
  return async ({ canvas, canvasElement, step }) => {
    const page = within(canvasElement.ownerDocument.body);
    const row = canvas.getByRole("article");
    const share = within(row).getByRole("button", { name: /^Share,/ });

    async function findOriginal() {
      const dialog = await page.findByRole("dialog", { name: "Share thread" });
      const card = dialog.querySelector('[data-slot="composer-shared-thread"]');
      // The dialog fades in from opacity 0, so wait until it has shown.
      await waitFor(() => expect(card).toBeVisible());
      await expect(card).toHaveTextContent(original.author.name);
      await expect(card).toHaveTextContent(original.location);
      await expect(card).toHaveTextContent(original.timestamp);
      await expect(card).toHaveTextContent(original.body.replace(/\s+/g, " "));
      return within(dialog);
    }

    await step("Open the share count and dismiss with Escape", async () => {
      await expect(share).toHaveTextContent(new RegExp(`^${count}$`));
      await expect(
        within(row).queryByRole("button", { name: /more/i }),
      ).not.toBeInTheDocument();
      await userEvent.click(share);
      const dialog = await findOriginal();
      await expect(dialog.getByRole("button", { name: "Send" })).toBeDisabled();
      await userEvent.keyboard("{Escape}");
      await waitFor(() =>
        expect(page.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    });

    await step(
      "Share the same original from the row's context menu",
      async () => {
        const menu = await openRowMenu(row);
        await userEvent.click(menu.getByRole("menuitem", { name: /^Share\b/ }));
        const dialog = await findOriginal();
        await userEvent.type(dialog.getByRole("combobox"), "Mina");
        await userEvent.click(
          await dialog.findByRole("option", { name: /Mina/ }),
        );
        const send = dialog.getByRole("button", { name: "Send" });
        await expect(send).toBeEnabled();
        await userEvent.click(send);
        await waitFor(() =>
          expect(page.queryByRole("dialog")).not.toBeInTheDocument(),
        );
      },
    );
  };
}

/** An unshared channel thread shows the paper plane and zero (T-45). */
export const ShareButton: Story = {
  render: () => (
    <Frame>
      <ShareRowExample>
        <DashboardBody />
      </ShareRowExample>
    </Frame>
  ),
  play: checkShareEntryPoints(dashboardOriginal, 0),
};

/** A channel thread that has been shared three times. */
export const ShareButtonWithCount: Story = {
  render: () => (
    <Frame>
      <ShareRowExample shares={3}>
        <DashboardBody />
      </ShareRowExample>
    </Frame>
  ),
  play: async ({ canvas, canvasElement }) => {
    const share = canvas.getByRole("button", { name: "Share, 3 shares" });
    await expect(share).toHaveTextContent(/^3$/);
    canvas.getByRole("button", { name: "Reply" }).focus();
    await userEvent.tab();
    await expect(share).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole("dialog", { name: "Share thread" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Close" }),
    );
    await waitFor(() =>
      expect(page.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  },
};

/** In a reply list, Share uses the reply as its source (T-45). */
export const ReplyShareButton: Story = {
  render: () => (
    <Frame>
      <ReplyList>
        <ShareRowExample context="thread" original={replyOriginal} shares={1} />
      </ReplyList>
    </Frame>
  ),
  play: checkShareEntryPoints(replyOriginal, 1),
};

/** A channel feed can receive a reply count before it has any replier avatars. */
export const ChannelRepliesWithoutReplierPreview: Story = {
  render: () => (
    <Frame>
      <ShareRowExample replies={{ count: 2, people: [] }}>
        <DashboardBody />
      </ShareRowExample>
    </Frame>
  ),
  play: async ({ canvas }) => {
    const replies = canvas.getByRole("button", { name: "2 replies" });
    await expect(replies).toHaveTextContent(/^2$/);
    await expect(
      replies.querySelector("svg.lucide-message-circle"),
    ).toBeVisible();
  },
};

/** A Private thread explains why Share is disabled at both entry points (T-45). */
export const ShareButtonPrivate: Story = {
  render: () => (
    <Frame>
      <ShareRowExample original={privateOriginal} isPrivate withAgent />
    </Frame>
  ),
  play: async ({ canvas, canvasElement, step }) => {
    const row = canvas.getByRole("article");
    const share = within(row).getByRole("button", { name: "Share, 0 shares" });
    const page = within(canvasElement.ownerDocument.body);
    const reason = "Make this thread public to share it.";

    await step("Read the reason on hover and keyboard focus", async () => {
      await expect(share).toHaveAttribute("aria-disabled", "true");
      await expect(share).not.toHaveAttribute("disabled");
      await expect(share).toHaveTextContent(/^$/);
      await userEvent.hover(share);
      await expect(await page.findByRole("tooltip")).toHaveTextContent(reason);
      await userEvent.unhover(share);
      await waitFor(() =>
        expect(page.queryByRole("tooltip")).not.toBeInTheDocument(),
      );
      within(row).getByRole("button", { name: "Reply" }).focus();
      await userEvent.tab();
      await expect(share).toHaveFocus();
      await expect(await page.findByRole("tooltip")).toHaveTextContent(reason);
      await userEvent.keyboard("{Enter}");
      await expect(page.queryByRole("dialog")).not.toBeInTheDocument();
      await userEvent.tab();
    });

    await step("Read the disabled Share item's second line", async () => {
      const menu = await openRowMenu(row);
      const item = menu.getByRole("menuitem", { name: /^Share\b/ });
      await expect(item).toHaveAttribute("aria-disabled", "true");
      // The menu fades in from opacity 0, so wait until it has shown.
      await waitFor(() => expect(within(item).getByText(reason)).toBeVisible());
      await userEvent.keyboard("{Escape}");
      await waitFor(() =>
        expect(page.queryByRole("menu")).not.toBeInTheDocument(),
      );
      await expect(page.queryByRole("dialog")).not.toBeInTheDocument();
    });
  },
};

/** Card of the original: author, location, time, and the first three lines (01 T-41). */
export const OriginalCard: Story = {
  render: () => (
    <Frame>
      <div className="max-w-300 p-6">
        <SharedThreadCard
          status="available"
          onOpen={openDashboardStory}
          {...originalCard}
        />
      </div>
    </Frame>
  ),
};

/** The card in a floating tab (480). */
export const OriginalCardNarrow: Story = {
  render: () => (
    <Frame narrow>
      <div className="p-4">
        <SharedThreadCard
          status="available"
          onOpen={openDashboardStory}
          {...originalCard}
        />
      </div>
    </Frame>
  ),
};

/** The original was deleted (01 T-44). */
export const OriginalDeleted: Story = {
  render: () => (
    <Frame>
      <div className="max-w-300 p-6">
        <SharedThreadCard status="deleted" />
      </div>
    </Frame>
  ),
};

/**
 * The viewer can't see the original, such as a thread of a private project
 * shared to a workspace channel (P-056). Its place and author stay hidden.
 */
export const OriginalNoAccess: Story = {
  render: () => (
    <Frame>
      <div className="max-w-300 p-6">
        <SharedThreadCard status="no-access" />
      </div>
    </Frame>
  ),
};

/** A shared thread in a channel. Replies, reactions, and shares work as on any thread. */
export const SharedThreadRow: Story = {
  render: () => (
    <Frame>
      <ShareRowExample
        original={sharedPost}
        replies={{ count: 2, people: [jinsu, anna] }}
        attachments={
          <SharedThreadCard
            status="available"
            onOpen={openDashboardStory}
            {...originalCard}
          />
        }
      />
    </Frame>
  ),
};

/** A shared thread whose original the viewer can't see. The post and its replies show as usual (P-056). */
export const SharedThreadRowNoAccess: Story = {
  render: () => (
    <Frame>
      <ShareRowExample
        original={{
          ...sharedPost,
          body: "Sharing the plan from Project B. Ask me if you need the details.",
        }}
        replies={{ count: 2, people: [jinsu, anna] }}
        attachments={<SharedThreadCard status="no-access" />}
      />
    </Frame>
  ),
};

/** A shared thread without a message, whose original was deleted. */
export const SharedThreadRowOriginalDeleted: Story = {
  render: () => (
    <Frame>
      <ShareRowExample
        original={{ ...sharedPost, body: "" }}
        attachments={<SharedThreadCard status="deleted" />}
      />
    </Frame>
  ),
};

function DialogStory({
  groups,
  query,
  selectedTargetId,
  loading,
  loadError,
  error,
  message,
  originalLocation = dashboardOriginal.location,
}: Pick<
  ShareDialogProps,
  "groups" | "query" | "selectedTargetId" | "loading" | "loadError" | "error"
> & {
  message?: string;
  originalLocation?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div className="flex h-screen items-center justify-center bg-sidebar">
      {!open && <Button onClick={() => setOpen(true)}>Share thread</Button>}
      <ShareDialogPreview
        open={open}
        onOpenChange={setOpen}
        groups={groups}
        original={{ ...dashboardOriginal, location: originalLocation }}
        initialQuery={query}
        initialTargetId={selectedTargetId}
        initialMessage={message}
        loading={loading}
        loadError={loadError}
        error={error}
      />
    </div>
  );
}

/**
 * Pick where to share: every channel, open conversation, and person without a
 * DM yet (01 공유 Dialog, P-056). Send stays off until a place is picked.
 */
export const DialogChooseTarget: Story = {
  render: () => <DialogStory groups={shareTargetGroups} />,
};

/** Searching by name. Picking a person shares to the 1:1 DM with them. */
export const DialogSearch: Story = {
  render: () => <DialogStory groups={shareTargetGroups} query="an" />,
};

/** A place is picked and a message is added. The composer's send button shares. */
export const DialogTargetSelected: Story = {
  render: () => (
    <DialogStory
      groups={shareTargetGroups}
      selectedTargetId="dm-anna"
      message="Let's talk here"
    />
  ),
};

/** Places are loading. */
export const DialogLoading: Story = {
  render: () => <DialogStory groups={[]} loading />,
};

/** No place can receive the thread. */
export const DialogNoPlaces: Story = {
  render: () => <DialogStory groups={[]} />,
};

/** The places couldn't load. Retry asks for them again (01 공유 Dialog). */
export const DialogLoadFailed: Story = {
  render: () => <DialogStory groups={[]} loadError />,
};

/** Nothing matches the search text. */
export const DialogNoMatches: Story = {
  render: () => <DialogStory groups={shareTargetGroups} query="roadmap" />,
};

/**
 * With no search text, Files lists the files opened recently on this device
 * and Data the RDBs the viewer belongs to (01 D-42, P-135). The list is
 * scrolled to the two groups.
 */
export const DialogFilesAndData: Story = {
  render: () => <DialogStory groups={shareTargetGroups} />,
  play: async () => {
    const list = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '[data-slot="share-dialog"] [cmdk-list]',
      );
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    list.scrollTop = list.scrollHeight;
  },
};

/**
 * Searching finds files in the viewer's projects with the project name. A
 * long folder truncates and the file name stays (01 D-42, 06 FN-04).
 */
export const DialogSearchFiles: Story = {
  render: () => (
    <DialogStory groups={[dashboardFileShareTargets]} query="dashboard" />
  ),
};

/** Searching finds Schemas, Tables, and Metric Views in the viewer's RDBs (01 D-42). */
export const DialogSearchData: Story = {
  render: () => (
    <DialogStory
      groups={[customerDataShareTargets]}
      query="customer"
      selectedTargetId="table-customers"
    />
  ),
};

/**
 * A thread of the private Project B shared to a file of Project A. Some
 * members of Project A can't view the original (01 D-31).
 */
export const DialogFileWithoutAccess: Story = {
  render: () => (
    <DialogStory
      originalLocation="Project B > # 논의"
      groups={[
        {
          label: "Files",
          targets: [
            {
              id: "file-guide",
              kind: "file",
              name: "Project A > docs/안내.md",
              file: { project: "Project A", path: "docs/안내.md" },
              hasViewersWithoutAccess: true,
            },
          ],
        },
      ]}
      query="안내"
      selectedTargetId="file-guide"
    />
  ),
};

/** Sharing failed. The Dialog stays open (01 공유 Dialog). */
export const DialogFailed: Story = {
  render: () => (
    <DialogStory
      groups={shareTargetGroups}
      selectedTargetId="dm-anna"
      message="Let's talk here"
      error="Couldn't share this thread. Can't reach the server."
    />
  ),
};

/**
 * A thread of the private Project B shared to a workspace channel. Some
 * people there can't view the original, so a notice follows Share to and
 * Share stays on (01 D-31).
 */
export const DialogTargetWithoutAccess: Story = {
  render: () => (
    <DialogStory
      originalLocation="Project B > # 논의"
      groups={[
        {
          label: "Channels",
          targets: [
            {
              id: "all-hands",
              kind: "channel",
              name: "# 전체 공지",
              hasViewersWithoutAccess: true,
            },
            {
              id: "project-b-notice",
              kind: "channel",
              name: "Project B > # 공지",
            },
          ],
        },
        {
          label: "People",
          targets: [
            {
              id: "person-mina",
              kind: "person",
              name: "Mina",
              person: mina,
              hasViewersWithoutAccess: true,
            },
          ],
        },
      ]}
      selectedTargetId="all-hands"
    />
  ),
};
