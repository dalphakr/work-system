import type { Meta, StoryObj } from "@storybook/react-vite";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import {
  annaDm,
  annaJamesDm,
  annaThreads,
  conversations,
  danielDm,
  designSyncDm,
  groupActivityThreads,
  groupThreads,
  jamesDm,
  onlyYouDm,
  selfChat,
  selfChatThreads,
} from "@work-system/ui/patterns/dm/dm.fixtures";
import type { DmConversation } from "@work-system/ui/patterns/dm/dm-conversation";
import { DmIcon } from "@work-system/ui/patterns/dm/dm-conversation";
import { DmMenu } from "@work-system/ui/patterns/dm/dm-menu";
import { DmTabHeader } from "@work-system/ui/patterns/dm/dm-tab-header";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import type * as React from "react";
import { fireEvent, within } from "storybook/test";

import {
  DmDeactivatedNotice,
  DmScreen,
  type DmScreenContent,
} from "./dm-screen";

// DM, group DM, and self chat tabs (05 DM 화면). There is no Figma reference
// screen; the frames follow the channel reference screen (122:2069).

const meta = {
  title: "Screens/DM",
  component: DmScreen,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof DmScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const noArgs = {
  conversation: annaDm,
  header: null,
  composer: null,
  content: { state: "loading" },
} satisfies React.ComponentProps<typeof DmScreen>;

function dmTab(conversation: DmConversation): ShellTab {
  return {
    id: conversation.id,
    title: conversation.name,
    icon: <DmIcon conversation={conversation} size="tab" />,
  };
}

function EmptyDmComposer({
  conversation,
  size,
}: {
  conversation: DmConversation;
  size: ThreadSize;
}) {
  return (
    <Composer
      size={size}
      placeholder={
        conversation.kind === "self"
          ? "Jot something down"
          : `Message ${conversation.name}`
      }
      contextBar={{ context: "channel", issueDisabled: true }}
      showSendToChannel={false}
      sendDisabled
    />
  );
}

function DmWindow({
  conversation,
  children,
  floating,
}: {
  conversation: DmConversation;
  children: React.ReactNode;
  /** A FloatingTabDialog over the window. */
  floating?: React.ReactNode;
}) {
  const tabs = [dmTab(conversation), channelTab, myIssuesTab];
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="dm"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          >
            <DmMenu
              content={{ state: "ready", selfChat, conversations }}
              selectedId={conversation.id}
            />
          </Sidebar>
        }
        tabs={tabs}
        activeTabId={conversation.id}
        floatingTabs={exampleFloatingTabs}
        openFloatingTabId={floating ? exampleFloatingTabs[0]?.id : undefined}
        floatingTab={floating}
      >
        <TabFrame>{children}</TabFrame>
      </AppShell>
    </StoryWindow>
  );
}

function DmTab({
  conversation,
  content,
  size = "standard",
  layout = "wide",
  muted,
  memberCount = 3,
  composer,
}: {
  conversation: DmConversation;
  content: DmScreenContent;
  size?: ThreadSize;
  layout?: TabHeaderLayout;
  muted?: boolean;
  /** Participants of a group DM, the viewer included. */
  memberCount?: number;
  /** Defaults to the Composer. */
  composer?: React.ReactNode;
}) {
  return (
    <DmScreen
      conversation={conversation}
      size={size}
      header={
        <DmTabHeader
          layout={layout}
          conversation={conversation}
          memberCount={
            conversation.kind === "group-dm" ? memberCount : undefined
          }
          muted={muted}
        />
      }
      content={content}
      composer={
        composer ?? <EmptyDmComposer conversation={conversation} size={size} />
      }
    />
  );
}

/** A 1:1 DM with Anna, opened from the DM menu. The second thread is shared from # 논의 (P-024). */
export const OneToOne: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={annaDm}>
      <DmTab
        conversation={annaDm}
        content={{ state: "ready", threads: annaThreads("standard") }}
      />
    </DmWindow>
  ),
};

/** A group DM: the header shows the participant count. */
export const GroupDm: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={annaJamesDm}>
      <DmTab
        conversation={annaJamesDm}
        content={{ state: "ready", threads: groupThreads("standard") }}
      />
    </DmWindow>
  ),
};

/**
 * A named group DM whose participants changed. The feed records leaving and
 * adding as activity rows (05 DM-19).
 */
export const GroupDmActivity: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={designSyncDm}>
      <DmTab
        conversation={designSyncDm}
        memberCount={5}
        content={{ state: "ready", threads: groupActivityThreads("standard") }}
      />
    </DmWindow>
  ),
};

/** The More menu of a group DM adds `Conversation details` and `Leave conversation`. */
export const GroupDmMoreMenu: Story = {
  args: noArgs,
  render: GroupDmActivity.render,
  play: async ({ canvasElement }) => {
    const more = await within(canvasElement).findByRole("button", {
      name: "More",
    });
    fireEvent.click(more);
  },
};

/** Everyone else left a group DM without a name: `Only you` (05 DM-18). */
export const OnlyYou: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={onlyYouDm}>
      <DmTab
        conversation={onlyYouDm}
        memberCount={1}
        content={{ state: "ready", threads: groupThreads("standard") }}
      />
    </DmWindow>
  ),
};

