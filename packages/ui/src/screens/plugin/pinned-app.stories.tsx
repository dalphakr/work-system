import type { Meta, StoryObj } from "@storybook/react-vite";
import { PluginContentStandIn } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { StoryWindow } from "@work-system/ui/shell/stories/fixtures";
import { fireEvent } from "storybook/test";
import { PinnedCrmWindow } from "./pinned-crm.fixtures";

// 07 App List의 고정한 앱 and 플러그인의 메뉴: CRM is pinned and chosen in the
// App List, so the Menu List shows Home, Pipeline, and Plugin details.

const meta = {
  title: "Screens/Plugin/Pinned app",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <StoryWindow>
        <Story />
      </StoryWindow>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function PinnedAppWindow({ activePath }: { activePath: string }) {
  return (
    <PinnedCrmWindow activePath={activePath}>
      <PluginContentStandIn
        label={activePath === "" ? "CRM Home" : "CRM Pipeline"}
      />
    </PinnedCrmWindow>
  );
}

/** The focused frame shows CRM's Home. */
export const Home: Story = {
  render: () => <PinnedAppWindow activePath="" />,
};

/** The focused frame shows the Pipeline menu item's path. */
export const Pipeline: Story = {
  render: () => <PinnedAppWindow activePath="/pipeline" />,
};

/** Right-click on the pinned app: Open, Unpin from app list, Plugin details. */
export const PinnedAppMenu: Story = {
  render: () => <PinnedAppWindow activePath="" />,
  play: ({ canvasElement }) => {
    const button = canvasElement.querySelector<HTMLElement>(
      "[data-slot=app-list] button[aria-label=CRM]",
    );
    if (!button) return;
    const rect = button.getBoundingClientRect();
    fireEvent.contextMenu(button, {
      clientX: rect.right,
      clientY: rect.top + rect.height / 2,
    });
  },
};
