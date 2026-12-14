import {
  SidebarItems,
  SidebarItemsSeparator,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import { HouseIcon, InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

/** A `menu` item of plugin.json (PE-07). */
export type PluginMenuEntry = {
  title: string;
  /** A lucide icon, or an img of the packaged SVG. */
  icon: ReactNode;
  /** The internal path the Global screen opens. */
  path: string;
};

export type PluginSidebarMenuProps = {
  entries: readonly PluginMenuEntry[];
  /** The internal path the focused frame shows. "" is Home. Undefined when it shows something else. */
  activePath?: string;
  /** Opens the Global screen at the path. "" is Home. */
  onSelect?: (path: string) => void;
  /** Double-click. With preview tabs it keeps the tab open (P-038). */
  onKeep?: (path: string) => void;
  onOpenDetails?: () => void;
};

/** The menu of a pinned plugin in the Menu List (07 플러그인의 메뉴, PE-07). */
export function PluginSidebarMenu({
  entries,
  activePath,
  onSelect,
  onKeep,
  onOpenDetails,
}: PluginSidebarMenuProps) {
  return (
    <>
      <SidebarItems>
        <SidebarMenuItem
          label="Home"
          icon={<HouseIcon />}
          active={activePath === ""}
          onSelect={() => onSelect?.("")}
          onKeep={() => onKeep?.("")}
        />
        {entries.map((entry) => (
          <SidebarMenuItem
            key={entry.path}
            label={entry.title}
            icon={entry.icon}
            active={activePath === entry.path}
            onSelect={() => onSelect?.(entry.path)}
            onKeep={() => onKeep?.(entry.path)}
          />
        ))}
      </SidebarItems>
      <SidebarItemsSeparator />
      <SidebarItems>
        <div className="pt-2">
          <SidebarMenuItem
            label="Plugin details"
            icon={<InfoIcon />}
            onSelect={onOpenDetails}
          />
        </div>
      </SidebarItems>
    </>
  );
}
