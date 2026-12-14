import { useQueries } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  type HomeDataPull,
  issueCommands,
  latestReviewResults,
  type PullRequest,
  projectCommands,
  pullCommands,
  pullState,
  reviewDetails,
  reviewerGroup,
  submittedPeople,
} from "@work-system/protocol/projects";
import {
  formatExactDateTime,
  relativeTime,
  shortRelativeTime,
} from "@work-system/ui/lib/date-time";
import type {} from "@work-system/ui/patterns/pr/pr-types";
import type {
  PullRequestGroupKind,
  PullRequestRowData,
} from "@work-system/ui/patterns/pr/pull-request-row";
import {
  PullRequestContextMenuContent,
  ReviewsScreen,
  type ReviewsScreenContent,
  type ReviewsSection,
} from "@work-system/ui/screens/pr/reviews-screen";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { GitPullRequestIcon } from "lucide-react";
import { useState } from "react";
import { CommandError, refusedInput } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { locationUrl } from "../../location-link";
import { statesAfterDataLines } from "../conversations/issue-pr-reply";
import { projectKey, useData } from "./data";
import { dataStatusBlock } from "./data-apply";
import { dataOnlyStatusQuery } from "./device-pull-detail";
import { projectAuthor } from "./github-author";
import { pullDataQuery } from "./pull-data";
import { requestedPeople } from "./requested-reviewers";

export {
  latestReviewResults,
  pullState,
  submittedPeople,
} from "@work-system/protocol/projects";

const order: PullRequestGroupKind[] = [
  "review-requested",
  "reviewed",
  "ready-to-merge",
  "changes-requested",
  "waiting-for-review",
  "draft",
  "merged",
  "closed",
];
function useHomeReviews(p: ScreenProps, section: "toReview" | "created") {
  const list = useData(p, pullCommands.list, {
    section,
    includeHomeReviews: true,
  });
  const error = list.error;
  const legacy =
    error instanceof CommandError &&
    error.code === "invalid_input" &&
    refusedInput(error).includes('"includeHomeReviews"');
  const fallback = useData(p, pullCommands.list, { section }, legacy);
  return legacy ? fallback : list;
}

const isOpen = (pr: PullRequest) =>
  pr.state === "open" || pr.state === "draft" || pr.state === "files_merged";

