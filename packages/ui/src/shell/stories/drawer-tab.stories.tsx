import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import type { ThreadMenuAction } from "@work-system/ui/patterns/thread/thread-menu-items";
import { channelThreads } from "@work-system/ui/screens/channel/channel.fixtures";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import { channelContextBar } from "@work-system/ui/screens/thread/reference-window.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  ChannelHeaderActions,
  channelTab,
  discussionTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  noticeTab,
  pinnedApps,
  StoryWindow,
  specFileTab,
  ThreadMoreAction,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  EllipsisVerticalIcon,
  FileTextIcon,
  HashIcon,
  MessageCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";

const meta = {
  title: "Shell/Drawer Tab",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const homeSidebar = (
  <Sidebar
    selectedAppId="home"
    pinnedApps={pinnedApps}
    account={account}
    workspace={workspace}
  >
    <HomeMenu
      {...homeMenu}
      selected={{ kind: "channel", channelId: "project-a-chat" }}
    />
  </Sidebar>
);

/** The screen owns its More menu, including Share. The frame owns expand and close. */
export const ThreadDetail: StoryObj<{
  onAction: (action: ThreadMenuAction) => void;
}> = {
  args: { onAction: fn() },
  render: ({ onAction }) => (
    <StoryWindow>
      <AppShell
        sidebar={homeSidebar}
        tabs={[channelTab]}
        activeTabId={channelTab.id}
        floatingTabs={[]}
      >
        <TabFrame>
          <TabHeader
            layout="wide"
            path={["Project A"]}
            current={{ label: "잡담", icon: <HashIcon /> }}
          />
          <DrawerTab
            title={threadTab.title}
            header={
              <TabHeader
                layout="drawer"
                path={[{ label: "Project A" }, { label: "잡담" }]}
                current={{ label: threadTab.title, icon: threadTab.icon }}
                moreAction={
                  <ThreadMoreAction frame="drawer" onAction={onAction} />
                }
              />
            }
          />
        </TabFrame>
      </AppShell>
    </StoryWindow>
  ),
  play: async ({ canvas, canvasElement, args, userEvent }) => {
    const drawer = within(
      canvas.getByRole("dialog", { name: threadTab.title }),
    );
    const more = drawer.getByRole("button", { name: "More" });
    drawer.getByRole("button", { name: threadTab.title }).focus();
    await userEvent.tab();
    await expect(more).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const menu = await within(canvasElement.ownerDocument.body).findByRole(
      "menu",
    );
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: /^Share/ }),
    );
    await expect(args.onAction).toHaveBeenCalledWith("share");
    await waitFor(() => expect(more).toHaveFocus());
    await userEvent.tab();
    await expect(
      drawer.getByRole("button", { name: "Open in split view" }),
    ).toHaveFocus();
    await userEvent.tab();
    await expect(drawer.getByRole("button", { name: "Close" })).toHaveFocus();
  },
};

function channelComposer(size: "standard" | "floating", placeholder: string) {
  return (
    <Composer
      size={size}
      placeholder={placeholder}
      contextBar={channelContextBar}
    />
  );
}

/** P-042. The Comments button of a file tab opens the file's comments channel in a Drawer tab. */
export const FileComments: Story = {
  render: () => (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="project-files"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          />
        }
        tabs={[specFileTab, channelTab, myIssuesTab]}
        activeTabId={specFileTab.id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>
          <TabHeader
            layout="wide"
            path={["Project A", "docs"]}
            current={{ label: "spec.md", icon: <FileTextIcon /> }}
            actions={
              <>
                <Button variant="ghost" size="lg">
                  <MessageCircleIcon />4
                </Button>
                <Button variant="ghost" size="icon-lg" aria-label="More">
                  <EllipsisVerticalIcon />
                </Button>
              </>
            }
          />
          <DrawerTab
            title="spec.md | Comments"
            header={
              <TabHeader
                layout="drawer"
                path={["Project A", "spec.md"]}
                current={{ label: "Comments", icon: <MessageCircleIcon /> }}
              />
            }
            footer={channelComposer("floating", "Comment on spec.md")}
          >
            <ThreadList>{channelThreads("floating")}</ThreadList>
          </DrawerTab>
        </TabFrame>
      </AppShell>
    </StoryWindow>
  ),
};

