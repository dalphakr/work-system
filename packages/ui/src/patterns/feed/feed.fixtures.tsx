// Example rows for the Threads, Sent, and Later stories, from the vault's
// docs/디자인/예시 데이터.md. The example today is November 19.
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
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";

import { FeedRow } from "./feed-row";
import { LaterCompletionButton } from "./later-completion";

const dashboardFirstLine =
  "Client requested dashboard redesign with focus on mobile responsiveness.";

/** Followed threads with unread activity first, by last activity (05 HV-01, HV-02). */
export function threadsRows(size: ThreadSize, { unreadOnly = false } = {}) {
  const unread = [
    <FeedRow key="discussion" size={size} location="Project A > # 논의">
      <ThreadRow
        size={size}
        author={jinsu}
        timestamp="November 17, 2026"
        actions={
          <ThreadActions
            context="channel"
            replies={{ count: 10, people: [anna, james, jinsu] }}
            unreadReplies
            shares={3}
          />
        }
      >
        <DashboardBody />
      </ThreadRow>
    </FeedRow>,
    <FeedRow key="anna" size={size} location="Anna">
      <ThreadRow
        size={size}
        author={anna}
        timestamp="November 18, 2026"
        actions={
          <ThreadActions
            context="channel"
            showLinks={false}
            replies={{ count: 2, people: [jinsu, anna] }}
            unreadReplies
          />
        }
      >
        <p>
          Could you look at the mobile breakpoints for the dashboard before
          Friday? The client wants the summary cards stacked on small screens.
        </p>
      </ThreadRow>
    </FeedRow>,
  ];
  const read = [
    <FeedRow
      key="reply"
      size={size}
      location="Project A > # 잡담"
      repliedTo={dashboardFirstLine}
    >
      <ThreadRow
        size={size}
        author={james}
        timestamp="November 16, 2026"
        actions={
          <ThreadActions
            context="channel"
            replies={{ count: 1, people: [jinsu] }}
          />
        }
      >
        <p>The legend fits under the chart at 480. I'll update the mockup.</p>
      </ThreadRow>
    </FeedRow>,
    <FeedRow key="agent" size={size} location="Jinsu Choi (you)">
      <ThreadRow
        size={size}
        author={jinsu}
        withAgent
        status="private"
        saved
        timestamp="November 15, 2026"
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
      </ThreadRow>
    </FeedRow>,
  ];
  return unreadOnly ? unread : [...unread, ...read];
}

export const sentLocations = {
  direct: "Anna",
  project: "Project A > # 잡담",
  self: "Jinsu Choi (you)",
};

/** Match Sent's day boundaries after filtering (05 HV-04, P-232). */
export function sentRows(
  size: ThreadSize,
  { channelId = "", privateOnly = false, locations = sentLocations } = {},
) {
  const rows = [];
  if (!privateOnly && (!channelId || channelId === "direct"))
    rows.push(
      <FeedRow key="shared" size={size} location={locations.direct}>
        <ThreadRow
          size={size}
          author={jinsu}
          timestamp="November 19, 2026"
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
        </ThreadRow>
      </FeedRow>,
    );
  if (!privateOnly && (!channelId || channelId === "project"))
    rows.push(
      <FeedRow
        key="reply"
        size={size}
        location={locations.project}
        repliedTo={dashboardFirstLine}
      >
        <ThreadRow
          size={size}
          author={jinsu}
          timestamp="November 19, 2026"
          actions={<ThreadActions context="channel" />}
        >
          <p>I'll take the breakpoints and post screenshots by tomorrow.</p>
        </ThreadRow>
      </FeedRow>,
    );
  if (!channelId || channelId === "self") {
    if (rows.length)
      rows.push(
        <DateDivider key="wednesday" label="Wednesday, November 18th" />,
      );
    rows.push(
      <FeedRow key="note" size={size} location={locations.self}>
        <ThreadRow
          size={size}
          author={jinsu}
          status="private"
          timestamp="November 18, 2026"
          actions={
            <ThreadActions
              context="channel"
              showLinks={false}
              canShare={false}
            />
          }
        >
          <p>
            Weekly update draft: the dashboard redesign is in review, retries
            for payment calls are next.
          </p>
        </ThreadRow>
      </FeedRow>,
    );
  }
  return rows;
}

/** Saved threads, most recently saved first (05 HV-05, HV-06). */
export function laterRows(
  size: ThreadSize,
  { completed = false }: { completed?: boolean } = {},
) {
  if (completed) {
    return [
      <FeedRow key="review" size={size} location="Project A > # 논의">
        <ThreadRow
          size={size}
          author={james}
          saved
          headerAction={<LaterCompletionButton completed />}
          timestamp="November 12, 2026"
          actions={<ThreadActions context="channel" />}
        >
          <p>Review checklist for the payments retry PR is in the wiki.</p>
        </ThreadRow>
      </FeedRow>,
    ];
  }
  return [
    <FeedRow key="breakpoints" size={size} location="Anna">
      <ThreadRow
        size={size}
        author={anna}
        saved
        headerAction={<LaterCompletionButton completed={completed} />}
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
      </ThreadRow>
    </FeedRow>,
    <FeedRow
      key="reply"
      size={size}
      location="Project A > # 잡담"
      repliedTo={dashboardFirstLine}
    >
      <ThreadRow
        size={size}
        author={james}
        saved
        headerAction={<LaterCompletionButton completed={completed} />}
        timestamp="November 16, 2026"
        actions={<ThreadActions context="channel" />}
      >
        <p>The legend fits under the chart at 480. I'll update the mockup.</p>
      </ThreadRow>
    </FeedRow>,
    <FeedRow key="dashboard" size={size} location="Project A > # 논의">
      <ThreadRow
        size={size}
        author={jinsu}
        saved
        headerAction={<LaterCompletionButton completed={completed} />}
        timestamp="November 17, 2026"
        actions={
          <ThreadActions
            context="channel"
            replies={{ count: 10, people: [anna, james, jinsu] }}
            shares={3}
          />
        }
      >
        <DashboardBody />
      </ThreadRow>
    </FeedRow>,
  ];
}
