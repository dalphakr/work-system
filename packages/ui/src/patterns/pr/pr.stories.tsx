import { PatchDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import {
  formatExactDateTime,
  formatPostDate,
} from "@work-system/ui/lib/date-time";
import { cn } from "@work-system/ui/lib/utils";
import { ProfilePopoverContent } from "@work-system/ui/patterns/member/profile-popover";
import { ReplyList } from "@work-system/ui/patterns/thread/reply-list";
import {
  anna,
  james,
  jinsu,
  mina,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import {
  type ThreadPerson,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { jinsu as jinsuMember } from "@work-system/ui/screens/members/members.fixtures";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { ActivityRow } from "./activity-row";
import { ChangedFiles } from "./changed-files";
import { DiffFile, DiffSection, diffOptions, diffThemeStyle } from "./diff";
import {
  MergeButton,
  MergeConfirmDialogContent,
  MergeFailure,
} from "./merge-button";
import {
  ControllerDiff,
  changedFiles,
  commentedReviewers,
  PaymentsPullRequestBody,
  postReviewers,
  replyReviewers,
  reviewerCandidates,
  sectionCounts,
  summaryGroups,
} from "./pr.fixtures";
import { PRPost } from "./pr-post";
import { PRReply } from "./pr-reply";
import type { ChangedFile, PullRequestState } from "./pr-types";
import { PullRequestGroup, PullRequestRow } from "./pull-request-row";
import { ReviewSummary } from "./review-summary";
import {
  type ReviewerCandidate,
  ReviewerPopoverContent,
} from "./reviewer-popover";
import { SummaryGroup, SummarySection } from "./summary";

const meta = {
  title: "Patterns/PR",
  component: PRPost,
  parameters: { layout: "fullscreen" },
  args: {
    author: jinsu,
    timestamp: "January 9, 2024",
    state: "ready-to-merge",
    reviewers: postReviewers,
    files: changedFiles,
    section: "comments",
    sectionCounts,
    children: null,
  },
} satisfies Meta<typeof PRPost>;

export default meta;
type Story = StoryObj<typeof meta>;

const openedAt = new Date(2024, 0, 9, 15, 42);
const postTime = {
  timestamp: formatPostDate(openedAt),
  timestampTitle: formatExactDateTime(openedAt),
};

/** Root post of a PR thread. Figma: PR Post (180:8136). The reviewers open the reviewer popover. */
export const Post: Story = {
  args: postTime,
  render: (args) => (
    <div className="w-356 py-4">
      <PRPost
        {...args}
        mergeButton={<MergeButton method="squash" />}
        reviewerPicker={
          <ReviewerPopoverContent candidates={reviewerCandidates} />
        }
      >
        <PaymentsPullRequestBody />
      </PRPost>
    </div>
  ),
};

export const FullSectionNamesAndCounts: Story = {
  args: {
    ...postTime,
    section: "diff",
    sectionCounts: {
      comments: 123,
      summary: 45,
      diff: 234,
      shares: 56,
      files: 345,
    },
  },
  render: (args) => (
    <div className="w-120 max-w-full py-4">
      <PRPost {...args} />
    </div>
  ),
};

/** A tab about 400px wide (window 710 with the sidebar open): the merge button wraps below the status instead of being cut off. */
export const PostNarrowTab: Story = {
  args: postTime,
  render: (args) => (
    <div className="w-100 py-4">
      <PRPost
        {...args}
        state="review-required"
        mergeButton={<MergeButton method="squash" />}
        reviewerPicker={
          <ReviewerPopoverContent candidates={reviewerCandidates} />
        }
      >
        <PaymentsPullRequestBody />
      </PRPost>
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const post = canvasElement.querySelector("[data-slot=pr-post]");
    const menu = canvas.getByRole("button", { name: "Choose merge method" });
    await expect(post).not.toBeNull();
    await expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(
      post?.getBoundingClientRect().right ?? 0,
    );
  },
};

export const RepositoryAccessUnavailable: Story = {
  name: "Repository access unavailable",
  args: {
    ...postTime,
    repositoryAccessNotice: {
      repository: "teamname/project-a",
      onOpenWorkspaceSettings: fn(),
    },
    mergeButton: (
      <MergeButton
        method="squash"
        disabledReason="GitHub can't access teamname/project-a"
      />
    ),
    children: <PaymentsPullRequestBody />,
  },
  play: async ({ args, canvas, userEvent }) => {
    const notice = within(canvas.getByRole("alert"));
    await expect(
      notice.getByText("GitHub can't access teamname/project-a"),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Squash and merge" }),
    ).toBeDisabled();
    await expect(
      canvas.getByRole("button", { name: "Choose merge method" }),
    ).toBeDisabled();
    await userEvent.click(
      notice.getByRole("button", { name: "Open workspace settings" }),
    );
    await expect(
      args.repositoryAccessNotice?.onOpenWorkspaceSettings,
    ).toHaveBeenCalledOnce();
  },
};

/** SY-04/07. The PR header and its Reviews row receive the same author. */
const authorSurfaces: Story = {
  render: (args) => (
    <div className="flex flex-col gap-6 py-4">
      <PRPost {...args}>
        <PaymentsPullRequestBody />
      </PRPost>
      <PRReply
        author={args.author}
        size={args.size}
        {...postTime}
        state="ready-for-review"
        reviewers={replyReviewers}
      >
        <PaymentsPullRequestBody />
      </PRReply>
      <div className="px-6">
        <PullRequestGroup kind="review-requested" count={1}>
          <PullRequestRow
            size={args.size}
            pullRequest={{
              id: "pr-pra-011",
              issueId: "PRA-011",
              title: "Show retry status in the payments dashboard",
              state: "ready-for-review",
              author: args.author,
              additions: 48,
              deletions: 12,
              lastActivity: "2h",
            }}
          />
        </PullRequestGroup>
      </div>
    </div>
  ),
  play: async ({ args, canvas, canvasElement }) => {
    const group = within(
      canvas.getByRole("region", { name: "Review requested" }),
    );
    const row = within(group.getByRole("listitem"));
    if (args.author.isGitHub) {
      await expect(canvas.getAllByText("GitHub")).toHaveLength(3);
      await expect(canvas.getAllByText(args.author.name)).toHaveLength(3);
      await expect(row.getByText("GitHub")).toBeVisible();
    } else {
      await expect(canvas.queryByText("GitHub")).not.toBeInTheDocument();
      await expect(canvas.getAllByText(args.author.name)).toHaveLength(2);
    }
    await expect(
      row.getByRole("img", { name: args.author.name }),
    ).toBeVisible();
    await expect(
      canvasElement.querySelector(
        '[data-slot="pr-post-header"] [data-slot="avatar"]',
      ),
    ).toBeVisible();
  },
};

export const UnlinkedGitHubAuthor: Story = {
  ...authorSurfaces,
  args: { author: { ...jinsu, name: "jinsu-choi", isGitHub: true } },
};

export const LinkedGitHubAuthor: Story = {
  ...authorSurfaces,
  args: { author: jinsu },
};

const dot: ThreadPerson = {
  name: "Dot",
  cloudAgent: { service: "ChatGPT Dot", connectedBy: "Jinsu Choi" },
};

/**
 * A cloud agent as an actor outside its post's author line (P-249): the author of a PR reply,
 * a reviewer, the actor of an activity, and the author on a Reviews row. Names show the alias
 * with the Agent Badge, avatars the cloud icon, and plain-text names "{alias} (Agent)".
 * Its review does not count toward merging (P-260): the reviewer has no dot and the
 * review badge is outline with the reason in its Tooltip, next to a member's approval.
 */
export const CloudAgentActors: Story = {
  render: (args) => (
    <div className="flex w-full max-w-356 flex-col gap-6 py-4">
      <PRReply
        author={dot}
        size={args.size}
        {...postTime}
        state="ready-for-review"
        reviewers={[...replyReviewers, { ...dot, review: "approved" }]}
      >
        <PaymentsPullRequestBody />
      </PRReply>
      <ReplyList>
        <ThreadRow
          size={args.size}
          author={anna}
          timestamp="1 day ago"
          status="approved"
        >
          <p>LGTM 😄</p>
        </ThreadRow>
        <ThreadRow
          size={args.size}
          author={dot}
          timestamp="1 day ago"
          status="changes-requested"
        >
          <p>The retry loop has no upper bound on the total wait time.</p>
        </ThreadRow>
      </ReplyList>
      <ActivityRow kind="draft-opened" actor={dot} timestamp="1 week ago">
        Draft opened with 1 commit
      </ActivityRow>
      <div className="px-6">
        <PullRequestGroup kind="review-requested" count={1}>
          <PullRequestRow
            size={args.size}
            pullRequest={{
              id: "pr-pra-011",
              issueId: "PRA-011",
              title: "Show retry status in the payments dashboard",
              state: "ready-for-review",
              author: dot,
              additions: 48,
              deletions: 12,
              lastActivity: "2h",
            }}
          />
        </PullRequestGroup>
      </div>
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Agent")).toHaveLength(3);
    await expect(
      canvas.getByRole("img", {
        name: "Dot (Agent): Approved. Agent reviews don't count toward merging.",
      }),
    ).toBeVisible();
    await expect(
      canvas
        .getByText("Changes requested")
        .closest("[data-slot=thread-status]"),
    ).toHaveAccessibleDescription("Agent reviews don't count toward merging.");
  },
};

/** PR reply in the reply list of an Issue thread. Figma: 180:7881. */
export const Reply: Story = {
  render: () => (
    <div className="w-356">
      <PRReply
        author={jinsu}
        {...postTime}
        state="ready-to-merge"
        reviewers={replyReviewers}
      >
        <PaymentsPullRequestBody />
      </PRReply>
    </div>
  ),
};

const states: PullRequestState[] = [
  "merged",
  "closed",
  "merging",
  "draft",
  "conflicts",
  "changes-requested",
  "checks-failing",
  "checks-running",
  "review-required",
  "blocked",
  "ready-to-merge",
  "ready-for-review",
];

/** Every PT-02 status with the reviewers, and the reply size. */
export const ReviewSummaries: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-4 p-6">
      {states.map((state) => (
        <ReviewSummary key={state} state={state} reviewers={postReviewers} />
      ))}
      <ReviewSummary
        state="ready-to-merge"
        reviewers={replyReviewers}
        size="sm"
      />
      <ReviewSummary state="ready-for-review" reviewers={commentedReviewers} />
      <ReviewSummary
        state="ready-for-review"
        reviewers={[]}
        reviewerPicker={<ReviewerPopoverContent candidates={[]} />}
      />
    </div>
  ),
};

/**
 * Header buttons by state: the merge button when GitHub allows the merge, while
 * merging, and disabled with the PT-02 status in a Tooltip. A draft shows Ready
 * for review and a closed pull request Reopen pull request. Merged ones have none.
 */
export const HeaderButtons: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-4 p-6">
      <ReviewSummary
        state="ready-to-merge"
        reviewers={postReviewers}
        mergeButton={<MergeButton method="squash" />}
      />
      <ReviewSummary
        state="merging"
        reviewers={postReviewers}
        mergeButton={<MergeButton method="squash" pending />}
      />
      <ReviewSummary
        state="conflicts"
        reviewers={postReviewers}
        mergeButton={
          <MergeButton method="squash" disabledReason="Conflicts with main" />
        }
      />
      <ReviewSummary
        state="changes-requested"
        reviewers={replyReviewers}
        mergeButton={
          <MergeButton method="rebase" methods={["merge", "rebase"]} />
        }
      />
      <ReviewSummary
        state="draft"
        reviewers={postReviewers}
        mergeButton={<Button variant="outline">Ready for review</Button>}
      />
      <ReviewSummary
        state="closed"
        reviewers={postReviewers}
        mergeButton={<Button variant="outline">Reopen pull request</Button>}
      />
      <ReviewSummary state="merged" reviewers={postReviewers} />
    </div>
  ),
};

