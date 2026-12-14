// Example data for the DM stories, continuing the vault's docs/디자인/예시 데이터.md.
// The example today is November 19, as in the notification stories.
import {
  formatExactDateTime,
  shortRelativeTime,
} from "@work-system/ui/lib/date-time";
import { DateDivider } from "@work-system/ui/patterns/thread/date-divider";
import { SharedThreadCard } from "@work-system/ui/patterns/thread/shared-thread-card";
import {
  agent,
  anna,
  DashboardBody,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import type {
  ThreadPerson,
  ThreadSize,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import type { ChannelMember } from "@work-system/ui/screens/channel/members-dialog";

import { ConversationActivityRow } from "./conversation-activity-row";
import { groupDmName } from "./dm-conversation";
import type { DmLastPost, DmMenuConversation } from "./dm-menu";
import type { NewMessagePerson } from "./new-message-dialog";

const mina: ThreadPerson = { name: "Mina" };
const daniel: ThreadPerson = { name: "Daniel" };
const grace: ThreadPerson = { name: "Grace" };
const henry: ThreadPerson = { name: "Henry" };

const today = new Date(2026, 10, 19, 12);

/** The latest post of a DM, written on November {day} at {hour}:{minute}. */
function lastPost(
  post: Omit<DmLastPost, "timestamp" | "timestampTitle">,
  day: number,
  hour = 12,
  minute = 0,
): DmLastPost {
  const createdAt = new Date(2026, 10, day, hour, minute);
  return {
    ...post,
    timestamp: shortRelativeTime(createdAt, today),
    timestampTitle: formatExactDateTime(createdAt),
  };
}

/** The latest post has only a file: the file name follows You (05 DM-25). */
export const selfChat: DmMenuConversation = {
  id: "self",
  kind: "self",
  name: "Jinsu Choi (you)",
  person: jinsu,
  lastPost: lastPost(
    { byViewer: true, text: "work-system-site.zip" },
    19,
    11,
    35,
  ),
};

export const annaDm: DmMenuConversation = {
  id: "dm-anna",
  kind: "dm",
  name: "Anna",
  person: anna,
  unreadCount: 2,
  lastPost: lastPost(
    {
      text: "I pushed the first pass to PRA-001. The cards wrap at 710 and stack at 480.",
    },
    19,
    11,
    50,
  ),
};

/** A group DM by its participants. Other people's posts have no prefix. */
export const annaJamesDm: DmMenuConversation = {
  id: "group-anna-james",
  kind: "group-dm",
  name: "Anna, James",
  lastPost: lastPost(
    {
      text: "Can we move the Friday sync to 3 PM? I have a client call at 2.",
    },
    19,
    10,
  ),
};

/** Muted with unread threads and no mentions: a dot (05 UR-06). A one-line preview of the viewer's post. */
export const jamesDm: DmMenuConversation = {
  id: "dm-james",
  kind: "dm",
  name: "James",
  person: james,
  muted: true,
  unread: true,
  lastPost: lastPost({ byViewer: true, text: "Thanks, looks good." }, 18, 16),
};

/** Muted with one unread mention: only the mention is counted. */
export const minaDm: DmMenuConversation = {
  id: "dm-mina",
  kind: "dm",
  name: "Mina",
  person: mina,
  muted: true,
  unread: true,
  unreadCount: 1,
  lastPost: lastPost(
    { text: "@Jinsu Choi can you send me the copy for the empty states?" },
    18,
    17,
  ),
};

/** A long group name with the time, a count above 99, and a preview longer than two lines. */
export const largeGroupDm: DmMenuConversation = {
  id: "group-large",
  kind: "group-dm",
  name: "Anna, Daniel, Emma, Grace, Henry, James, Mina, Olivia",
  unread: true,
  unreadCount: 120,
  lastPost: lastPost(
    {
      text: "Agenda for Friday: the dashboard redesign review, the payment retry rollout, the release notes for the November build, and who covers support next week while Henry is away.",
    },
    19,
    9,
    15,
  ),
};

/** The other person is deactivated (05 DM-14). */
export const danielDm: DmMenuConversation = {
  id: "dm-daniel",
  kind: "dm",
  name: "Daniel (deactivated)",
  person: daniel,
  deactivated: true,
  lastPost: lastPost(
    { text: "I moved the billing docs to the shared folder before leaving." },
    12,
  ),
};

/** Opened on November 17 with no post the viewer can see: only the name. */
export const graceDm: DmMenuConversation = {
  id: "dm-grace",
  kind: "dm",
  name: "Grace",
  person: grace,
};

/** Muted with everything read: bell-off alone. */
export const henryDm: DmMenuConversation = {
  id: "dm-henry",
  kind: "dm",
  name: "Henry",
  person: henry,
  muted: true,
  lastPost: lastPost({ text: "Sure, I'll cover support on Monday." }, 14, 10),
};

/** Open DMs other than the self chat, latest post first (05 DM-09, DM-23). */
export const conversations: DmMenuConversation[] = [
  annaDm,
  annaJamesDm,
  largeGroupDm,
  minaDm,
  jamesDm,
  graceDm,
  henryDm,
  danielDm,
];

/** Active members other than the viewer, for the New message Dialog. */
export const newMessagePeople: NewMessagePerson[] = [
  {
    id: "anna",
    name: "Anna",
    email: "anna@example.com",
    avatarSrc: anna.avatarSrc,
  },
  { id: "daniel", name: "Daniel", email: "daniel@example.com" },
  { id: "emma", name: "Emma", email: "emma@example.com" },
  { id: "grace", name: "Grace", email: "grace@example.com" },
  { id: "henry", name: "Henry", email: "henry@example.com" },
  {
    id: "james",
    name: "James",
    email: "james@example.com",
    avatarSrc: james.avatarSrc,
  },
  { id: "mina", name: "Mina", email: "mina@example.com" },
  { id: "olivia", name: "Olivia", email: "olivia@example.com" },
  { id: "ryan", name: "Ryan", email: "ryan@example.com" },
  { id: "sophie", name: "Sophie", email: "sophie@example.com" },
];

/** Threads of the DM with Anna, oldest first. The second one is a shared thread (P-024). */
export function annaThreads(size: ThreadSize) {
  return [
    <DateDivider key="wednesday" label="Wednesday, November 18th" />,
    <ThreadRow
      key="breakpoints"
      size={size}
      author={anna}
      timestamp="November 18, 2026"
      actions={
        <ThreadActions
          context="channel"
          showLinks={false}
          replies={{ count: 2, people: [jinsu, anna] }}
        />
      }
    >
      <p>
        Could you look at the mobile breakpoints for the dashboard before
        Friday? The client wants the summary cards stacked on small screens.
      </p>
    </ThreadRow>,
    <ThreadRow
      key="shared"
      size={size}
      author={jinsu}
      timestamp="November 18, 2026"
      attachments={
        <SharedThreadCard
          status="available"
          author={jinsu}
          location="Project A > # 논의"
          timestamp="January 9, 2024"
        >
          <DashboardBody />
        </SharedThreadCard>
      }
      actions={
        <ThreadActions
          context="channel"
          showLinks={false}
          replies={{ count: 3, people: [anna, jinsu] }}
        />
      }
    >
      <p>Sharing the client's notes so we can sort out the layout here.</p>
    </ThreadRow>,
    <DateDivider key="thursday" label="Thursday, November 19th" />,
    <ThreadRow
      key="first-pass"
      size={size}
      author={anna}
      timestamp="November 19, 2026"
      actions={
        <ThreadActions
          context="channel"
          showLinks={false}
          reactions={{ count: 1, people: [jinsu] }}
        />
      }
    >
      <p>
        I pushed the first pass to PRA-001. The cards wrap at 710 and stack at
        480.
      </p>
    </ThreadRow>,
  ];
}

/** Threads of the group DM with Anna and James. */
export function groupThreads(size: ThreadSize) {
  return [
    <DateDivider key="thursday" label="Thursday, November 19th" />,
    <ThreadRow
      key="sync"
      size={size}
      author={james}
      timestamp="November 19, 2026"
      actions={
        <ThreadActions
          context="channel"
          showLinks={false}
          reactions={{ count: 2, people: [anna, jinsu] }}
          replies={{ count: 1, people: [anna] }}
        />
      }
    >
      <p>Can we move the Friday sync to 3 PM? I have a client call at 2.</p>
    </ThreadRow>,
  ];
}

/** Notes and a Private Agent thread in the self chat (05 DM-22). */
export function selfChatThreads(size: ThreadSize) {
  return [
    <DateDivider key="thursday" label="Thursday, November 19th" />,
    <ThreadRow
      key="note"
      size={size}
      author={jinsu}
      timestamp="November 19, 2026"
      actions={<ThreadActions context="channel" showLinks={false} />}
    >
      <p>
        Weekly update draft: the dashboard redesign is in review, retries for
        payment calls are next.
      </p>
    </ThreadRow>,
    <ThreadRow
      key="agent"
      size={size}
      author={jinsu}
      withAgent
      timestamp="November 19, 2026"
      status="private"
      actions={
        <ThreadActions
          context="channel"
          showLinks={false}
          canShare={false}
          replies={{ count: 2, people: [jinsu, agent] }}
        />
      }
    >
      <p>Summarize what changed in PRA-001 since Monday.</p>
    </ThreadRow>,
  ];
}

/** A group DM with a name set by a participant (05 DM-15). */
export const designSyncDm: DmMenuConversation = {
  id: "group-design-sync",
  kind: "group-dm",
  name: groupDmName("Design sync", ["Anna", "James"]),
  lastPost: lastPost(
    { byViewer: true, text: "Notes from today's review are in the doc." },
    19,
    11,
    58,
  ),
};

/** Everyone else left a group DM without a name (05 DM-18). */
export const onlyYouDm: DmMenuConversation = {
  id: "group-only-you",
  kind: "group-dm",
  name: groupDmName(undefined, []),
  lastPost: lastPost({ byViewer: true, text: "Image" }, 13, 9),
};

/** Participants of the group DM with Anna and James, the viewer first. */
export const groupDmMembers: ChannelMember[] = [
  { id: "jinsu", name: "Jinsu Choi", email: "jinsu@example.com" },
  {
    id: "anna",
    name: "Anna",
    email: "anna@example.com",
    avatarSrc: anna.avatarSrc,
  },
  {
    id: "james",
    name: "James",
    email: "james@example.com",
    avatarSrc: james.avatarSrc,
  },
];

/** Active members who aren't in the group DM with Anna and James (05 DM-16). */
export const addPeopleCandidates: NewMessagePerson[] = newMessagePeople.filter(
  (person) => person.id !== "anna" && person.id !== "james",
);

/** Names and emails longer than a Dialog row. */
export const longNamePeople: NewMessagePerson[] = [
  {
    id: "alexandra",
    name: "Alexandra Kowalczyk-Montgomery",
    email: "alexandra.kowalczyk-montgomery@design-systems.example.com",
  },
  {
    id: "bartholomew",
    name: "Bartholomew Featherstonehaugh-Whittington",
    email: "bartholomew.featherstonehaugh@example.com",
  },
];

/**
 * The group DM after James left and came back, and Anna added two more
 * people (05 DM-19). Consecutive activity rows have no separator.
 */
export function groupActivityThreads(size: ThreadSize) {
  return [
    ...groupThreads(size),
    <DateDivider key="friday" label="Friday, November 20th" />,
    <ConversationActivityRow
      key="james-left"
      size={size}
      activity={{ type: "left", actor: james }}
      timestamp="3 days ago"
      timestampTitle="Friday, November 20, 2026 at 9:12 AM"
    />,
    <ThreadRow
      key="moved"
      size={size}
      author={jinsu}
      timestamp="November 20, 2026"
      actions={
        <ThreadActions
          context="channel"
          showLinks={false}
          reactions={{ count: 1, people: [anna] }}
        />
      }
    >
      <p>The Friday sync is at 3 PM now. James, I'll add you back.</p>
    </ThreadRow>,
    <ConversationActivityRow
      key="james-added"
      size={size}
      activity={{
        type: "added",
        actor: jinsu,
        added: [james],
      }}
      timestamp="3 days ago"
      timestampTitle="Friday, November 20, 2026 at 10:24 AM"
    />,
    <ConversationActivityRow
      key="anna-added"
      size={size}
      activity={{
        type: "added",
        actor: anna,
        added: [mina, { name: "Olivia" }],
      }}
      timestamp="3 days ago"
      timestampTitle="Friday, November 20, 2026 at 11:03 AM"
    />,
  ];
}
