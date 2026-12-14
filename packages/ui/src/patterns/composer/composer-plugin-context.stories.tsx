import type { Meta, StoryObj } from "@storybook/react-vite";
import { CrmCompanyDetail } from "@work-system/ui/patterns/plugin/crm-example";
import {
  crmMembers,
  crmPlugin,
  finderTagsPlugin,
  hanbit,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import { RootPost } from "@work-system/ui/patterns/thread/root-post";
import {
  anna,
  DashboardBody,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { PluginScreen } from "@work-system/ui/screens/plugin/plugin-screen";
import {
  ReferenceWindow,
  TabFrame,
  TabHeaderStandIn,
  threadFloatingTabs,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import { myIssuesTab, threadTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import * as React from "react";
import { fireEvent, within } from "storybook/test";
import { Composer, type ComposerProps, type ComposerSize } from "./composer";
import {
  claudeOpus,
  crmDraft,
  crmScreenContext,
  currentIssue,
  replyPlaceholder,
  screenContexts,
} from "./story-data";

// Plugin views in the composer (v0.1 07): the screen Context chips of Write with AI
// (AG-05) and the line over a draft that a plugin view put in (AG-06, P-062).

// Keeps the chips in React state so their `x` removes them as it will in the app.
function PluginContextComposer({
  screenContexts: initialContexts = [],
  ...props
}: ComposerProps) {
  const [contexts, setContexts] = React.useState(initialContexts);
  return (
    <Composer
      {...props}
      screenContexts={contexts}
      onRemoveScreenContext={(id) =>
        setContexts((current) => current.filter((context) => context.id !== id))
      }
    />
  );
}

const widths: ReadonlyArray<{ size: ComposerSize; width: number }> = [
  { size: "standard", width: 1422 },
  { size: "compact", width: 708 },
  { size: "floating", width: 480 },
];

function AtEachWidth(props: Omit<ComposerProps, "size">) {
  return (
    <div className="flex flex-col items-start gap-10 bg-sidebar p-4">
      {widths.map(({ size, width }) => (
        <div key={size} style={{ width }}>
          <PluginContextComposer {...props} size={size} />
        </div>
      ))}
    </div>
  );
}

/** A reply in Write with AI, focused as the host leaves it after putting a draft in. */
const aiReply = {
  state: "focus",
  placeholder: replyPlaceholder,
  contextBar: {
    context: "thread",
    writingMode: { value: "write-with-ai", aiModel: claudeOpus },
    currentIssue,
  },
} satisfies ComposerProps;

const meta = {
  title: "Patterns/Composer/Composer Plugin Context",
  component: Composer,
  parameters: { layout: "fullscreen" },
  args: aiReply,
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One chip for each plugin view whose screen Context goes with the prompt. Chips that don't fit fold into +{n}, and x leaves one out. */
export const ScreenContexts: Story = {
  render: (args) => (
    <AtEachWidth
      {...args}
      inputText="What should we prepare for the renewal kickoff?"
      screenContexts={screenContexts}
    />
  ),
};

/** +{n} shows every chip, here in a floating tab. */
export const ScreenContextsExpanded: Story = {
  render: (args) => (
    <div className="bg-sidebar p-4">
      <div className="w-120">
        <PluginContextComposer
          {...args}
          size="floating"
          inputText="What should we prepare for the renewal kickoff?"
          screenContexts={screenContexts}
        />
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const more = await within(canvasElement).findByRole("button", {
      name: /^\+\d+$/,
    });
    fireEvent.click(more);
  },
};

/** Write sends no screen Context, so the chips are hidden. */
export const ScreenContextsInWrite: Story = {
  render: (args) => (
    <AtEachWidth
      {...args}
      inputText="What should we prepare for the renewal kickoff?"
      screenContexts={screenContexts}
      contextBar={{ ...args.contextBar, writingMode: { value: "write" } }}
    />
  ),
};

/** A condition of Write with AI isn't met (v0.1 04, rule 2-4). The notice comes first, then the chips. */
export const ScreenContextsWithNotice: Story = {
  render: (args) => (
    <AtEachWidth
      {...args}
      inputText={crmDraft}
      screenContexts={[crmScreenContext]}
      sendDisabled
      notice={{
        message: "Link a local folder for Project A to use Write with AI here.",
        action: { label: "Link folder", onClick: () => {} },
      }}
    />
  ),
};

/**
 * CRM's Thread screen put a message in a public thread's composer (AG-06). It stays a draft
 * until the member sends it.
 */
export const DraftedByPlugin: Story = {
  render: (args) => (
    <AtEachWidth
      {...args}
      inputText={crmDraft}
      draftedBy={crmPlugin}
      screenContexts={[crmScreenContext]}
    />
  ),
};

/** A plugin without an icon shows the puzzle icon. */
export const DraftedByPluginWithoutIcon: Story = {
  render: (args) => (
    <AtEachWidth
      {...args}
      inputText="Tag the signed contract files with 한빛."
      draftedBy={finderTagsPlugin}
    />
  ),
};

const splitTabs: ShellTab[] = [
  {
    ...threadTab,
    split: {
      title: crmPlugin.displayName,
      icon: <PluginIcon icon={crmPlugin.icon} />,
    },
  },
  myIssuesTab,
];

/**
 * 07 완료 조건 12, step 6: the public thread on the left and CRM's Thread screen for it on
 * the right. The screen sent a message, so the reply is a draft in Write with AI.
 */
export const InSplitWithPluginView: Story = {
  render: () => (
    <ReferenceWindow tabs={splitTabs} floatingTabs={threadFloatingTabs}>
      <TabFrame>
        <ThreadScreen
          header={<TabHeaderStandIn kind="thread" />}
          rootPost={
            <RootPost
              size="compact"
              author={jinsu}
              timestamp="January 9, 2024"
              sectionCounts={{ replies: 1, shares: 0, issues: 0, files: 0 }}
            >
              <DashboardBody />
            </RootPost>
          }
          composer={
            <PluginContextComposer
              {...aiReply}
              size="compact"
              inputText={crmDraft}
              draftedBy={crmPlugin}
              screenContexts={[crmScreenContext]}
            />
          }
        >
          <ThreadRow
            size="compact"
            author={anna}
            timestamp="January 9, 2024"
            actions={<ThreadActions />}
          >
            <p>
              Can we confirm the renewal scope with 한빛 before the kickoff?
            </p>
          </ThreadRow>
        </ThreadScreen>
      </TabFrame>
      <TabFrame>
        <PluginScreen
          plugin={crmPlugin}
          header={
            <PluginTabHeader
              layout="wide"
              plugin={crmPlugin}
              threadTitle={threadTab.title}
              pinned={false}
            />
          }
          content={{ state: "ready" }}
        >
          <CrmCompanyDetail company={hanbit} members={crmMembers} />
        </PluginScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
};
