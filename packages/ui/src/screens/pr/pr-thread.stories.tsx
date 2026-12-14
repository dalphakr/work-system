import { type DiffLineAnnotation, MultiFileDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import type { IssueSummary } from "@work-system/ui/patterns/issue/issue-types";
import { ActivityRow } from "@work-system/ui/patterns/pr/activity-row";
import {
  DiffCommentThread,
  DiffFile,
  DiffSection,
  type DiffView,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import { MergeButton } from "@work-system/ui/patterns/pr/merge-button";
import {
  ControllerDiff,
  changedFiles,
  PaymentsPullRequestBody,
  paymentComments,
  paymentCommentsOnBothSides,
  paymentsControllerDiff,
  postReviewers,
  sectionCounts,
  summaryGroups,
} from "@work-system/ui/patterns/pr/pr.fixtures";
import { PRPost } from "@work-system/ui/patterns/pr/pr-post";
import type { PullRequestSection } from "@work-system/ui/patterns/pr/pr-types";
import { PullShareVisibility } from "@work-system/ui/patterns/pr/share-visibility";
import {
  SummaryGroup,
  SummarySection,
} from "@work-system/ui/patterns/pr/summary";
import { NestedReply } from "@work-system/ui/patterns/thread/nested-reply";
import { ParentThread } from "@work-system/ui/patterns/thread/parent-thread";
import { ShareRowExample } from "@work-system/ui/patterns/thread/share.fixtures";
import {
  anna,
  DashboardBody,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadActionsProps } from "@work-system/ui/patterns/thread/thread-actions";
import {
  type ThreadFile,
  ThreadFileList,
} from "@work-system/ui/patterns/thread/thread-file-list";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import {
  ThreadRow,
  type ThreadRowProps,
} from "@work-system/ui/patterns/thread/thread-row";
import {
  IssueChannelTab,
  IssueThreadTab,
  issueThreadTab,
  pullRequestThreadTabs,
} from "@work-system/ui/screens/issue/issue-thread.fixtures";
import {
  issueOriginal,
  ProjectThreadFrame,
  type ProjectThreadPlacement,
  pullRequestOriginal,
  ShareableReply,
  type StoryPost,
} from "@work-system/ui/screens/issue/project-thread-share.fixtures";
import { pra002 } from "@work-system/ui/screens/my-issues/issues.fixtures";
import {
  ReferenceWindow as ThreadReferenceWindow,
  threadFloatingTabs,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import {
  channelTab,
  myIssuesTab,
  pullRequestTab,
} from "@work-system/ui/shell/stories/fixtures";
import { GitPullRequestDraftIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { fn, within } from "storybook/test";

const meta = {
  title: "Screens/PR thread",
  component: ThreadScreen,
  parameters: { layout: "fullscreen" },
  args: { rootPost: null, children: null },
} satisfies Meta<typeof ThreadScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The window of the PR thread frames, with the PR thread tab active. */
function ReferenceWindow({
  children,
  unpublished = false,
}: {
  children: ReactNode;
  unpublished?: boolean;
}) {
  const tab = unpublished
    ? {
        ...pullRequestTab,
        title: pullRequestOriginal.body,
        icon: <GitPullRequestDraftIcon />,
      }
    : pullRequestTab;
  return (
    <ThreadReferenceWindow
      tabs={pullRequestThreadTabs.map((item) =>
        item.id === tab.id ? tab : item,
      )}
      activeTabId={tab.id}
      floatingTabs={threadFloatingTabs.map((item) =>
        item.id === tab.id ? tab : item,
      )}
    >
      {children}
    </ThreadReferenceWindow>
  );
}

// Paths mentioned in the description and test plan of PRA-002.
const mentionedFiles: ThreadFile[] = [
  {
    project: "Project A",
    path: "backend/app/services/concerns/external_api_client.rb",
    mentionCount: 1,
  },
  {
    project: "Project A",
    path: "test/services/concerns/external_api_client_test.rb",
    mentionCount: 1,
  },
  {
    project: "Project A",
    path: "test/services/payment_processors/bizum_processor_test.rb",
    mentionCount: 1,
  },
];

// GitHub menu items become available after the author creates this PR (PR-07).
const unpublishedPost: StoryPost = {
  ...issueOriginal,
  body: pullRequestOriginal.body,
  isPrivate: true,
  onMakePublic: fn().mockName("Create pull request"),
};

const retryComment: StoryPost = {
  author: jinsu,
  location: pullRequestOriginal.location,
  timestamp: "1 day ago",
  body: "Can you review the retry policy before Friday?",
};

function PRThreadTab({
  size = "standard",
  frame,
  initialSection = "comments",
  initialView = "unified",
  lineAnnotations = paymentComments,
  relatedFiles = mentionedFiles,
  shares = [],
  shareTotal = shares.length,
  unpublished = false,
  withComment = false,
}: {
  size?: ThreadSize;
  frame?: ProjectThreadPlacement;
  initialSection?: PullRequestSection;
  initialView?: DiffView;
  lineAnnotations?: DiffLineAnnotation<string>[];
  relatedFiles?: ThreadFile[];
  shares?: ReactNode[];
  shareTotal?: number;
  unpublished?: boolean;
  withComment?: boolean;
}) {
  const [section, setSection] = useState(initialSection);
  const [savedView, setSavedView] = useState(initialView);
  const parentIssue: IssueSummary = unpublished
    ? { ...pra002, status: "in-progress", pullRequest: undefined }
    : pra002;
  const counts = {
    ...sectionCounts,
    comments: unpublished ? 1 : sectionCounts.comments + Number(withComment),
    summary: unpublished ? 0 : sectionCounts.summary,
    shares: unpublished ? 0 : shareTotal,
    files: relatedFiles.length,
  };
  return (
    <ProjectThreadFrame
      frame={frame}
      post={unpublished ? unpublishedPost : pullRequestOriginal}
      parents={
        <>
          <ParentThread size={size} author={jinsu} timestamp="January 9, 2024">
            <DashboardBody />
          </ParentThread>
          <ParentThread
            size={size}
            author={jinsu}
            timestamp="January 9, 2024"
            attachments={<IssueItem issue={parentIssue} />}
          >
            <DashboardBody />
          </ParentThread>
        </>
      }
      rootPost={
        <PRPost
          size={size}
          author={pullRequestOriginal.author}
          timestamp={pullRequestOriginal.timestamp}
          state={unpublished ? "unpublished" : "ready-to-merge"}
          reviewers={unpublished ? [] : postReviewers}
          onCreatePullRequest={
            unpublished ? unpublishedPost.onMakePublic : undefined
          }
          mergeButton={
            unpublished ? undefined : <MergeButton method="squash" />
          }
          files={changedFiles}
          section={section}
          onSectionChange={setSection}
          sectionCounts={counts}
        >
          <PaymentsPullRequestBody />
        </PRPost>
      }
      composer={
        <Composer
          size={size}
          state="focus"
          placeholder="Reply..."
          isPrivate
          privateDisabled={unpublished}
          contextBar={{
            context: "pull-request",
            currentIssue: { id: "PRA-001", prStage: "draft" },
          }}
        />
      }
    >
      {section === "comments" &&
        (unpublished ? (
          <CommentRow
            size={size}
            post={{ ...retryComment, isPrivate: true, parentIsPrivate: true }}
            actions={{ shares: 0 }}
          />
        ) : (
          <>
            {timeline(size)}
            {withComment && (
              <ShareRowExample
                original={retryComment}
                context="thread"
                shares={2}
              />
            )}
          </>
        ))}
      {section === "summary" && (
        <SummarySection
          size={size}
          state={unpublished ? "private" : "ready"}
          view={savedView}
        >
          {renderSummaryGroups}
        </SummarySection>
      )}
      {section === "diff" && (
        <DiffSection
          size={size}
          files={changedFiles}
          view={savedView}
          onViewChange={setSavedView}
        >
          {(diffStyle) =>
            changedFiles.map((file, index) => (
              <DiffFile key={file.path} file={file} defaultOpen={index < 2}>
                {renderFileDiff(
                  file.path,
                  diffStyle,
                  unpublished ? [] : lineAnnotations,
                )}
              </DiffFile>
            ))
          }
        </DiffSection>
      )}
      {section === "shares" && (
        <>
          {shares}
          <PullShareVisibility total={counts.shares} visible={shares.length} />
        </>
      )}
      {section === "files" && (
        <ThreadFileList size={size} status="ready" files={relatedFiles} />
      )}
    </ProjectThreadFrame>
  );
}

function CommentRow({
  post,
  actions = { context: "review" },
  last,
  nestedReplies,
  children,
  ...row
}: Pick<
  ThreadRowProps,
  "size" | "status" | "location" | "nestedReplies" | "children"
> & {
  post: StoryPost;
  actions?: Pick<ThreadActionsProps, "context" | "shares" | "replies">;
  /** Set for an inline comment nested under its review. */
  last?: boolean;
}) {
  const content = children ?? (post.body && <p>{post.body}</p>);
  const props = { ...row, author: post.author, timestamp: post.timestamp };
  return (
    <ShareableReply post={post} actions={actions}>
      {(buttons) =>
        last === undefined ? (
          <ThreadRow {...props} actions={buttons} nestedReplies={nestedReplies}>
            {content}
          </ThreadRow>
        ) : (
          <NestedReply {...props} actions={buttons} last={last}>
            {content}
          </NestedReply>
        )
      }
    </ShareableReply>
  );
}

function reviewPost(author: StoryPost["author"], body: string): StoryPost {
  return {
    author,
    body,
    timestamp: "1 day ago",
    location: pullRequestOriginal.location,
  };
}

/** Comments & Activities: activities, reviews, and review comments in order. */
function timeline(size: ThreadSize) {
  return [
    // Consecutive activity rows share one list item, so no separator goes between them.
    <div key="opened">
      <ActivityRow
        size={size}
        kind="draft-opened"
        actor={jinsu}
        timestamp="1 week ago"
      >
        Draft opened with 1 commit
      </ActivityRow>
      <ActivityRow
        size={size}
        kind="commit"
        actor={jinsu}
        timestamp="2 days ago"
      >
        fix: example commit message
      </ActivityRow>
    </div>,
    <CommentRow
      key="changes-requested"
      size={size}
      post={reviewPost(anna, "Few comments that need to be fixed.")}
      status="changes-requested"
      nestedReplies={paymentCommentsOnBothSides.map(
        ({ side, lineNumber, metadata }, index) => (
          <CommentRow
            key={`${side}-${lineNumber}`}
            size={size}
            last={index === paymentCommentsOnBothSides.length - 1}
            post={reviewPost(anna, metadata)}
            status="outdated"
          >
            <p>(Code block and apply suggestion will be here)</p>
            <p>{metadata}</p>
          </CommentRow>
        ),
      )}
    />,
    <ActivityRow
      key="fix"
      size={size}
      kind="commit"
      actor={jinsu}
      timestamp="1 day ago"
    >
      fix: apply review
    </ActivityRow>,
    <CommentRow
      key="anna-approved"
      size={size}
      post={reviewPost(anna, "LGTM 😄")}
      status="approved"
    />,
    <CommentRow
      key="james-approved"
      size={size}
      post={reviewPost(james, "")}
      status="approved"
    />,
  ];
}

function renderFileDiff(
  path: string,
  diffStyle: DiffView,
  lineAnnotations?: DiffLineAnnotation<string>[],
) {
  if (path !== paymentsControllerDiff.newFile.name) {
    return <ControllerDiff path={path} diffStyle={diffStyle} />;
  }
  return (
    <MultiFileDiff
      {...paymentsControllerDiff}
      options={{ ...diffOptions, diffStyle }}
      style={diffThemeStyle}
      lineAnnotations={lineAnnotations}
      renderAnnotation={({ metadata }) => (
        <DiffCommentThread>
          <CommentRow size="compact" post={reviewPost(anna, metadata)} />
        </DiffCommentThread>
      )}
    />
  );
}

/** Summary groups with their changes collapsed, except the first one. */
function renderSummaryGroups(diffStyle: DiffView) {
  return summaryGroups.map((group, groupIndex) => (
    <SummaryGroup
      key={group.title}
      index={groupIndex + 1}
      total={summaryGroups.length}
      title={group.title}
      description={<p>{group.description}</p>}
    >
      {group.changes.map((change) => {
        const file = changedFiles.find(
          (candidate) => candidate.path === change.path,
        );
        if (file === undefined) return null;
        return (
          <DiffFile
            key={file.path}
            file={file}
            lines={change}
            defaultOpen={groupIndex === 0}
            onOpenFile={() => undefined}
          >
            {renderFileDiff(file.path, diffStyle)}
          </DiffFile>
        );
      })}
    </SummaryGroup>
  ));
}

/** Comments & Activities. Figma: Macbook Pro 16 8 (180:8027). */
export const Reference: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab />
    </ReferenceWindow>
  ),
};

const openMore: NonNullable<Story["play"]> = async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole("button", { name: "More" }));
};