/** MG-06: the merge failed. Only the member who merged sees the reason under the button. */
export const MergeFailed: Story = {
  render: (args) => (
    <div className="w-356 py-4">
      <PRPost
        {...args}
        mergeButton={<MergeButton method="squash" />}
        mergeFailure={<MergeFailure reason="Conflicts with main" />}
      >
        <PaymentsPullRequestBody />
      </PRPost>
    </div>
  ),
};

/** MG-02: merging while a change request is still valid. */
export const MergeConfirmation: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <MergeConfirmDialogContent requesters={["Anna"]} method="squash" />
    </AlertDialog>
  ),
};

/** Reviewer popover: requested members are checked, and members who reviewed can be asked again. */
export const ReviewerPopover: Story = {
  render: () => (
    <div className="flex justify-end p-6">
      <Popover defaultOpen>
        <PopoverTrigger>Reviewers</PopoverTrigger>
        <ReviewerPopoverContent candidates={reviewerCandidates} />
      </Popover>
    </div>
  ),
};

/** Reviewer popover while the members load: Skeleton rows in place of the list. */
export const ReviewerPopoverLoading: Story = {
  render: () => (
    <div className="flex justify-end p-6">
      <Popover defaultOpen>
        <PopoverTrigger>Reviewers</PopoverTrigger>
        <ReviewerPopoverContent candidates={[]} loadState="loading" />
      </Popover>
    </div>
  ),
};