/** A muted DM: the notification button shows bell-off. */
export const MutedDm: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={jamesDm}>
      <DmTab
        conversation={jamesDm}
        muted
        content={{ state: "ready", threads: groupThreads("standard") }}
      />
    </DmWindow>
  ),
};

/** The self chat: notes and a Private Agent thread. No notification button. */
export const SelfChat: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={selfChat}>
      <DmTab
        conversation={selfChat}
        content={{ state: "ready", threads: selfChatThreads("standard") }}
      />
    </DmWindow>
  ),
};

/** A new 1:1 DM without threads. */
export const Empty: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={annaDm}>
      <DmTab conversation={annaDm} content={{ state: "empty" }} />
    </DmWindow>
  ),
};

export const EmptyGroupDm: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={annaJamesDm}>
      <DmTab conversation={annaJamesDm} content={{ state: "empty" }} />
    </DmWindow>
  ),
};

export const EmptySelfChat: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={selfChat}>
      <DmTab conversation={selfChat} content={{ state: "empty" }} />
    </DmWindow>
  ),
};

/** Three thread-shaped skeletons. The header and composer stay. */
export const Loading: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={annaDm}>
      <DmTab conversation={annaDm} content={{ state: "loading" }} />
    </DmWindow>
  ),
};

export const LoadError: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={annaDm}>
      <DmTab conversation={annaDm} content={{ state: "error" }} />
    </DmWindow>
  ),
};

/**
 * A DM the viewer isn't in (05 DM-06, 02 P-09), in a main tab frame (1424).
 * The frame shows neither the conversation's name nor the header and composer.
 */
export const NoAccess: Story = {
  args: noArgs,
  render: () => (
    <div className="flex bg-sidebar p-4">
      {/* token-check-ignore-next-line: tab frame height 1002 from the shell layout. */}
      <div className="flex h-[1002px] w-356 shrink-0">
        <TabFrame>
          <DmTab conversation={annaDm} content={{ state: "no-access" }} />
        </TabFrame>
      </div>
    </div>
  ),
};

/** The other person is deactivated (05 DM-14). The notice takes the composer's place. */
export const Deactivated: Story = {
  args: noArgs,
  render: () => (
    <DmWindow conversation={danielDm}>
      <DmTab
        conversation={danielDm}
        content={{
          state: "ready",
          threads: (
            <ThreadRow
              author={{ name: "Daniel" }}
              timestamp="November 12, 2026"
              actions={<ThreadActions context="channel" showLinks={false} />}
            >
              <p>
                Handing over the onboarding checklist. The latest copy is in
                PRA-007.
              </p>
            </ThreadRow>
          ),
        }}
        composer={<DmDeactivatedNotice name="Daniel" />}
      />
    </DmWindow>
  ),
};

/** The DM with Anna in a floating tab (480). */
export const FloatingTab: Story = {
  args: noArgs,
  render: () => (
    <DmWindow
      conversation={annaJamesDm}
      floating={
        <FloatingTabDialog
          title={annaDm.name}
          header={<DmTabHeader layout="narrow" conversation={annaDm} />}
          footer={<EmptyDmComposer conversation={annaDm} size="floating" />}
        >
          <DmScreen
            conversation={annaDm}
            size="floating"
            header={null}
            composer={null}
            content={{ state: "ready", threads: annaThreads("floating") }}
          />
        </FloatingTabDialog>
      }
    >
      <DmTab
        conversation={annaJamesDm}
        content={{ state: "ready", threads: groupThreads("standard") }}
      />
    </DmWindow>
  ),
};

const widths: {
  size: ThreadSize;
  layout: TabHeaderLayout;
  className: string;
}[] = [
  { size: "standard", layout: "wide", className: "w-356" },
  // token-check-ignore-next-line: tab frame widths 710 and 480 from the shell layout.
  { size: "compact", layout: "wide", className: "w-[710px]" },
  { size: "floating", layout: "narrow", className: "w-120" },
];

/** The same DM in a main tab (1424), a split tab (710), and a floating tab width (480). */
export const Widths: Story = {
  args: noArgs,
  render: () => (
    <div className="flex items-start gap-4 bg-sidebar p-4">
      {widths.map(({ size, layout, className }) => (
        // token-check-ignore-next-line: tab frame height 1002 from the shell layout.
        <div key={size} className={`flex h-[1002px] shrink-0 ${className}`}>
          <TabFrame>
            <DmTab
              conversation={annaDm}
              size={size}
              layout={layout}
              content={{ state: "ready", threads: annaThreads(size) }}
            />
          </TabFrame>
        </div>
      ))}
    </div>
  ),
};

/** Empty, loading, and error in a floating tab width (480). */
export const NarrowStates: Story = {
  args: noArgs,
  render: () => (
    <div className="flex items-start gap-4 bg-sidebar p-4">
      {(
        [
          { state: "empty" },
          { state: "loading" },
          { state: "error" },
        ] satisfies DmScreenContent[]
      ).map((content) => (
        <div key={content.state} className="flex h-180 w-120 shrink-0">
          <TabFrame>
            <DmTab
              conversation={annaDm}
              size="floating"
              layout="narrow"
              content={content}
            />
          </TabFrame>
        </div>
      ))}
    </div>
  ),
};
