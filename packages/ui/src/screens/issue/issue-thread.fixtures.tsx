// Issue thread of PRA-002 for the stories: the post that became the Issue, under its
// parent thread, with the pull request as a reply. Figma: Macbook Pro 16 7 (180:7346).
import { Composer } from "@work-system/ui/patterns/composer/composer";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import {
  PaymentsPullRequestBody,
  replyReviewers,
} from "@work-system/ui/patterns/pr/pr.fixtures";
import { PRReply } from "@work-system/ui/patterns/pr/pr-reply";
import { ParentThread } from "@work-system/ui/patterns/thread/parent-thread";
import { RootPost } from "@work-system/ui/patterns/thread/root-post";
import {
  DashboardBody,
  issuePra006,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { channelThreads } from "@work-system/ui/screens/channel/channel.fixtures";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import {
  jinsuMember,
  pra002,
} from "@work-system/ui/screens/my-issues/issues.fixtures";
import {
  channelContextBar,
  TabFrame,
  TabHeaderStandIn,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import {
  channelTab,
  myIssuesTab,
  pullRequestTab,
  threadTab,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { ListTodoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { fn } from "storybook/test";
import {
  issueOriginal,
  ProjectThreadFrame,
  type ProjectThreadPlacement,
  pullRequestOriginal,
  ShareableReply,
  type StoryPost,
} from "./project-thread-share.fixtures";

/** The tab of the Issue thread PRA-002, titled with the first line of the thread. */
export const issueThreadTab: ShellTab = {
  id: "issue-pra-002",
  title: threadTab.title,
  icon: <ListTodoIcon />,
};

export const privateIssueThreadTab: ShellTab = {
  ...issueThreadTab,
  id: "issue-pra-006",
  title: issuePra006.title,
};

const makeIssuePublic = fn().mockName("Make public");

/** Top tab lists of the Issue thread (180:7346) and PR thread (180:8027) frames. */
export const issueThreadTabs: ShellTab[] = [
  channelTab,
  threadTab,
  issueThreadTab,
  myIssuesTab,
];
export const pullRequestThreadTabs: ShellTab[] = [
  channelTab,
  threadTab,
  issueThreadTab,
  pullRequestTab,
  myIssuesTab,
];

/** The source channel behind a floating thread, a Drawer, or a split. */
export function IssueChannelTab({
  size = "standard",
  drawer,
}: {
  size?: ThreadSize;
  drawer?: ReactNode;
}) {
  return (
    <TabFrame>
      <ChannelScreen
        header={<TabHeaderStandIn kind="channel" />}
        composer={
          <Composer
            size={size}
            state="focus"
            placeholder="Message Project A > # 잡담"
            contextBar={channelContextBar}
          />
        }
      >
        {channelThreads(size)}
      </ChannelScreen>
      {drawer}
    </TabFrame>
  );
}

export function IssueThreadTab({
  size,
  frame,
  composerFocused = false,
  isPrivate = false,
}: {
  size: ThreadSize;
  frame?: ProjectThreadPlacement;
  /** The reference frame 180:7346 shows the composer focused with its context bar. */
  composerFocused?: boolean;
  isPrivate?: boolean;
}) {
  const issue = isPrivate ? { ...issuePra006, assignee: jinsuMember } : pra002;
  const root: StoryPost = {
    ...issueOriginal,
    body: isPrivate ? issue.title : issueOriginal.body,
    isPrivate,
    onMakePublic: isPrivate ? makeIssuePublic : undefined,
    issue: {
      canSetCurrent: true,
      branch: isPrivate
        ? "PRA-006-draft-the-agenda-for-the-follow-up-meeting"
        : "PRA-002-add-retries-and-typed-errors",
      canEdit: true,
      statusMenu: { status: issue.status, pullRequest: issue.pullRequest },
      priorityMenu: { priority: issue.priority },
      branchAssigned: issue.pullRequest !== undefined,
      canRemove: issue.pullRequest === undefined,
    },
  };
  const reply = isPrivate
    ? {
        ...issueOriginal,
        body: "Follow-up meeting scheduled for next Tuesday",
        isPrivate: true,
        parentIsPrivate: true,
      }
    : pullRequestOriginal;
  return (
    <ProjectThreadFrame
      frame={frame}
      post={root}
      parents={
        <ParentThread size={size} author={jinsu} timestamp="January 9, 2024">
          <DashboardBody />
        </ParentThread>
      }
      rootPost={
        <RootPost
          size={size}
          afterParentThread
          author={root.author}
          timestamp={root.timestamp}
          status={isPrivate ? "private" : undefined}
          onMakePublic={root.onMakePublic}
          attachments={<IssueItem issue={issue} />}
          sectionCounts={{ replies: 1, shares: isPrivate ? 0 : 3, issues: 0 }}
        >
          {isPrivate ? <p>{root.body}</p> : <DashboardBody />}
        </RootPost>
      }
      composer={
        <Composer
          size={size}
          state={composerFocused ? "focus" : "default"}
          placeholder="Reply..."
          isPrivate={isPrivate}
          privateDisabled={isPrivate}
          contextBar={{
            context: "issue",
            currentIssue: { id: "PRA-001", prStage: "draft" },
          }}
        />
      }
    >
      <ShareableReply post={reply} actions={{ shares: isPrivate ? 0 : 3 }}>
        {(actions) =>
          isPrivate ? (
            <ThreadRow
              size={size}
              author={reply.author}
              timestamp={reply.timestamp}
              actions={actions}
            >
              <p>{reply.body}</p>
            </ThreadRow>
          ) : (
            <PRReply
              size={size}
              author={reply.author}
              timestamp={reply.timestamp}
              state="ready-to-merge"
              reviewers={replyReviewers}
              actions={actions}
            >
              <PaymentsPullRequestBody />
            </PRReply>
          )
        }
      </ShareableReply>
    </ProjectThreadFrame>
  );
}
