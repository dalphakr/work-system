import { Bookmark, MessageSquareShare, MessageSquareText } from "lucide-react";
import type { Feature } from "../../feature";
import { withGitHubConnection } from "../projects/github-gate";
import { BrowseChannels, ChannelSidebar, CreateChannel } from "./channels";
import { DmSidebar, NewDm } from "./direct";
import { PersonalFeed } from "./home";
import { NotificationsSidebar } from "./notifications";
import { Timeline } from "./timeline";

export const feature: Feature = {
  id: "conversations",
  notifications: NotificationsSidebar,
  screens: [
    {
      kind: "threads",
      title: "Threads",
      icon: MessageSquareText,
      component: PersonalFeed,
    },
    {
      kind: "sent",
      title: "Sent",
      icon: MessageSquareShare,
      component: PersonalFeed,
    },
    { kind: "later", title: "Later", icon: Bookmark, component: PersonalFeed },
    { kind: "new-dm", title: "New message", component: NewDm },
    {
      kind: "channels",
      title: "Browse channels",
      // Join project asks to connect GitHub first (01 C-06, 03 PJ-08).
      component: withGitHubConnection(BrowseChannels),
    },
    {
      kind: "create-channel",
      title: "Create channel",
      component: CreateChannel,
    },
    { kind: "channel", title: "Channel", component: Timeline },
    { kind: "thread", title: "Thread", component: Timeline },
  ],
  sidebar: [
    {
      ...{ ownHeading: true },
      id: "direct-messages",
      app: "dm",
      title: "Direct messages",
      component: DmSidebar,
    },
    {
      id: "workspace-channels",
      app: "home",
      title: "Workspace",
      component: ChannelSidebar,
    },
  ],
};
