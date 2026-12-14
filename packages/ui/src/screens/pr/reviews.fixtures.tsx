// Example pull requests of Reviews, from the vault's docs/디자인/예시 데이터.md.
import {
  mina,
  postReviewers,
  replyReviewers,
} from "@work-system/ui/patterns/pr/pr.fixtures";
import { anna, james } from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ReviewsGroupData } from "./reviews-screen";

export const toReviewGroups: ReviewsGroupData[] = [
  {
    kind: "review-requested",
    pullRequests: [
      {
        id: "pr-pra-011",
        issueId: "PRA-011",
        title: "Show retry status in the payments dashboard",
        state: "ready-for-review",
        author: anna,
        additions: 48,
        deletions: 12,
        lastActivity: "2h",
      },
      {
        id: "pr-prb-015",
        issueId: "PRB-015",
        title: "Batch webhook deliveries per endpoint",
        state: "checks-running",
        author: james,
        additions: 130,
        deletions: 40,
        lastActivity: "5h",
      },
    ],
  },
  {
    kind: "reviewed",
    pullRequests: [
      {
        id: "pr-pra-012",
        issueId: "PRA-012",
        title: "Add search to the audit log",
        state: "changes-requested",
        author: anna,
        additions: 96,
        deletions: 31,
        lastActivity: "1d",
      },
    ],
  },
];

export const createdGroups: ReviewsGroupData[] = [
  {
    kind: "ready-to-merge",
    pullRequests: [
      {
        id: "pr-pra-002",
        issueId: "PRA-002",
        title: "Add retries and typed errors to outbound payment calls",
        state: "ready-to-merge",
        reviewers: postReviewers,
        additions: 677,
        deletions: 580,
        lastActivity: "1h",
      },
    ],
  },
  {
    kind: "changes-requested",
    pullRequests: [
      {
        id: "pr-prb-010",
        issueId: "PRB-010",
        title: "Migrate notification settings to the new schema",
        state: "changes-requested",
        reviewers: replyReviewers,
        additions: 210,
        deletions: 95,
        lastActivity: "3h",
      },
    ],
  },
  {
    kind: "waiting-for-review",
    pullRequests: [
      {
        id: "pr-prb-014",
        issueId: "PRB-014",
        title: "Paginate the audit log API",
        state: "ready-for-review",
        reviewers: [{ ...mina, review: "pending" }],
        additions: 88,
        deletions: 20,
        lastActivity: "1d",
      },
    ],
  },
  {
    kind: "draft",
    pullRequests: [
      {
        id: "pr-pra-001",
        issueId: "PRA-001",
        title: "Redesign the client dashboard for mobile",
        state: "draft",
        reviewers: [],
        additions: 340,
        deletions: 120,
        lastActivity: "2d",
      },
    ],
  },
  {
    kind: "merged",
    pullRequests: [
      {
        id: "pr-prb-011",
        issueId: "PRB-011",
        title: "Fix duplicate notifications after reconnect",
        state: "merged",
        reviewers: [{ ...anna, review: "approved" }],
        additions: 25,
        deletions: 9,
        lastActivity: "2d",
      },
    ],
  },
  {
    kind: "closed",
    pullRequests: [
      {
        id: "pr-pra-008",
        issueId: "PRA-008",
        title: "Try a card layout for the analytics page",
        state: "closed",
        reviewers: [{ ...james, review: "commented" }],
        additions: 142,
        deletions: 18,
        lastActivity: "4d",
      },
    ],
  },
];

/** To review counts Review requested, Created counts open pull requests. */
export const reviewsCounts = { "to-review": 2, created: 4 };