/** Reviewer popover after the members failed to load. */
export const ReviewerPopoverLoadFailed: Story = {
  render: () => (
    <div className="flex justify-end p-6">
      <Popover defaultOpen>
        <PopoverTrigger>Reviewers</PopoverTrigger>
        <ReviewerPopoverContent
          candidates={[]}
          loadState="error"
          onRetry={() => undefined}
        />
      </Popover>
    </div>
  ),
};

/** A data pull request with no one else who can review (08 DR, 03 리뷰어 Popover). */
export const ReviewerPopoverDataNoReviewers: Story = {
  render: () => (
    <div className="flex justify-end p-6">
      <Popover defaultOpen>
        <PopoverTrigger>Reviewers</PopoverTrigger>
        <ReviewerPopoverContent
          candidates={[]}
          emptyMessage="No one else in this project can review"
        />
      </Popover>
    </div>
  ),
};

const submittedReviews = [
  { id: "member-anna", ...anna, review: "commented" },
  { id: "member-james", ...james, review: "approved" },
  { id: "member-mina", ...mina, review: "changes-requested" },
] satisfies Omit<ReviewerCandidate, "requested">[];

export const CommentOnlyReviewer: Story = {
  render: function Example() {
    const [requested, setRequested] = useState<Record<string, boolean>>({});
    const candidates = submittedReviews.map((member) => ({
      ...member,
      requested: requested[member.id] ?? false,
    }));
    return (
      <div className="flex justify-end p-6">
        <ReviewSummary
          state="changes-requested"
          reviewers={candidates.map((member) => ({
            ...member,
            review: member.requested ? "pending" : member.review,
          }))}
          reviewerPicker={
            <ReviewerPopoverContent
              candidates={candidates}
              onToggleReviewer={(id) =>
                setRequested((prev) => ({ ...prev, [id]: !prev[id] }))
              }
              onRequestAgain={(id) =>
                setRequested((prev) => ({ ...prev, [id]: true }))
              }
            />
          }
        />
      </div>
    );
  },
};