export const ShareMenu: Story = { ...Reference, play: openMore };

export const DrawerShareMenu: Story = {
  render: () => (
    <ThreadReferenceWindow floatingTabs={threadFloatingTabs}>
      <IssueChannelTab
        drawer={<PRThreadTab size="floating" frame="drawer" />}
      />
    </ThreadReferenceWindow>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      within(canvas.getByRole("dialog")).getByRole("button", { name: "More" }),
    );
  },
};

export const ReplyShareDialog: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab withComment />
    </ReferenceWindow>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Share, 2 shares" }),
    );
  },
};

/** The author's unpublished PR and its local reply cannot be shared (03 PR-07, 01 T-45). */
export const PrivateShareMenu: Story = {
  render: () => (
    <ReferenceWindow unpublished>
      <PRThreadTab unpublished />
    </ReferenceWindow>
  ),
  play: openMore,
};

const scrollToDiff: NonNullable<Story["play"]> = ({ canvas }) => {
  canvas
    .getByRole("tablist", { name: "Pull request sections" })
    .scrollIntoView({ block: "start", inline: "nearest" });
};

/**
 * Diff section. Figma: Macbook Pro 16 9 (304:8753) shows the tab, and the diff body
 * follows the Pierre references because the frame leaves it empty.
 */
