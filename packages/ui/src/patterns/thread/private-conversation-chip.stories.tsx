import type { Meta, StoryObj } from "@storybook/react-vite";
import type { OpenMenuFrame } from "@work-system/ui/shell/open-menu-items";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { PrivateConversationChip } from "./private-conversation-chip";
import { ShareRowExample } from "./share.fixtures";
import { anna } from "./thread.fixtures";

// 01 T-10, D-43: a link to a conversation the viewer can't see (P-137).

const meta = {
  title: "Patterns/Thread/Private conversation chip",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const actions = {
  onOpen: fn(),
  onLongPress: fn(),
  onMenuOpen: fn(),
  onCopyLink: fn(),
};

function Post({ frame }: { frame: OpenMenuFrame }) {
  return (
    <div className="w-full max-w-200 bg-background">
      <ShareRowExample
        original={{
          author: anna,
          timestamp: "2:14 PM",
          location: "Project A > # 논의",
          body: "We settled the mobile layout in Private conversation. Let's follow it for the dashboard.",
        }}
        size={frame === "drawer" ? "floating" : "standard"}
        menu={{ frame: frame === "drawer" ? "drawer" : "main" }}
      >
        <p>
          We settled the mobile layout in{" "}
          <PrivateConversationChip frame={frame} {...actions} />. Let's follow
          it for the dashboard.
        </p>
      </ShareRowExample>
    </div>
  );
}

async function openMenu(canvasElement: HTMLElement) {
  const chip = within(canvasElement).getByRole("button", {
    name: "Private conversation",
  });
  const { left, top, width, height } = chip.getBoundingClientRect();
  await userEvent.pointer({
    keys: "[MouseRight]",
    target: chip,
    coords: { clientX: left + width / 2, clientY: top + height / 2 },
  });
  return waitFor(() => within(document.body).getByRole("menu"));
}

async function closeMenu() {
  // Escape reaches the menu once it has taken focus.
  await waitFor(() =>
    expect(
      within(document.body).getByRole("menu").contains(document.activeElement),
    ).toBe(true),
  );
  await userEvent.keyboard("{Escape}");
  await waitFor(() =>
    expect(within(document.body).queryByRole("menu")).toBeNull(),
  );
}

/**
 * A thread body links a Private thread of someone else. The stored link text
 * stays hidden. A click opens the address, and the opened tab shows the
 * no-access state (02 P-09).
 */
export const InThreadBody: Story = {
  render: () => <Post frame="main" />,
  play: async ({ canvasElement }) => {
    const menu = within(await openMenu(canvasElement));
    const body = within(canvasElement.ownerDocument.body);
    (await menu.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(
      await body.findByRole("menuitem", { name: /^Drawer$/ }),
    ).toBeVisible();
    await userEvent.keyboard("{ArrowLeft}");
    await closeMenu();
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Private conversation",
      }),
    );
    await expect(actions.onOpen).toHaveBeenCalledWith("default");
  },
};

/** In a Drawer tab the right-click menu has no Open in drawer (02 S-91). */
export const InDrawer: Story = {
  render: () => <Post frame="drawer" />,
  play: async ({ canvasElement }) => {
    const menu = within(await openMenu(canvasElement));
    const body = within(canvasElement.ownerDocument.body);
    (await menu.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await body.findByRole("menuitem", { name: /^Split view$/ });
    await expect(body.queryByRole("menuitem", { name: /^Drawer$/ })).toBeNull();
    await userEvent.keyboard("{ArrowLeft}");
    await closeMenu();
  },
};

/** The chip alone, for documents and plugin views that place it in their own text (06 FV-11). */
export const Chip: Story = {
  render: () => <PrivateConversationChip frame="main" {...actions} />,
};