export const CommentReviewerRequestedAgain: Story = {
  ...CommentOnlyReviewer,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const dot = (name: string) =>
      canvas
        .getByRole("img", { name })
        .querySelector('[data-slot="avatar-badge"]');
    await expect(
      canvas.getByRole("img", { name: "Anna: Commented" }),
    ).toHaveAccessibleDescription("Anna: Commented");
    await expect(dot("Anna: Commented")).toBeNull();

    await userEvent.click(canvas.getByRole("button"));
    const page = within(canvasElement.ownerDocument.body);
    const annaRow = await page.findByRole("option", { name: /Anna/ });
    await expect(annaRow).toHaveAttribute("data-checked", "false");
    const row = within(annaRow);
    await waitFor(() => expect(row.getByText("Commented")).toBeVisible());
    await userEvent.click(
      row.getByRole("button", { name: "Request again from Anna" }),
    );
    await expect(annaRow).toHaveAttribute("data-checked", "true");
    await expect(row.getByText("Commented")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect(dot("Anna: Review requested")).toHaveClass(
      "bg-(--badge-amber)",
    );
    await expect(dot("James: Approved")).toHaveClass("bg-success");
    await expect(dot("Mina: Changes requested")).toHaveClass("bg-destructive");
  },
};

/** Reviewer popover when no other project member has connected GitHub. */
export const ReviewerPopoverEmpty: Story = {
  render: () => (
    <div className="flex justify-end p-6">
      <Popover defaultOpen>
        <PopoverTrigger>Reviewers</PopoverTrigger>
        <ReviewerPopoverContent candidates={[]} />
      </Popover>
    </div>
  ),
};