export function Reviews(p: ScreenProps) {
  const [section, setSection] = useState<ReviewsSection>("to-review");
  const toast = useFrameToastManager();
  const requested = useHomeReviews(p, "toReview");
  const created = useHomeReviews(p, "created");
  const requestedPulls = requested.data?.pulls ?? [];
  const hasDataRequest = (pr: PullRequest) =>
    !!pr.requestedMemberIds?.includes(p.session.member.id);
  const needsLegacyLogin = requestedPulls.some(
    (pr) =>
      pr.viewerGitHubReviewRequested === undefined &&
      pr.reviewers.length > 0 &&
      !hasDataRequest(pr),
  );
  const github = useData(p, githubCommands.status, {}, needsLegacyLogin);
  const roster = useData(p, accountCommands.listMembers, {
    includeDeactivated: true,
  });
  const isRequested = (pr: PullRequest) =>
    hasDataRequest(pr) ||
    (pr.viewerGitHubReviewRequested ??
      (!!github.data?.login &&
        pr.reviewers.some(
          (login) => login.toLowerCase() === github.data?.login?.toLowerCase(),
        )));
  const recent = Date.now() - 14 * 86400000;
  const home = (section === "to-review" ? requested : created).data
    ?.homeReviews;
  const dataPulls = home?.dataPulls ?? [];
  const pulls =
    section === "to-review"
      ? requestedPulls
      : (created.data?.pulls ?? []).filter(
          (pr) => isOpen(pr) || Date.parse(pr.updatedAt) >= recent,
        );
  const details = useQueries({
    queries: pulls.map((pr) => ({
      queryKey: [
        ...projectKey(p),
        "review-list-detail",
        pr.threadId,
        pr.issueId,
      ],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const [issue, timeline] = await Promise.all([
          p.command(issueCommands.get, { threadId: pr.issueId }, signal),
          p.command(reviewDetails.timeline, { pullId: pr.threadId }, signal),
        ]);
        return { issue, timeline };
      },
      retry: false,
    })),
  });
  // A pull request with data changes shows the data lines of 08 DR-12
  // (conflicts with the original data, then a missing counted approval) from
  // the same check and cache as its header and Issue reply row (03 PT-08).
  const dataSummaries = useQueries({
    queries: pulls.map((pr) => ({
      ...pullDataQuery(p, pr.threadId, pr.dataVersion, true),
      enabled: pr.state === "open" && !!pr.dataVersion,
    })),
  });
  const dataPullChecks = useQueries({
    queries: dataPulls.map((pr) => ({
      ...dataOnlyStatusQuery(p, pr.threadId),
      enabled: !!pr.dataVersion && statesAfterDataLines.has(pr.state),
    })),
  });
  const projectIds =
    section === "created" ? [...new Set(pulls.map((pr) => pr.projectId))] : [];
  const projects = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: [...projectKey(p), projectCommands.get.name, { projectId }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(projectCommands.get, { projectId }, signal),
      retry: false,
    })),
  });
  const queries = [
    requested,
    created,
    ...(needsLegacyLogin ? [github] : []),
    roster,
    ...projects,
    ...details,
  ];
  let content: ReviewsScreenContent;
  if (queries.some((query) => query.isError))
    content = {
      state: "error",
      onRetry: () => {
        for (const query of queries) if (query.isError) void query.refetch();
      },
    };
  else if (
    queries.some((query) => query.isPending) ||
    [...dataSummaries, ...dataPullChecks].some((query) => query.isLoading)
  )
    content = { state: "loading" };
  else {
    const groups = new Map<
      PullRequestGroupKind,
      { row: PullRequestRowData; at: number }[]
    >();
    const person = (id: string) => {
      const member = roster.data?.members.find((m) => m.id === id);
      return {
        name: member?.name ?? id,
        avatarSrc: member?.avatar ?? undefined,
      };
    };
    for (const [i, pr] of pulls.entries()) {
      const detail = details[i]?.data;
      if (!detail) continue;
      const decisions = latestReviewResults(detail.timeline.reviews);
      const state = pullState(
        pr,
        decisions,
        dataStatusBlock(dataSummaries[i]?.data, pr.dataVersion),
      );
      const kind: PullRequestGroupKind =
        section === "to-review"
          ? isRequested(pr)
            ? "review-requested"
            : "reviewed"
          : state === "draft" ||
              state === "closed" ||
              state === "merged" ||
              state === "changes-requested" ||
              state === "ready-to-merge"
            ? state
            : "waiting-for-review";
      const at = [
        ...detail.timeline.reviews,
        ...detail.timeline.activities,
      ].reduce(
        (time, event) => Math.max(time, Date.parse(event.createdAt)),
        Math.max(
          Date.parse(pr.updatedAt),
          Date.parse(home?.commentActivity[pr.threadId] ?? pr.updatedAt),
        ),
      );
      const projectMembers =
        projects[projectIds.indexOf(pr.projectId)]?.data?.members ?? [];
      const reviewers = reviewerGroup(
        submittedPeople(detail.timeline.reviews, person),
        detail.timeline.reviews,
        requestedPeople(pr, projectMembers, person),
      );
      const row: PullRequestRowData = {
        id: pr.threadId,
        issueId: detail.issue.identifier,
        title: detail.issue.title,
        state,
        additions: pr.additions,
        deletions: pr.deletions,
        lastActivity: relativeTime(new Date(at)),
        compactActivity: shortRelativeTime(new Date(at)),
        lastActivityTitle: formatExactDateTime(new Date(at)),
        author: section === "to-review" ? projectAuthor(pr, person) : undefined,
        reviewers: section === "created" ? reviewers : undefined,
      };
      const group = groups.get(kind) ?? [];
      group.push({ row, at });
      groups.set(kind, group);
    }
    for (const [i, listed] of dataPulls.entries()) {
      const block = dataStatusBlock(
        dataPullChecks[i]?.data,
        listed.dataVersion,
      );
      let state: HomeDataPull["state"] = listed.state;
      if (block && statesAfterDataLines.has(state))
        state = block === "conflicts" ? "data-conflicts" : "review-required";
      const pr = { ...listed, state };
      const at = Date.parse(pr.activityAt);
      const kind: PullRequestGroupKind =
        section === "to-review"
          ? pr.requested
            ? "review-requested"
            : "reviewed"
          : pr.state === "ready-for-review"
            ? "waiting-for-review"
            : pr.state === "draft" ||
                pr.state === "merged" ||
                pr.state === "closed" ||
                pr.state === "changes-requested" ||
                pr.state === "ready-to-merge"
              ? pr.state
              : "waiting-for-review";
      const group = groups.get(kind) ?? [];
      group.push({
        at,
        row: {
          id: pr.threadId,
          issueId: pr.issueIdentifier,
          title: pr.issueTitle,
          state: pr.state,
          lastActivity: relativeTime(new Date(at)),
          compactActivity: shortRelativeTime(new Date(at)),
          lastActivityTitle: formatExactDateTime(new Date(at)),
          author:
            section === "to-review" && pr.authorId
              ? person(pr.authorId)
              : undefined,
          reviewers: section === "created" ? pr.reviewers : undefined,
        },
      });
      groups.set(kind, group);
    }
    content = {
      state: "ready",
      counts: {
        "to-review":
          (requested.data?.pulls.filter(isRequested).length ?? 0) +
          (requested.data?.homeReviews?.dataPulls.filter((pr) => pr.requested)
            .length ?? 0),
        created:
          (created.data?.pulls.filter(isOpen).length ?? 0) +
          (created.data?.homeReviews?.dataPulls.filter(
            (pr) => pr.state !== "closed" && pr.state !== "merged",
          ).length ?? 0),
      },
      groups: order.map((kind) => ({
        kind,
        pullRequests: (groups.get(kind) ?? [])
          .sort((a, b) => b.at - a.at)
          .map((r) => r.row),
      })),
    };
  }
  const location = (row: PullRequestRowData) => ({
    kind: "pull-request",
    id: row.id,
    title: row.title,
  });
  return (
    <ReviewsScreen
      size={
        p.placement === "floating"
          ? "floating"
          : p.placement === "split" || p.placement === "drawer"
            ? "compact"
            : "standard"
      }
      header={
        p.placement !== "floating" && (
          <TabHeader
            layout={p.placement === "drawer" ? "drawer" : "wide"}
            path={[]}
            current={{ label: "Reviews", icon: <GitPullRequestIcon /> }}
          />
        )
      }
      section={section}
      onSectionChange={setSection}
      content={content}
      getHref={(row) => locationUrl(location(row)).href}
      onOpen={(row, event) => {
        if (
          event.defaultPrevented ||
          (event.button !== 0 && event.button !== 1)
        )
          return;
        // The shareable href uses the server address, which is outside the
        // local desktop gateway. Consume the gesture before the bridge sees it.
        event.preventDefault();
        p.navigate(location(row), {
          target:
            event.button === 1 || event.metaKey || event.ctrlKey
              ? "background"
              : "split",
        });
      }}
      renderContextMenu={(row) => (
        <PullRequestContextMenuContent
          showOpenInDrawer={p.placement !== "drawer"}
          showOpenInGitHub={pulls.some((pr) => pr.threadId === row.id)}
          onAction={(action) => {
            const pr = pulls.find((item) => item.threadId === row.id);
            const issueId =
              pr?.issueId ??
              dataPulls.find((item) => item.threadId === row.id)?.issueId;
            if (action === "open-in-github") {
              if (pr) window.open(pr.url, "_blank", "noopener,noreferrer");
            } else if (action === "open-issue") {
              if (issueId) p.navigate({ kind: "issue", id: issueId });
            } else if (action === "copy-link")
              void copyText(locationUrl(location(row)).href).catch(() =>
                toast?.add({ type: "error", title: "Couldn't copy link." }),
              );
            else
              p.navigate(location(row), {
                target: (
                  {
                    open: "split",
                    "open-new-tab": "new-tab",
                    "open-split": "split",
                    "open-floating": "floating",
                    "open-drawer": "drawer",
                  } as const
                )[action],
              });
          }}
        />
      )}
    />
  );
}
