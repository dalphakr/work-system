import {
  SidebarItems,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import { Bot, Box } from "lucide-react";
import type { SidebarProps } from "../feature";

// Mounting the desktop Agent sidebar would also poll this device for local
// registrations, private runner threads and pending local actions.
export function TabletAgentNavigation({
  location,
  navigate,
  keepOpen,
}: SidebarProps) {
  return (
    <SidebarItems>
      {[
        { kind: "agents", title: "Agents", icon: <Bot /> },
        { kind: "workspace-models", title: "Models", icon: <Box /> },
      ].map(({ kind, title, icon }) => (
        <SidebarMenuItem
          key={kind}
          label={title}
          icon={icon}
          active={location.kind === kind}
          onSelect={() => navigate({ kind, title })}
          onKeep={() => keepOpen?.({ kind, title })}
        />
      ))}
    </SidebarItems>
  );
}