/** Figma: Changed Files (187:12700). */
export const Files: Story = {
  render: () => (
    <div className="w-310.5 p-6">
      <ChangedFiles files={changedFiles} onFileSelect={() => undefined} />
    </div>
  ),
};

const companyFile = {
  path: "거래처/한빛.company",
  additions: 1,
  deletions: 1,
  openIn: { label: "Open in CRM", onSelect: fn<() => void>() },
} satisfies ChangedFile;
const logoFile = {
  path: `${companyFile.path}/logo.png`,
  additions: 0,
  deletions: 0,
};
const profileFile = {
  path: `${companyFile.path}/profile.json`,
  additions: 1,
  deletions: 1,
};
const profilePatch = `--- a/${profileFile.path}
+++ b/${profileFile.path}
@@ -1,5 +1,5 @@
 {
   "name": "한빛",
-  "status": "Lead",
+  "status": "Active",
   "owner": "Jinsu"
 }
`;
const readmePath = "거래처/README.md";
const selectDiffPath = fn<(path: string) => void>();

const openChangedFile = fn<(path: string) => void>();
const copyChangedPath = fn<(path: string) => void>();

export const ChangedFileContextMenu: Story = {
  args: {
    files: [logoFile, profileFile].map((file) => ({
      ...file,
      menu: {
        revision: "0d56d315de9a47c40b7c24939e1ab708c564bbb8",
        onOpenFile: () => openChangedFile(file.path),
        onCopyPath: () => copyChangedPath(file.path),
      },
    })),
    onFileSelect: fn(),
  },
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    copyChangedPath.mockClear();
    const target = canvas.getByRole("button", { name: "profile.json" });
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.pointer({ keys: "[MouseRight]", target });
    const menu = within(
      await page.findByRole("menu", { name: profileFile.path }),
    );
    await userEvent.click(menu.getByRole("menuitem", { name: "Copy path" }));
    await expect(copyChangedPath).toHaveBeenCalledWith(profileFile.path);
    await expect(args.onFileSelect).not.toHaveBeenCalled();
    await userEvent.pointer({ keys: "[MouseRight]", target });
    const openFile = await page.findByRole("menuitem", { name: "Open file" });
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() => expect(openFile).toBeVisible());
  },
};

