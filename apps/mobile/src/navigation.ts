import type { Channel, Thread } from "./api";
import type { Discussion } from "./discussion";

export type Tab = "home" | "dm" | "notes" | "files" | "data";
export type Route =
  | {
      kind:
        | "home"
        | "dm"
        | "notes"
        | "projectDirectory"
        | "settings"
        | "recordings"
        | "profile"
        | "notices"
        | "about"
        | "newDM";
    }
  | {
      kind: "channelDetails" | "editChannel" | "members" | "addPeople";
      id: string;
    }
  | { kind: "newChannel"; projectId?: string }
  | { kind: "channels"; projectId?: string }
  | {
      kind: "discussion";
      discussion: Discussion;
      title: string;
      firstSource?: string;
    }
  | { kind: "files" }
  | { kind: "data" }
  | { kind: "feed"; feed: "Threads" | "Sent" | "Later" }
  | { kind: "channel"; id: string; at?: string; subtitle?: string }
  | { kind: "context"; id: string }
  | {
      kind: "thread";
      id: string;
      target?: string;
      reply?: boolean;
      section?: "Replies" | "Shares" | "Issues" | "Files";
    }
  | {
      kind: "pick";
      pick: "from" | "in" | "sent";
      origin: number;
      selected?: string;
    }
  | { kind: "search"; channel?: string; query?: string }
  | { kind: "folder"; projectId: string; folder: string }
  | {
      kind: "file";
      projectId: string;
      path: string;
      line?: number;
      endLine?: number;
      refOrigin?: { kind: "project" } | { kind: "pull"; pullId: string };
      ref?: string;
      page?: number;
    }
  | {
      kind: "attachment";
      id: string;
      name: string;
      page?: number;
      channelId?: string;
    }
  | { kind: "database"; rdbId: string; branch?: string; schema?: string }
  | {
      kind: "table";
      rdbId: string;
      branch?: string;
      schema: string;
      table: string;
      entity?: string;
      row?: string[];
      entityLink?: { entity: string; entityId: string; key: string[] };
    }
  | { kind: "metric"; rdbId: string; branch?: string; name: string }
  | {
      kind: "entity";
      rdbId: string;
      branch?: string;
      name: string;
      entityId: string;
      key: string[];
    }
  | { kind: "issues"; projectId?: string };
export type Entry = { id: number; route: Route };
export type Navigation = {
  tab: Tab;
  stacks: Record<Tab, Entry[]>;
  serial: number;
};
export const tabs: Tab[] = ["home", "dm", "notes", "files", "data"];
export function rootNavigation(): Navigation {
  return {
    tab: "home",
    stacks: { home: [], dm: [], notes: [], files: [], data: [] },
    serial: 0,
  };
}

export function active(nav: Navigation): Entry {
  return (
    nav.stacks[nav.tab].at(-1) ?? {
      id: -1 - tabs.indexOf(nav.tab),
      route: { kind: nav.tab },
    }
  );
}

export function push(
  nav: Navigation,
  route: Route,
  replace = false,
): Navigation {
  const stack = nav.stacks[nav.tab];
  const next = nav.serial + 1;
  return {
    ...nav,
    serial: next,
    stacks: {
      ...nav.stacks,
      [nav.tab]: [
        ...(replace ? stack.slice(0, -1) : stack),
        { id: next, route },
      ],
    },
  };
}

export function pop(nav: Navigation): Navigation {
  const stack = nav.stacks[nav.tab];
  if (!stack.length) return nav.tab === "home" ? nav : { ...nav, tab: "home" };
  return { ...nav, stacks: { ...nav.stacks, [nav.tab]: stack.slice(0, -1) } };
}

// A directory can sit behind a channel or on a background Home tab.
export function withoutProjectDirectory(nav: Navigation): Navigation {
  const home = nav.stacks.home.filter(
    (entry) => entry.route.kind !== "projectDirectory",
  );
  return home.length === nav.stacks.home.length
    ? nav
    : { ...nav, stacks: { ...nav.stacks, home } };
}

export function isDirect(channel: Channel) {
  return ["dm", "group_dm", "self"].includes(channel.type);
}
export function nameOf(channel: Channel, member: string) {
  if (channel.type === "self") return "You";
  if (channel.type === "dm" || channel.type === "group_dm") {
    return (
      channel.groupName ||
      channel.participants
        .filter((m) => m.id !== member)
        .map((m) => m.name)
        .join(", ") ||
      channel.name ||
      "Direct message"
    );
  }
  return channel.name;
}
export function postDate(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (date.toDateString() === now.toDateString())
    return date.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
export function firstLine(body: string) {
  return (
    body
      .trim()
      .split(/\r?\n/)[0]
      ?.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^#+\s+/, "")
      .replace(/[*_~]/g, "")
      .slice(0, 160) || "Attachment"
  );
}
export function publicThreads<T extends Pick<Thread, "isPrivate">>(
  items: readonly T[] | undefined,
) {
  return items?.filter((item) => !item.isPrivate) ?? [];
}
export function displayTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** Read a reply at its position in the conversation. Opening its own thread is an explicit separate action. */
export function threadEntry(
  id: string,
  parent?: string | null,
): Extract<Route, { kind: "thread" }> {
  return parent && parent !== id
    ? { kind: "thread", id: parent, target: id }
    : { kind: "thread", id };
}

export function relativeTime(iso: string, now = new Date()) {
  const date = new Date(iso);
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "Now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  if (date >= day) return "Yesterday";
  day.setDate(day.getDate() - 5);
  return date >= day
    ? date.toLocaleDateString("en-US", { weekday: "short" })
    : postDate(iso, now);
}
