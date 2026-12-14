import {
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  AppWindowIcon,
  ArrowUpRightIcon,
  PanelRightIcon,
  PanelTopIcon,
  SquareSplitHorizontalIcon,
} from "lucide-react";

const options = {
  "new-tab": { label: "New tab", Icon: PanelTopIcon },
  split: { label: "Split view", Icon: SquareSplitHorizontalIcon },
  drawer: { label: "Drawer", Icon: PanelRightIcon },
  floating: { label: "Floating tab", Icon: AppWindowIcon },
};

export type OpenPlacement = keyof typeof options;

export const placementMenuActions = {
  "new-tab": "open-in-new-tab",
  split: "open-in-split-view",
  drawer: "open-in-drawer",
  floating: "open-in-floating-tab",
} as const satisfies Record<OpenPlacement, string>;

const allPlacements = ["new-tab", "split", "drawer", "floating"] as const;
const noDrawer = ["new-tab", "split", "floating"] as const;

/** The explicit placement choices used by right-click menus and their More menus. */
export function OpenPlacementMenu({
  menu = "context",
  drawer = true,
  placements = drawer ? allPlacements : noDrawer,
  disabled = [],
  newTabShortcut,
  onSelect,
}: {
  menu?: "context" | "dropdown";
  drawer?: boolean;
  placements?: readonly OpenPlacement[];
  disabled?: readonly OpenPlacement[];
  newTabShortcut?: string;
  onSelect?: (placement: OpenPlacement) => void;
}) {
  const dropdown = menu === "dropdown";
  const Sub = dropdown ? DropdownMenuSub : ContextMenuSub;
  const Trigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const Content = dropdown ? DropdownMenuSubContent : ContextMenuSubContent;
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const Shortcut = dropdown ? DropdownMenuShortcut : ContextMenuShortcut;
  return (
    <Sub>
      <Trigger>
        <ArrowUpRightIcon aria-hidden="true" />
        Open in
      </Trigger>
      <Content>
        {placements.map((placement) => {
          const { label, Icon } = options[placement];
          return (
            <Item
              key={placement}
              disabled={disabled.includes(placement)}
              onClick={() => onSelect?.(placement)}
            >
              <Icon aria-hidden="true" />
              {label}
              {placement === "new-tab" && newTabShortcut && (
                <Shortcut>{newTabShortcut}</Shortcut>
              )}
            </Item>
          );
        })}
      </Content>
    </Sub>
  );
}
