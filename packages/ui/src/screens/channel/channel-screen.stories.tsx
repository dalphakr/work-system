import type { Meta, StoryObj } from "@storybook/react-vite";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import {
  channelContextBar,
  ReferenceWindow,
  TabFrame,
  TabHeaderStandIn,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { expect, fn, userEvent, within } from "storybook/test";
import { channelThreads } from "./channel.fixtures";
import { ChannelScreen } from "./channel-screen";

const meta = {
  title: "Screens/Channel",
  component: ChannelScreen,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ChannelScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Figma: Macbook Pro 16 1 (122:2069). */
export const Reference: Story = {
  args: { header: null, composer: null, children: null },
  render: () => (
    <ReferenceWindow>
      <TabFrame>
        <ChannelScreen
          header={<TabHeaderStandIn kind="channel" />}
          composer={
            <Composer
              placeholder="Message Project A > # 잡담"
              isPrivate
              showSendToChannel={false}
              contextBar={channelContextBar}
            />
          }
        >
          {channelThreads("standard")}
        </ChannelScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
  play: async ({ canvasElement }) => {
    const list = canvasElement.querySelector('[data-slot="thread-list"]');
    if (!list) throw new Error("Missing channel feed");
    const rows = list.querySelectorAll('[data-slot="thread-row"]');
    await expect(rows).toHaveLength(4);
    await expect(list.scrollTop).toBe(0);
    await expect(rows.item(3).getBoundingClientRect().bottom).toBeCloseTo(
      list.getBoundingClientRect().bottom,
      0,
    );
  },
};

const widths: { size: ThreadSize; className: string }[] = [
  { size: "standard", className: "w-356" },
  // token-check-ignore-next-line: tab frame widths 710 and 480 from the shell layout.
  { size: "compact", className: "w-[710px]" },
  { size: "floating", className: "w-120" },
];

/** The same channel in a main tab (1424), a split tab (710), and a floating tab (480). */
export const Widths: Story = {
  args: { header: null, composer: null, children: null },
  render: () => (
    <div className="flex items-start gap-4 bg-sidebar p-4">
      {widths.map(({ size, className }) => (
        // token-check-ignore-next-line: tab frame height 1002 from the shell layout.
        <div key={size} className={`flex h-[1002px] shrink-0 ${className}`}>
          <TabFrame>
            <ChannelScreen
              header={<TabHeaderStandIn kind="channel" />}
              composer={
                <Composer
                  size={size}
                  placeholder="Message Project A > # 잡담"
                  showSendToChannel={false}
                  contextBar={channelContextBar}
                />
              }
            >
              {channelThreads(size, { withPrivateThread: true })}
            </ChannelScreen>
          </TabFrame>
        </div>
      ))}
    </div>
  ),
};

/** 01 L-03: threads arrived below while an earlier part of the feed is in view. */
export const NewThreadsBelow: Story = {
  args: {
    header: null,
    composer: null,
    children: null,
    onShowNewThreads: fn(),
  },
  render: (args) => (
    <ReferenceWindow>
      <TabFrame>
        <ChannelScreen
          header={<TabHeaderStandIn kind="channel" />}
          composer={
            <Composer
              placeholder="Message Project A > # 잡담"
              showSendToChannel={false}
              contextBar={channelContextBar}
            />
          }
          onShowNewThreads={args.onShowNewThreads}
        >
          {channelThreads("standard")}
        </ChannelScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "New threads" }),
    );
    await expect(args.onShowNewThreads).toHaveBeenCalledOnce();
  },
};
