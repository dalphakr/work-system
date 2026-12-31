import type { identity } from "@work-system/protocol/account";
import type { ComponentType, ReactNode } from "react";
import type { z } from "zod";
import type { callCommand } from "./api";
import type { FramePlacement } from "./frame-header";
import type { HomeProjectProviderProps } from "./home-menu";
import type { FrameDraftReceiver } from "./plugin-draft-frames";

export type Session = z.output<typeof identity>;
export const tabIcons = [
  "git-pull-request-draft",
  "git-pull-request",
  "git-merge",
  "git-pull-request-closed",
  "message-circle",
  "file",
  "file-diff",
] as const;
export type TabIcon = (typeof tabIcons)[number];
export interface ScreenLocation {
  tabIcon?: TabIcon;
  kind: string;
  id?: string;
  title?: string;
  replyId?: string;
  /** Opening hint for a recorded conversation in its own channel. */
  transcriptionChannelId?: string;
  activityId?: string;
  issuesRequestId?: string;
  selectedFileMention?: { threadId: string; ordinal: number };
  attachmentPostId?: string;
}
export type OpenTarget =
  | "current"
  | "new-tab"
  | "background"
  | "split"
  | "floating"
  | "drawer";
export type ElementKind = "button" | "thread" | "link" | "file";
export interface NavigateOptions {
  gesture?: "longPress";
  target?: OpenTarget;
  element?: ElementKind;
  threadAttachment?: boolean;
  intent?: "bodyThreadReference" | "schemaTable";
}
export type Navigate = (
  location: ScreenLocation,
  options?: NavigateOptions,
) => void;
export interface ThreadTabAuthor {
  threadId: string;
  memberId: string;
  name: string;
  avatarName?: string;
  avatarSrc?: string;
}
export type ThreadTabIcon =
  | ThreadTabAuthor
  | { threadId: string; icon: "list-todo" };
export interface ScreenProps {
  focused?: boolean;
  // The latest visit to this place in this frame, in this window: opening it,
  // focusing the frame that shows it, or opening the window at its address. A
  // new value is a new visit.
  visitMark?: number;
  /** Explicit navigation to a row, even if this frame already shows that PR. */
  revealMark?: number;
  /** True when the frame opened this screen with a saved scroll position to restore. */
  restoredScroll?: boolean;
  dismissDialog?: () => void;
  dismissDrawer?: () => void;
  placement?: FramePlacement;
  registerPluginDraftReceiver?: (receive: FrameDraftReceiver) => () => void;
  oppositeSplitLocation?: { kind: string; id: string };
  location: ScreenLocation;
  session: Session;
  navigate: Navigate;
  command: typeof callCommand;
  setTitle: (title: string, tabIcon?: TabIcon) => void;
  reportNotFound?: (options?: { immediate?: boolean }) => void;
  resourceDeleted?: boolean;
  reportThreadTabIcon?: (icon: ThreadTabIcon | null) => void;
  reportThreadAuthor?: (author: ThreadTabAuthor | null) => void;
}
export interface ScreenDefinition {
  instanceKey?: (location: ScreenLocation) => string;
  localAgentTabAuthor?: true;
  keepMounted?: boolean;
  kind: string;
  title: string;
  icon?: ComponentType<{ size?: number }>;
  component: ComponentType<ScreenProps>;
}
export interface SidebarProps {
  /** A modal whose lifetime belongs to the shell rather than the open menu. */
  showDialog?: (
    render: (close: () => void, sidebar: SidebarProps) => ReactNode,
  ) => void;
  keepOpen?: (location: ScreenLocation) => void;
  session: Session;
  command: typeof callCommand;
  navigate: Navigate;
  location: ScreenLocation;
}
export type NotificationsProps = SidebarProps & {
  markAllAsRead: () => void;
  markingAllAsRead: boolean;
};
export type AppId = "home" | "dm" | "files" | "data" | "agents" | "custom";
export interface SidebarSection {
  ownHeading?: boolean;
  id: string;
  app: AppId;
  title: string;
  component: ComponentType<SidebarProps>;
}
export interface MenuItem {
  id: string;
  icon?: "box" | "folder-closed" | "bot" | "git-branch";
  title: string;
  location: ScreenLocation;
  roles?: readonly Session["member"]["role"][];
}
export type AuthRoute =
  | { kind: "setup" | "sign-in" }
  | { kind: "invite" | "reset"; token: string }
  | { kind: "workspace-model"; session: Session };
export interface AuthScreenProps {
  route: AuthRoute;
  command: typeof callCommand;
  onAuthenticated: (session: Session) => void;
  onSignIn: () => void;
  message?: string;
}
export interface Feature {
  homeProjects?: ComponentType<HomeProjectProviderProps>;
  /** The sidebar's notification list, shown in place of the menu while it is on (05 NT-12). */
  notifications?: ComponentType<NotificationsProps>;
  id: string;
  screens: readonly ScreenDefinition[];
  sidebar?: readonly SidebarSection[];
  workspaceMenu?: readonly MenuItem[];
  accountMenu?: readonly MenuItem[];
  authScreen?: ComponentType<AuthScreenProps>;
}