export const DiffTab: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab initialSection="diff" />
    </ReferenceWindow>
  ),
  play: scrollToDiff,
};

const referenceViewport = { viewport: { value: "figma", isRotated: false } };

/** Both sides of the replaced payment failure response have a review comment. */
export const DiffTabSplit: Story = {
  globals: referenceViewport,
  render: () => (
    <ReferenceWindow>
      <PRThreadTab
        initialSection="diff"
        initialView="split"
        lineAnnotations={paymentCommentsOnBothSides}
      />
    </ReferenceWindow>
  ),
  play: scrollToDiff,
};

/** The 710 px PR pane shows Unified while the member's preference is Split. */
export const DiffTabNarrow: Story = {
  globals: referenceViewport,
  render: () => (
    <ThreadReferenceWindow
      tabs={[
        channelTab,
        { ...issueThreadTab, split: pullRequestTab },
        myIssuesTab,
      ]}
      activeTabId={issueThreadTab.id}
      floatingTabs={threadFloatingTabs}
    >
      <IssueThreadTab size="compact" />
      <PRThreadTab
        size="compact"
        initialSection="diff"
        initialView="split"
        lineAnnotations={paymentCommentsOnBothSides}
      />
    </ThreadReferenceWindow>
  ),
  play: scrollToDiff,
};

