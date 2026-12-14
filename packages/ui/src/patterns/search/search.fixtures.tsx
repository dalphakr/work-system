// Example search results for the Search stories, from the vault's
// docs/디자인/예시 데이터.md. The example today is November 19.
import {
  formatExactDateTime,
  formatPostDate,
} from "@work-system/ui/lib/date-time";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import {
  anna,
  issuePra001,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import type { BrowseChannel } from "@work-system/ui/screens/channel/browse-channels-dialog";
import { useState } from "react";

import type { SearchAuthorOption, SearchScopeOption } from "./search-filters";
import {
  SearchChannelResult,
  type SearchHighlight,
  SearchPersonResult,
  SearchProjectResult,
  SearchThreadResult,
} from "./search-results";

/** Every case-insensitive occurrence of each word, as the server marks them. */
function highlightsOf(text: string, ...words: string[]): SearchHighlight[] {
  const lower = text.toLowerCase();
  return words.flatMap((word) => {
    const found: SearchHighlight[] = [];
    let index = lower.indexOf(word.toLowerCase());
    while (index !== -1) {
      found.push({ start: index, end: index + word.length });
      index = lower.indexOf(word.toLowerCase(), index + word.length);
    }
    return found;
  });
}

const dashboardFirstLine =
  "Client requested dashboard redesign with focus on mobile responsiveness.";

const threadResults = [
  {
    id: "issue",
    location: "Project A > # 논의",
    author: jinsu,
    publishedAt: new Date(2024, 0, 9, 10, 5),
    excerpt: `${dashboardFirstLine} New analytics widgets for daily/weekly metrics, a simplified navigation menu, and dark mode support. Timeline: 6 weeks.`,
    attachment: <IssueItem issue={issuePra001} />,
  },
  {
    id: "reply",
    location: "Project A > # 잡담",
    repliedTo: dashboardFirstLine,
    author: anna,
    publishedAt: new Date(2026, 10, 18, 12),
    excerpt:
      "…the summary cards on the dashboard stack at 480, and the chart legend moves under the chart so it doesn't wrap into two columns.",
  },
  {
    id: "dm",
    location: "Anna",
    author: anna,
    publishedAt: new Date(2026, 10, 18, 14),
    excerpt:
      "Could you look at the mobile breakpoints for the dashboard before Friday? The client wants the summary cards stacked on small screens.",
  },
  {
    id: "private",
    location: "Jinsu Choi (you)",
    author: jinsu,
    withAgent: true,
    isPrivate: true,
    saved: true,
    publishedAt: new Date(2026, 10, 15, 9),
    excerpt: "Summarize what changed in the dashboard redesign since Monday.",
  },
];

/** Threads and replies matching `dashboard`. */
export function threadResultRows(size: ThreadSize, onOpen?: () => void) {
  return threadResults.map(({ id, publishedAt, ...result }) => (
    <SearchThreadResult
      key={id}
      size={size}
      {...result}
      timestamp={formatPostDate(publishedAt)}
      timestampTitle={formatExactDateTime(publishedAt)}
      onOpen={onOpen}
      highlights={highlightsOf(result.excerpt, "dashboard")}
    />
  ));
}

/** Project A's default channel (01 C-21). Members cannot leave it, so the row gets no onLeave. */
const defaultChannel: BrowseChannel = {
  id: "project-a-discussion",
  name: "논의",
  location: "Project A",
  description: "Client dashboard redesign and weekly planning",
  memberCount: 36,
  membership: "joined",
};

const otherChannels: BrowseChannel[] = [
  {
    id: "project-a-docs",
    name: "디자인",
    location: "Project A · docs",
    description: "Specs for the dashboard",
    memberCount: 4,
    membership: "can-join",
  },
  {
    id: "project-b-dashboard",
    name: "알림",
    location: "Project B",
    description: "Notification dashboard metrics",
    memberCount: 8,
    membership: "join-project",
  },
];

/** Join and Leave channel change the row as they do in the app. */
function ExampleChannelResult({ channel }: { channel: BrowseChannel }) {
  const [membership, setMembership] = useState(channel.membership);
  return (
    <SearchChannelResult
      channel={{ ...channel, membership }}
      onJoin={() => setMembership("joined")}
      onLeave={() => setMembership("can-join")}
    />
  );
}

export function channelResultRows() {
  return [
    <SearchChannelResult key={defaultChannel.id} channel={defaultChannel} />,
    ...otherChannels.map((channel) => (
      <ExampleChannelResult key={channel.id} channel={channel} />
    )),
  ];
}

/** People and group DMs matching `an`. */
export function personResultRows() {
  return [
    <SearchPersonResult
      key="anna"
      kind="person"
      person={anna}
      email="anna@example.com"
    />,
    <SearchPersonResult
      key="daniel"
      kind="person"
      person={{ name: "Daniel" }}
      email="daniel@example.com"
    />,
    <SearchPersonResult key="group" kind="group-dm" name="Anna, James" />,
  ];
}

/** Projects matching `project`. */
export function projectResultRows() {
  return [
    <SearchProjectResult
      key="a"
      name="Project A"
      identifier="PRA"
      repository="jin-su-choi/project-a"
      memberCount={12}
      isPrivate
      joined
    />,
    <SearchProjectResult
      key="b"
      name="Project B"
      identifier="PRB"
      repository="jin-su-choi/project-b"
      memberCount={8}
      joined={false}
    />,
  ];
}

export const scopeOptions: SearchScopeOption[] = [
  { id: "project-a-discussion", label: "Project A > 논의", kind: "channel" },
  { id: "project-a-notice", label: "Project A > 공지", kind: "channel" },
  { id: "project-a-chat", label: "Project A > 잡담", kind: "channel" },
  { id: "all-hands", label: "전체 공지", kind: "channel" },
  { id: "self", label: "Jinsu Choi (you)", kind: "self", person: jinsu },
  { id: "dm-anna", label: "Anna", kind: "dm", person: anna },
  { id: "group-anna-james", label: "Anna, James", kind: "group-dm" },
  { id: "project-a", label: "Project A", kind: "project" },
  { id: "project-b", label: "Project B", kind: "project" },
];

export const authorOptions: SearchAuthorOption[] = [
  { id: "jinsu", ...jinsu },
  { id: "anna", ...anna },
  { id: "james", ...james },
  { id: "mina", name: "Mina" },
];
