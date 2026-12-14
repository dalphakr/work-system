/// <reference types="vite/client" />
// Example values from the vault's docs/디자인/예시 데이터.md and the Figma Composer variants.
import {
  calendarPlugin,
  crmPlugin,
  finderTagsPlugin,
  slidesPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import type { ScreenContext } from "@work-system/ui/patterns/plugin/screen-context-chips";
import type { CSSProperties } from "react";
import type { ComposerSharedThread } from "./composer";
import type { ComposerChange } from "./composer-changes";
import type { ComposerAIModel, ComposerCurrentIssue } from "./composer-context";
import sampleAvatarUrl from "./sample-avatar.svg";

export const channelPlaceholder = "Message Project A > # 잡담";
export const replyPlaceholder = "Reply...";
export const sampleInputText =
  "Please review the latest changes when you have a moment.";

/** CRM's Thread screen beside the thread, with 한빛 picked (v0.1 07, 완료 조건 12). */
export const crmScreenContext: ScreenContext = {
  id: "crm-hanbit",
  plugin: crmPlugin,
  text: "한빛 · Active · Owner Jinsu Choi · 3 open deals",
};

/** Four plugin views open in the main tab and its Drawer tabs, more than a narrow composer fits. */
export const screenContexts: ScreenContext[] = [
  crmScreenContext,
  { id: "calendar", plugin: calendarPlugin, text: "Renewal kickoff, Dec 2" },
  { id: "slides", plugin: slidesPlugin },
  { id: "finder-tags", plugin: finderTagsPlugin, text: "3 files tagged 한빛" },
];

/** The message CRM's Thread screen puts in the composer with `ui/message` (v0.1 07, AG-06). */
export const crmDraft =
  "Summarize where the 한빛 renewal stands and suggest the next step.";

const option = (label: string) => ({ value: label, label });

// The Figma example path is `ChatGPT > Claude Opus 5.5 > Extra High`.
export const claudeOpus: ComposerAIModel = {
  harness: {
    value: "ChatGPT",
    options: [option("ChatGPT"), option("Claude Code")],
  },
  model: {
    value: "Claude Opus 5.5",
    options: [
      option("Claude Opus 5.5"),
      option("Claude Sonnet 5.5"),
      // A model turned off in Models stays in the menu, turned off.
      { ...option("Claude Haiku 4.5"), disabled: true },
    ],
  },
  reasoningEffort: {
    value: "Extra High",
    options: [
      option("Low"),
      option("Medium"),
      option("High"),
      option("Extra High"),
    ],
  },
  onManageAgents: () => {},
};

export const sharedThread: ComposerSharedThread = {
  author: { name: "Anna", imageUrl: sampleAvatarUrl },
  location: "# 논의",
  postedAt: "January 9, 2024",
  body: [
    "Client requested dashboard redesign with focus on mobile responsiveness.",
    "1. New analytics widgets for daily/weekly metrics",
    "2. Simplified navigation menu",
    "3. Dark mode support",
  ].join("\n"),
};

export const currentIssue: ComposerCurrentIssue = {
  id: "PRA-001",
  prStage: "draft",
};

/** Local changes for PRA-004, which has no pull request yet. */
export const analyticsChanges: ComposerChange[] = [
  {
    path: "apps/web/src/analytics/daily-metrics-widget.tsx",
    additions: 86,
    deletions: 0,
    status: "added",
  },
  {
    path: "apps/web/src/analytics/weekly-metrics-widget.tsx",
    additions: 92,
    deletions: 0,
    status: "added",
  },
  {
    path: "apps/web/src/analytics/widget-grid.tsx",
    additions: 14,
    deletions: 6,
    status: "modified",
  },
  {
    path: "apps/web/src/analytics/legacy-metrics-card.tsx",
    additions: 0,
    deletions: 58,
    status: "deleted",
  },
  {
    path: "docs/analytics.md",
    additions: 12,
    deletions: 2,
    status: "modified",
  },
];

/** More than the five rows the list shows before it scrolls. */
export const manyAnalyticsChanges: ComposerChange[] = [
  ...analyticsChanges,
  {
    path: "apps/web/src/analytics/use-metrics.ts",
    additions: 41,
    deletions: 0,
    status: "added",
  },
  {
    path: "apps/server/src/modules/analytics/metrics.ts",
    additions: 27,
    deletions: 9,
    status: "modified",
  },
  {
    path: "apps/web/src/styles/analytics.css",
    additions: 18,
    deletions: 4,
    status: "modified",
  },
];

/** Fixes after review on PRA-001, whose draft pull request is open. */
export const dashboardChanges: ComposerChange[] = [
  {
    path: "apps/web/src/dashboard/summary-card.tsx",
    additions: 9,
    deletions: 4,
    status: "modified",
  },
  {
    path: "apps/web/src/dashboard/mobile-layout.tsx",
    additions: 3,
    deletions: 1,
    status: "modified",
  },
];

/** A description the shared model drafted for PRA-004 (v0.1 03, PR-05). */
export const analyticsDescription = [
  "Adds daily and weekly metrics widgets to the analytics page.",
  "",
  "- DailyMetricsWidget and WeeklyMetricsWidget read from useMetrics",
  "- The widget grid places them above the charts",
  "- Removes the legacy metrics card",
].join("\n");

// Figma frames and component sets are compared at their own size, so stories place
// variants at the same coordinates as the Figma canvas.
export function at(left: number, top: number, width?: number): CSSProperties {
  return { position: "absolute", left, top, width };
}
