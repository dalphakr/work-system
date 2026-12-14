import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ReferenceWindow,
  referenceTabs,
  threadFloatingTabs,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import { within } from "storybook/test";
import {
  IssueChannelTab,
  IssueThreadTab,
  issueThreadTab,
  issueThreadTabs,
  privateIssueThreadTab,
} from "./issue-thread.fixtures";

const meta = {
  title: "Screens/Issue thread",
  component: ThreadScreen,
  parameters: { layout: "fullscreen" },
  args: { rootPost: null, children: null },
} satisfies Meta<typeof ThreadScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Figma: Macbook Pro 16 7 (180:7346). */
export const Reference: Story = {
  render: () => (
    <ReferenceWindow
      tabs={issueThreadTabs}
      activeTabId={issueThreadTab.id}
      floatingTabs={threadFloatingTabs}
    >
      <IssueThreadTab size="standard" composerFocused />
    </ReferenceWindow>
  ),
};

const openMore: NonNullable<Story["play"]> = async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole("button", { name: "More" }));
};

export const ShareMenu: Story = { ...Reference, play: openMore };

export const FloatingShareMenu: Story = {
  render: () => (
    <ReferenceWindow
      floatingTabs={[issueThreadTab, ...threadFloatingTabs]}
      floating={<IssueThreadTab size="floating" frame="floating" />}
    >
      <IssueChannelTab />
    </ReferenceWindow>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getByRole("dialog")).getByRole("button", { name: "More" }),
    );
  },
};

export const ReplyShareDialog: Story = {
  ...Reference,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Share, 3 shares" }),
    );
  },
};

/** PRA-006 and its author's reply are both Private (01 T-08, T-45, V-03). */
export const PrivateShareMenu: Story = {
  render: () => (
    <ReferenceWindow
      tabs={issueThreadTabs.map((tab) =>
        tab.id === issueThreadTab.id ? privateIssueThreadTab : tab,
      )}
      activeTabId={privateIssueThreadTab.id}
      floatingTabs={threadFloatingTabs}
    >
      <IssueThreadTab size="standard" isPrivate />
    </ReferenceWindow>
  ),
  play: openMore,
};

/** Channel and Issue thread in a split. Figma: Macbook Pro 16 3 (177:5865). */
export const SplitWithChannel: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.split}
      floatingTabs={threadFloatingTabs}
    >
      <IssueChannelTab size="compact" />
      <IssueThreadTab size="compact" />
    </ReferenceWindow>
  ),
};