/** The shared D-16 preview URL now opens the approved floating Drawer (P-095). */
export const FloatingTabDrawerOptions: Story = {
  name: "Floating Tab Drawer",
  render: () => (
    <StoryWindow>
      <FloatingDrawerShell />
    </StoryWindow>
  ),
  play: async ({ canvas }) => {
    const parent = canvas.getByRole("dialog", { name: noticeTab.title });
    const drawer = within(parent).getByRole("dialog", {
      name: discussionTab.title,
    });
    await expect(drawer).toHaveAttribute("data-side", "bottom");
    await expect(
      within(drawer).getByRole("button", { name: "Open in split view" }),
    ).toBeEnabled();
    await expect(
      within(drawer).getByRole("button", { name: "Close" }),
    ).toBeEnabled();
  },
};

function FloatingDrawerShell() {
  const [discussion, setDiscussion] = useState<"drawer" | "split" | "closed">(
    "drawer",
  );
  const [floatingTabs, setFloatingTabs] = useState([
    noticeTab,
    ...exampleFloatingTabs.slice(1, 2),
  ]);
  const [openId, setOpenId] = useState<string | undefined>(noticeTab.id);
  const openTab = floatingTabs.find((tab) => tab.id === openId);
  const showingNotice = openId === noticeTab.id;
  function selectFloating(id: string | undefined) {
    setOpenId(id === openId ? undefined : id);
    if (discussion === "drawer") setDiscussion("closed");
  }
  function closeFloating(id: string) {
    setFloatingTabs((tabs) => tabs.filter((tab) => tab.id !== id));
    if (id === openId) selectFloating(undefined);
  }
  const split = discussion === "split";
  return (
    <AppShell
      sidebar={homeSidebar}
      tabs={[
        split ? { ...channelTab, split: discussionTab } : channelTab,
        myIssuesTab,
      ]}
      activeTabId={channelTab.id}
      floatingTabs={floatingTabs}
      openFloatingTabId={openId}
      onSelectFloatingTab={selectFloating}
      onCloseFloatingTab={closeFloating}
      floatingTab={
        openTab && (
          <FloatingTabDialog
            title={openTab.title}
            onClose={() => closeFloating(openTab.id)}
            header={
              <TabHeader
                layout="narrow"
                path={showingNotice ? ["Project A"] : []}
                current={{
                  label: showingNotice ? "공지" : openTab.title,
                  icon: openTab.icon,
                }}
              />
            }
            footer={
              showingNotice &&
              channelComposer("floating", "Message Project A > # 공지")
            }
            drawer={
              discussion === "drawer"
                ? {
                    title: discussionTab.title,
                    onExpand: () => setDiscussion("split"),
                    onClose: () => setDiscussion("closed"),
                    header: (
                      <TabHeader
                        layout="drawer"
                        path={["Project A"]}
                        current={{ label: "논의", icon: <HashIcon /> }}
                      />
                    ),
                    children: (
                      <ThreadList>{channelThreads("floating")}</ThreadList>
                    ),
                    footer: channelComposer(
                      "floating",
                      "Message Project A > # 논의",
                    ),
                  }
                : undefined
            }
          >
            {showingNotice && (
              <ThreadList>{channelThreads("floating")}</ThreadList>
            )}
          </FloatingTabDialog>
        )
      }
    >
      <ChannelFrame name="잡담" />
      {split && <ChannelFrame name="논의" />}
    </AppShell>
  );
}

function ChannelFrame({ name }: { name: string }) {
  return (
    <TabFrame>
      <ChannelScreen
        header={
          <TabHeader
            layout="wide"
            path={["Project A"]}
            current={{ label: name, icon: <HashIcon /> }}
            actions={<ChannelHeaderActions />}
          />
        }
        composer={channelComposer("standard", `Message Project A > # ${name}`)}
      >
        {channelThreads("standard")}
      </ChannelScreen>
    </TabFrame>
  );
}
