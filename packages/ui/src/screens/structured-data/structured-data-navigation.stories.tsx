import type { Meta, StoryObj } from "@storybook/react-vite";
import { customersRows } from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import { NewTabScreen } from "@work-system/ui/shell/new-tab-screen";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { PlusIcon } from "lucide-react";
import { userEvent, within } from "storybook/test";
import { StructuredDataWindow, TableStory } from "./structured-data.fixtures";

// The Structured Data window with the sidebar of P-240: what the body shows
// when the app opens, with a table open, and with the sidebar collapsed.

const meta = {
  title: "Screens/Structured Data/Navigation",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const newTab = { id: "new-tab", title: "New tab", icon: <PlusIcon /> };

const customers = {
  state: "ready" as const,
  rows: customersRows,
  rowCount: customersRows.length,
};

/**
 * Choosing Structured Data in the App List changes only the sidebar (02 S-06).
 * The body keeps the open tab, here the New tab screen, until a table is clicked.
 */
export const AppOpened: Story = {
  render: () => (
    <StructuredDataWindow
      tabs={[newTab]}
      activeTabId={newTab.id}
      menu={{ selected: undefined }}
    >
      <TabFrame>
        <NewTabScreen query="" recent={[]} channels={[]} noJoinedChannels />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** customers of Workspace's public schema, opened from the Tables group. */
export const TableOpen: Story = {
  render: () => (
    <StructuredDataWindow>
      <TabFrame>
        <TableStory editBlock="review-required" content={customers} />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** Only the App Menu stays and the tab reaches the left edge (02 S-07). */
export const SidebarCollapsed: Story = {
  render: () => (
    <StructuredDataWindow sidebarCollapsed>
      <TabFrame>
        <TableStory editBlock="review-required" content={customers} />
      </TabFrame>
    </StructuredDataWindow>
  ),
};

/** New table on Original with Require review on, then Choose issue opens the branch list (DE-13 6). */
export const ChooseIssueFromSidebar: Story = {
  render: () => (
    <StructuredDataWindow>
      <TabFrame>
        <TableStory editBlock="review-required" content={customers} />
      </TabFrame>
    </StructuredDataWindow>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "New table" }),
    );
    const dialog = await within(canvasElement.ownerDocument.body).findByRole(
      "dialog",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Choose issue" }),
    );
  },
};