/** Summary section. The design follows the spec and the Guide of Linear Diffs. */
export const SummaryTab: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab initialSection="summary" />
    </ReferenceWindow>
  ),
};

/** PR thread in a split tab. */
export const Compact: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab size="compact" />
      <PRThreadTab size="compact" initialSection="diff" />
    </ReferenceWindow>
  ),
};

/** Shares section with the thread patterns' shared thread rows, newest first (01 T-43). */
export const SharesTab: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab
        initialSection="shares"
        shares={[
          <CommentRow
            key="dm"
            post={{
              ...retryComment,
              location: "Anna",
              timestamp: "November 19, 2026",
            }}
            location="Anna"
            actions={{ replies: { count: 2, people: [anna, jinsu] } }}
          />,
          <CommentRow
            key="channel"
            post={{
              author: anna,
              location: "Project A > # 논의",
              timestamp: "November 18, 2026",
              body: "",
            }}
            location="Project A > # 논의"
            actions={{ shares: 0 }}
          />,
        ]}
      />
    </ReferenceWindow>
  ),
};

export const SharesInRestrictedConversations: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab initialSection="shares" shareTotal={12} />
    </ReferenceWindow>
  ),
};

/** The pull request hasn't been shared yet. */
export const SharesEmpty: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab initialSection="shares" />
    </ReferenceWindow>
  ),
};

/** Project files mentioned in this pull request and its replies (PT-01, FN-09). */
export const FilesTab: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab initialSection="files" />
    </ReferenceWindow>
  ),
  play: ({ canvas }) => {
    canvas
      .getByRole("region", { name: "Related files" })
      .scrollIntoView({ block: "nearest" });
  },
};

export const FilesEmpty: Story = {
  render: () => (
    <ReferenceWindow>
      <PRThreadTab initialSection="files" relatedFiles={[]} />
    </ReferenceWindow>
  ),
  play: ({ canvas }) => {
    canvas.getByText("No related files").scrollIntoView({ block: "nearest" });
  },
};
