// Window and tab frames for the stories that reproduce the Figma reference
// screens (1728×1084), built from the shell and composer components.
import { Button } from "@work-system/ui/components/ui/button";
import {
  Composer,
  type ComposerProps,
  type ComposerSize,
} from "@work-system/ui/patterns/composer/composer";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  ChannelHeaderActions,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  pullRequestTab,
  StoryWindow,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { EllipsisVerticalIcon, HashIcon } from "lucide-react";
import type * as React from "react";

export { TabFrame } from "@work-system/ui/shell/tab-frame";

export const channelContextBar: ComposerProps["contextBar"] = {
  context: "channel",
  currentIssue: { id: "PRA-001", prStage: "draft" },
};

export const threadContextBar: ComposerProps["contextBar"] = {
  context: "thread",
  currentIssue: { id: "PRA-001", prStage: "draft" },
};

/** A thread tab is titled with the first line of the opened post (01 M-09). */
export function referenceTabsForThread(title: string) {
  const openedThread = { ...threadTab, title };
  return {
    thread: [channelTab, openedThread, myIssuesTab],
    split: [{ ...channelTab, split: openedThread }, myIssuesTab],
  };
}

export const referenceTabs = {
  channel: [channelTab, myIssuesTab],
  ...referenceTabsForThread(threadTab.title),
} satisfies Record<string, ShellTab[]>;

/** Floating tab list of the frames that show threads. */
export const threadFloatingTabs: ShellTab[] = [threadTab, pullRequestTab];

export function ReferenceWindow({
  children,
  floating,
  tabs = referenceTabs.channel,
  activeTabId,
  floatingTabs = exampleFloatingTabs,
}: {
  /** One TabFrame, or two for a split. */
  children: React.ReactNode;
  /** A FloatingTab over the window. */
  floating?: React.ReactNode;
  tabs?: ShellTab[];
  /** Defaults to the first tab. */
  activeTabId?: string;
  floatingTabs?: ShellTab[];
}) {
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="home"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          >
            <HomeMenu
              {...homeMenu}
              selected={{ kind: "channel", channelId: "project-a-discussion" }}
            />
          </Sidebar>
        }
        tabs={tabs}
        activeTabId={activeTabId ?? tabs[0]?.id}
        floatingTabs={floatingTabs}
        openFloatingTabId={floating ? floatingTabs[0]?.id : undefined}
        floatingTab={floating}
      >
        {children}
      </AppShell>
    </StoryWindow>
  );
}

const channelPath = ["Project A"];
const channelCurrent = { label: "잡담", icon: <HashIcon /> };

/** Floating tab dialog showing a thread of the channel. */
export function FloatingTab({
  children,
  footer,
}: {
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <FloatingTabDialog
      title={threadTab.title}
      header={
        <TabHeader
          layout="narrow"
          path={channelPath}
          current={channelCurrent}
        />
      }
      footer={footer}
    >
      {children}
    </FloatingTabDialog>
  );
}

/** Tab Header of a channel tab, or of a thread opened from the channel. */
export function TabHeaderStandIn({ kind }: { kind: "channel" | "thread" }) {
  return (
    <TabHeader
      layout="wide"
      path={channelPath}
      current={channelCurrent}
      actions={
        kind === "channel" ? (
          <ChannelHeaderActions />
        ) : (
          <Button variant="ghost" size="icon-lg" aria-label="More">
            <EllipsisVerticalIcon />
          </Button>
        )
      }
    />
  );
}

/**
 * Composer in its default state for screens that only set the size and the
 * placeholder, such as the issue and PR thread stories.
 */
export function ComposerStandIn({
  size,
  placeholder,
  context = "thread",
}: {
  size: ComposerSize;
  placeholder: string;
  context?: "channel" | "thread";
}) {
  return (
    <Composer
      size={size}
      placeholder={placeholder}
      contextBar={context === "channel" ? channelContextBar : threadContextBar}
    />
  );
}