/** CF-17: open a registered folder at the PR head from the file list or diff header. */
export const OpenInCRM: Story = {
  name: "Open in CRM",
  args: {
    files: [
      { ...companyFile, containedFiles: [logoFile, profileFile] },
      { path: readmePath, additions: 1, deletions: 0 },
    ],
    onFileSelect: selectDiffPath,
    section: "diff",
    sectionCounts: { comments: 0, summary: 0, diff: 2, shares: 0 },
  },
  render: (args) => (
    <>
      <PRPost {...args} />
      <div
        className={cn(
          "flex flex-col gap-4 py-4",
          threadPaddingX[args.size ?? "standard"],
        )}
      >
        {args.files.map((file) => (
          <DiffFile
            key={file.path}
            file={file}
            defaultOpen={false}
            onOpenFile={args.onFileSelect}
          >
            {file.path === companyFile.path ? (
              <>
                <DiffFile
                  file={logoFile}
                  isBinary
                  className="rounded-none border-0"
                />
                <DiffFile file={profileFile} className="rounded-none border-0">
                  <PatchDiff
                    patch={profilePatch}
                    options={diffOptions}
                    style={diffThemeStyle}
                  />
                </DiffFile>
              </>
            ) : null}
          </DiffFile>
        ))}
      </div>
    </>
  ),
  play: async ({ canvas, userEvent }) => {
    companyFile.openIn.onSelect.mockClear();
    selectDiffPath.mockClear();
    const list = within(canvas.getByRole("region", { name: "Files changed" }));
    const diff = within(canvas.getByRole("region", { name: companyFile.path }));
    const toggle = diff.getByRole("button", { name: /^(Collapse|Expand) / });
    const crmAction = { name: companyFile.openIn.label };
    const companyName = { name: "한빛.company" };
    const listPath = list.getByRole("button", companyName);
    const profileRegion = { name: profileFile.path };

    await expect(canvas.getAllByRole("button", crmAction)).toHaveLength(2);
    listPath.focus();
    await userEvent.tab();
    await expect(list.getByRole("button", crmAction)).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(companyFile.openIn.onSelect).toHaveBeenCalledTimes(1);
    await expect(selectDiffPath).not.toHaveBeenCalled();
    await userEvent.click(diff.getByRole("button", crmAction));
    await expect(companyFile.openIn.onSelect).toHaveBeenCalledTimes(2);
    await expect(selectDiffPath).not.toHaveBeenCalled();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(diff.queryByRole("region", profileRegion)).toBeNull();

    const listToggle = list.getByRole("button", {
      name: `Expand ${companyFile.path}`,
    });
    const profileName = { name: "profile.json" };
    await expect(listToggle).toHaveAttribute("aria-expanded", "false");
    await expect(list.queryByRole("button", profileName)).toBeNull();
    await userEvent.click(listToggle);
    await expect(listToggle).toHaveAttribute("aria-expanded", "true");
    await expect(selectDiffPath).not.toHaveBeenCalled();
    await userEvent.click(list.getByRole("button", profileName));
    await expect(selectDiffPath).toHaveBeenCalledWith(profileFile.path);
    await userEvent.click(listToggle);
    await expect(listToggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(listPath);
    await expect(selectDiffPath).toHaveBeenCalledTimes(2);
    await userEvent.click(diff.getByRole("button", companyName));
    await userEvent.click(list.getByRole("button", { name: "README.md" }));
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(await diff.findByRole("region", profileRegion)).toBeVisible();
    const logo = within(diff.getByRole("region", { name: logoFile.path }));
    await expect(logo.getByText("Binary file changed")).toBeVisible();
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(selectDiffPath.mock.calls).toEqual([
      [profileFile.path],
      [companyFile.path],
      [companyFile.path],
      [readmePath],
    ]);
    await expect(companyFile.openIn.onSelect).toHaveBeenCalledTimes(2);
  },
};

/** Figma: Activity Row (200:9980). */
export const Activities: Story = {
  render: () => (
    <div className="w-356">
      <ActivityRow
        kind="draft-opened"
        actor={jinsu}
        timestamp="1 week ago"
        timestampTitle={postTime.timestampTitle}
      >
        Draft opened with 1 commit
      </ActivityRow>
      <ActivityRow kind="commit" actor={anna} timestamp="2 days ago">
        fix: example commit message
      </ActivityRow>
    </div>
  ),
};

/** PT-06 events for a PR opened ready for review and merged through its Issue. */
export const ActivityTimeline: Story = {
  render: () => (
    <div className="max-w-356">
      <ActivityRow kind="opened" actor={jinsu} timestamp="1 week ago">
        Opened with 2 commits
      </ActivityRow>
      <ActivityRow
        kind="converted-to-draft"
        actor={jinsu}
        timestamp="6 days ago"
      >
        Converted to draft
      </ActivityRow>
      <ActivityRow kind="force-pushed" actor={jinsu} timestamp="5 days ago">
        Force-pushed the branch
      </ActivityRow>
      <ActivityRow kind="ready-for-review" actor={jinsu} timestamp="4 days ago">
        Marked as ready for review
      </ActivityRow>
      <ActivityRow
        kind="review-requested"
        actor={jinsu}
        actorProfile={
          <ProfilePopoverContent
            member={{ ...jinsuMember, avatarUrl: jinsu.avatarSrc }}
          />
        }
        timestamp="3 days ago"
      >
        Requested a review from {anna.name}
      </ActivityRow>
      <ActivityRow
        kind="review-request-removed"
        actor={jinsu}
        timestamp="2 days ago"
      >
        Removed the review request for {anna.name}
      </ActivityRow>
      <ActivityRow kind="closed" actor={anna} timestamp="1 day ago">
        Closed
      </ActivityRow>
      <ActivityRow kind="reopened" actor={anna} timestamp="2 hours ago">
        Reopened
      </ActivityRow>
      <ActivityRow kind="merged" actor={anna} timestamp="1 hour ago">
        Merged by changing the issue status
      </ActivityRow>
    </div>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const trigger = canvas.getByRole("button", {
      name: `View profile of ${jinsu.name}`,
    });
    await expect(canvas.getAllByRole("button")).toHaveLength(1);
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    const page = within(canvasElement.ownerDocument.body);
    const email = await page.findByText(jinsuMember.email);
    // The profile card fades in from opacity 0, so wait until it has shown.
    await waitFor(() => expect(email).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

function sharedClientGroup() {
  const group = summaryGroups[1];
  if (group === undefined) {
    return null;
  }
  return (
    <SummaryGroup
      index={2}
      total={summaryGroups.length}
      title={group.title}
      description={<p>{group.description}</p>}
    >
      {changedFiles.slice(1, 4).map((file) => (
        <DiffFile
          key={file.path}
          file={file}
          lines={{ start: 1, end: 3 }}
          defaultOpen={false}
          onOpenFile={() => undefined}
        >
          <ControllerDiff path={file.path} />
        </DiffFile>
      ))}
    </SummaryGroup>
  );
}

/** Summary states: generating, updating for new commits, failed, and a private pull request. */
export const SummaryStates: Story = {
  render: () => (
    <div className="flex w-356 flex-col divide-y">
      <SummarySection state="generating" />
      <SummarySection state="updating">{sharedClientGroup()}</SummarySection>
      <SummarySection state="failed" />
      <SummarySection state="private" />
    </div>
  ),
};

/** Diff states: loading, failed to load, no changes, and new commits pushed. */
export const DiffStates: Story = {
  render: () => (
    <div className="flex w-356 flex-col divide-y">
      <DiffSection state="loading" files={changedFiles} />
      <DiffSection state="error" files={changedFiles} />
      <DiffSection state="empty" files={[]} />
      <DiffSection files={changedFiles.slice(1, 3)} newCommits allCollapsed>
        {changedFiles.slice(1, 3).map((file) => (
          <DiffFile key={file.path} file={file} defaultOpen={false}>
            <ControllerDiff path={file.path} />
          </DiffFile>
        ))}
      </DiffSection>
      <DiffSection files={changedFiles.slice(4, 5)}>
        {changedFiles.slice(4, 5).map((file) => (
          <DiffFile
            key={file.path}
            file={file}
            githubUrl="https://github.com"
          />
        ))}
      </DiffSection>
    </div>
  ),
};

/**
 * A text file too large for GitHub on a device without a local folder: Diff not
 * available, Open in GitHub, and Link local folder (PT-07, D-44).
 */
export const DiffTooLargeWithoutLocalFolder: Story = {
  render: () => (
    <div className="flex w-356 flex-col">
      <DiffSection files={changedFiles.slice(4, 5)}>
        {changedFiles.slice(4, 5).map((file) => (
          <DiffFile
            key={file.path}
            file={file}
            githubUrl="https://github.com"
            onLinkLocalFolder={() => undefined}
          />
        ))}
      </DiffSection>
    </div>
  ),
};
