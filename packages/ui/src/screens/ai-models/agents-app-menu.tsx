import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  SidebarItems,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  ActivityIcon,
  BotIcon,
  BoxIcon,
  type LucideIcon,
  PlusIcon,
} from "lucide-react";
import type { ReactNode } from "react";

/** The screens of the AI Models & Agents app. */
export type AgentsAppScreen = "agents" | "models" | "activity";

const screenOrder: ReadonlyArray<AgentsAppScreen> = [
  "agents",
  "models",
  "activity",
];

const screens: Record<
  AgentsAppScreen,
  { label: string; icon: LucideIcon; addLabel?: string }
> = {
  agents: { label: "Agents", icon: BotIcon, addLabel: "Add agent" },
  models: { label: "Models", icon: BoxIcon, addLabel: "Add model" },
  activity: { label: "Activity", icon: ActivityIcon },
};

export interface AgentsAppMenuProps {
  /** The screen open in the active frame. */
  selected?: AgentsAppScreen;
  /** Distinct runs with a pending approval or answer, including nonblocking questions. */
  waitingRunCount?: number;
  /** Earlier name for the Activity badge count. */
  waitingApprovalCount?: number;
  /** AI Models that need attention. Shown as a Badge on Models. */
  needsAttentionCount?: number;
  /** Opens the screen in a tab. */
  onSelect?: (screen: AgentsAppScreen) => void;
  /** Double-click. With preview tabs it keeps the tab open (P-038). */
  onKeep?: (screen: AgentsAppScreen) => void;
}

/** The sidebar menu of the AI Models & Agents app (v0.1 04, 화면). */
export function AgentsAppMenu({
  selected,
  waitingApprovalCount = 0,
  waitingRunCount = waitingApprovalCount,
  needsAttentionCount = 0,
  onSelect,
  onKeep,
}: AgentsAppMenuProps) {
  const badges: Record<AgentsAppScreen, ReactNode> = {
    agents: undefined,
    models: needsAttentionCount > 0 && (
      <Badge variant="destructive">{needsAttentionCount}</Badge>
    ),
    activity: waitingRunCount > 0 && (
      <Badge variant="amber">{waitingRunCount}</Badge>
    ),
  };
  return (
    <SidebarItems>
      {screenOrder.map((screen) => {
        const { label, icon: Icon } = screens[screen];
        return (
          <SidebarMenuItem
            key={screen}
            label={label}
            icon={<Icon />}
            active={screen === selected}
            badge={badges[screen] || undefined}
            onSelect={() => onSelect?.(screen)}
            onKeep={() => onKeep?.(screen)}
          />
        );
      })}
    </SidebarItems>
  );
}

export interface AgentsAppTabHeaderProps {
  layout: TabHeaderLayout;
  screen: AgentsAppScreen;
  /** `Add agent` on Agents and `Add model` on Models. Leave it out to hide the button. */
  onAdd?: () => void;
}

/** The tab header of an AI Models & Agents screen, with its add button on the right. */
export function AgentsAppTabHeader({
  layout,
  screen,
  onAdd,
}: AgentsAppTabHeaderProps) {
  const { label, icon: Icon, addLabel } = screens[screen];
  return (
    <TabHeader
      layout={layout}
      path={[]}
      current={{ label, icon: <Icon data-icon="inline-start" /> }}
      actions={
        addLabel &&
        onAdd && (
          <Button variant="ghost" size="lg" onClick={onAdd}>
            <PlusIcon data-icon="inline-start" />
            {addLabel}
          </Button>
        )
      }
    />
  );
}
