import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { grantCommands } from "@work-system/protocol/projects";
import { JSDOM } from "jsdom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  currentIssueBadge,
  issuePullStage,
} from "../src/features/projects/issue-pull-stage.ts";

const session = {
  workspace: { id: "ws-1", name: "Work" },
  member: { id: "mem-1", name: "Alice", avatar: null, active: true },
};

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
test.after(async () => {
  await vite.close();
});

const { ProjectThreadIssue } = await vite.ssrLoadModule(
  "/src/features/projects/thread-issue.tsx",
);
const { ProjectDetail } = await vite.ssrLoadModule(
  "/src/features/projects/management.tsx",
);
const { ProjectSettingsScreen } = await vite.ssrLoadModule(
  "@work-system/ui/screens/project-settings/project-settings-screen",
);
const { useComposerIssue } = await vite.ssrLoadModule(
  "/src/features/conversations/current-issue.tsx",
);
const { useHomeProjectActions } = await vite.ssrLoadModule(
  "/src/features/projects/home-actions.tsx",
);
const { useCurrentFileIssue } = await vite.ssrLoadModule(
  "/src/features/local/current-file-issue.ts",
);
const { ComposerContext } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/composer/composer-context",
);
const { CurrentIssueBadge } = await vite.ssrLoadModule(
  "@work-system/ui/shell/sidebar-menu",
);

function makeIssue(status, overrides = {}) {
  return {
    projectId: "proj-1",
    threadId: "issue-1",
    identifier: "PRA-001",
    title: "Fix PR stage icon",
    status,
    priority: "none",
    dueDate: null,
    assigneeId: null,
    branch: "pra-001-fix",
    ...overrides,
  };
}

function makePull(state, number) {
  return {
    threadId: `pr-${number}`,
    issueId: "issue-1",
    projectId: "proj-1",
    number,
    authorId: "mem-1",
    title: `PR #${number}`,
    url: `https://github.com/org/repo/pull/${number}`,
    state,
    headSha: "1".repeat(40),
    headBranch: "pra-001-fix",
    baseBranch: "main",
    mergeability: "clean",
    reviewers: [],
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    lastSyncedAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
  };
}

function renderThreadIssue(
  status,
  states,
  { dueDate = null, access = "granted", archived = false } = {},
) {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { location: { origin: "http://127.0.0.1:3000" } };
  try {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const key = ["projects", session.workspace.id, session.member.id];
    const issue = makeIssue(status, { dueDate });
    client.setQueryData(
      [...key, "projects.issue.get", { threadId: "issue-1" }],
      issue,
    );
    client.setQueryData([...key, "projects.get", { projectId: "proj-1" }], {
      id: "proj-1",
      name: "Alpha",
      identifier: "PRA",
      repository: "org/repo",
      archived,
      defaultBranch: "main",
      visibility: "public",
      role: "member",
      access,
      members: [],
    });
    client.setQueryData(
      [...key, accountCommands.listMembers.name, { includeDeactivated: true }],
      { members: [] },
    );
    client.setQueryData(
      [...key, "projects.pull.list", { issueId: "issue-1" }],
      {
        pulls: states.map((state, index) => makePull(state, index + 1)),
      },
    );
    const p = {
      session,
      location: { kind: "issue", id: "issue-1" },
      navigate: () => {},
      setTitle: () => {},
      command: async () => {
        throw new Error("unexpected command call in SSR render");
      },
    };
    return renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(ProjectThreadIssue, { p, threadId: "issue-1" }),
      ),
    );
  } finally {
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else delete globalThis.window;
  }
}

function renderComposerCurrentIssue(status, states) {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = {
    location: { origin: "http://127.0.0.1:3000" },
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
      chooseFolder: async () => null,
    },
  };
  try {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const account = [session.workspace.id, session.member.id];
    const issue = makeIssue(status);
    client.setQueryData(["composer-checkout", ...account, "proj-1"], {
      branch: issue.branch,
      changes: [],
    });
    client.setQueryData(
      ["composer-current", ...account, "proj-1", issue.branch],
      issue,
    );
    client.setQueryData(["composer-current-pr", ...account, issue.threadId], {
      pulls: states.map((state, index) => makePull(state, index + 1)),
    });
    const p = {
      session,
      location: { kind: "channel", id: "ch-1" },
      navigate: () => {},
      setTitle: () => {},
      command: async () => {
        throw new Error("unexpected command call in SSR render");
      },
    };
    function Probe() {
      const { currentIssue } = useComposerIssue(p, "proj-1");
      return React.createElement(ComposerContext, {
        context: "channel",
        currentIssue,
      });
    }
    return renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(Probe),
      ),
    );
  } finally {
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else delete globalThis.window;
  }
}

test("issuePullStage follows the #1403/#1420 status-first, active-latest, merged, omit-closed rule", () => {
  const pulls = (...states) => states.map((state) => ({ state }));

  // Status-matching stage wins over a newer active PR of another stage.
  assert.equal(issuePullStage(pulls("draft", "open"), "need_review"), "open");
  assert.equal(issuePullStage(pulls("open", "draft"), "in_progress"), "draft");
  assert.equal(issuePullStage(pulls("open", "merged"), "completed"), "merged");
  assert.equal(issuePullStage(pulls("draft", "merged"), "completed"), "merged");

  // Without a matching PR, falls back to the newest visible draft or open PR.
  assert.equal(issuePullStage(pulls("draft", "open"), "todo"), "draft");
  assert.equal(issuePullStage(pulls("open", "draft"), "backlog"), "open");
  assert.equal(issuePullStage(pulls("draft"), "need_review"), "draft");
  assert.equal(issuePullStage(pulls("open"), "in_progress"), "open");
  assert.equal(issuePullStage(pulls("open"), "completed"), "open");

  // Without draft/open PRs, falls back to merged; closed/files_merged only omit stage.
  assert.equal(issuePullStage(pulls("closed", "merged"), "todo"), "merged");
  assert.equal(issuePullStage(pulls("closed"), "need_review"), undefined);
  assert.equal(issuePullStage(pulls("files_merged"), "need_review"), undefined);
  assert.equal(
    issuePullStage(pulls("closed", "files_merged"), "completed"),
    undefined,
  );
  assert.equal(issuePullStage([], "need_review"), undefined);
  assert.equal(issuePullStage(undefined, "need_review"), undefined);

  // files_merged alongside another visible PR still follows the same rule.
  assert.equal(
    issuePullStage(pulls("files_merged", "draft"), "in_progress"),
    "draft",
  );
  assert.equal(
    issuePullStage(pulls("files_merged", "open"), "need_review"),
    "open",
  );
});

test("currentIssueBadge matches sidebar and file header Issue badges to issuePullStage (03 PJ-18)", () => {
  assert.equal(typeof useHomeProjectActions, "function");
  assert.equal(typeof useCurrentFileIssue, "function");

  const reviewBadge = currentIssueBadge(makeIssue("need_review"), [
    { state: "draft" },
    { state: "open" },
  ]);
  assert.deepEqual(reviewBadge, { issueKey: "PRA-001", stage: "open" });
  const reviewHtml = renderToStaticMarkup(
    React.createElement(CurrentIssueBadge, reviewBadge),
  );
  assert.match(reviewHtml, /lucide-git-pull-request(?![-\w])/);

  const progressBadge = currentIssueBadge(makeIssue("in_progress"), [
    { state: "open" },
    { state: "draft" },
  ]);
  assert.deepEqual(progressBadge, { issueKey: "PRA-001", stage: "draft" });
  const progressHtml = renderToStaticMarkup(
    React.createElement(CurrentIssueBadge, progressBadge),
  );
  assert.match(progressHtml, /lucide-git-pull-request-draft/);

  const closedOnlyBadge = currentIssueBadge(makeIssue("in_progress"), [
    { state: "closed" },
  ]);
  assert.deepEqual(closedOnlyBadge, {
    issueKey: "PRA-001",
    stage: "none",
    status: "in-progress",
  });
  const closedOnlyHtml = renderToStaticMarkup(
    React.createElement(CurrentIssueBadge, closedOnlyBadge),
  );
  assert.match(closedOnlyHtml, /lucide-circle-dot/);

  const completedBadge = currentIssueBadge(makeIssue("completed"), [
    { state: "open" },
    { state: "merged" },
  ]);
  assert.deepEqual(completedBadge, {
    issueKey: "PRA-001",
    stage: "none",
    status: "completed",
  });
});

test("thread Issue item matches Issue status before falling back to newest active PR (03 Issue status icons, 05 P-191)", () => {
  // Need review + newer draft PR + older open PR -> green git-pull-request.
  const reviewHtml = renderThreadIssue("need_review", ["draft", "open"]);
  assert.match(
    reviewHtml,
    /lucide-git-pull-request(?![-\w])[^"]*text-success-foreground/,
  );

  // In progress + newer open PR + older draft PR -> git-pull-request-draft.
  const progressHtml = renderThreadIssue("in_progress", ["open", "draft"]);
  assert.match(progressHtml, /lucide-git-pull-request-draft/);

  // Completed + newer open PR + older merged PR -> git-merge.
  const completedHtml = renderThreadIssue("completed", ["open", "merged"]);
  assert.match(completedHtml, /lucide-git-merge/);

  // In progress + files_merged + draft PR -> git-pull-request-draft.
  const mixedPartialHtml = renderThreadIssue("in_progress", [
    "files_merged",
    "draft",
  ]);
  assert.match(mixedPartialHtml, /lucide-git-pull-request-draft/);

  // Closed-only or files_merged-only PRs omit pullRequest stage.
  const closedOnlyHtml = renderThreadIssue("need_review", ["closed"]);
  assert.match(closedOnlyHtml, /lucide-git-pull-request(?![-\w])/);
  assert.doesNotMatch(closedOnlyHtml, /text-success-foreground/);

  const filesMergedReviewHtml = renderThreadIssue("need_review", [
    "files_merged",
  ]);
  assert.match(filesMergedReviewHtml, /lucide-git-pull-request(?![-\w])/);
  assert.doesNotMatch(filesMergedReviewHtml, /text-success-foreground/);

  const filesMergedCompletedHtml = renderThreadIssue("completed", [
    "files_merged",
  ]);
  assert.match(filesMergedCompletedHtml, /lucide-circle-check/);
  assert.doesNotMatch(filesMergedCompletedHtml, /lucide-git-merge/);
});

test("a dated thread Issue opens the calendar only with edit access", () => {
  const dueDate = "2099-12-16";
  const trigger = /<button[^>]*aria-label="Due(?: soon)?:? [^"]+"/;
  assert.match(renderThreadIssue("todo", [], { dueDate }), trigger);
  for (const project of [{ access: "unlinked" }, { archived: true }]) {
    const html = renderThreadIssue("todo", [], { dueDate, ...project });
    assert.match(html, /aria-label="Due(?: soon)?:? [^"]+"/);
    assert.doesNotMatch(html, trigger);
  }
  assert.doesNotMatch(renderThreadIssue("todo", []), trigger);
});

function memberRows(html) {
  return Array.from(
    JSDOM.fragment(html).querySelectorAll(
      '[data-slot="project-members"] > [data-slot="item"]',
    ),
  );
}

function accessBadges(row) {
  return Array.from(row.querySelectorAll('[data-slot="badge"]'), (badge) => [
    badge.dataset.variant,
    badge.textContent,
  ]);
}

test("project settings distinguish unlinked accounts, invitations and failed grants", () => {
  const projectId = "proj-1";
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const prefix = ["projects", session.workspace.id, session.member.id];
  const members = [
    { userId: "mem-1", githubLogin: "alice", role: "owner", access: "granted" },
    { userId: "mem-2", githubLogin: null, role: "member", access: "unlinked" },
    {
      userId: "mem-3",
      githubLogin: "casey",
      role: "member",
      access: "pending",
    },
    { userId: "mem-4", githubLogin: "devon", role: "member", access: "failed" },
  ];
  client.setQueryData([...prefix, "projects.get", { projectId }], {
    id: projectId,
    name: "Alpha",
    identifier: "PRA",
    repository: "org/repo",
    archived: false,
    defaultBranch: "main",
    visibility: "public",
    role: "owner",
    access: "granted",
    members,
  });
  client.setQueryData(
    [...prefix, accountCommands.listMembers.name, { includeDeactivated: true }],
    {
      members: members.map(({ userId: id }, index) => ({
        id,
        name: ["Alice", "Blair", "Casey", "Devon"][index],
        avatar: null,
        active: true,
      })),
    },
  );
  client.setQueryData(
    [...prefix, grantCommands.repository.name, { projectId }],
    { accessible: true },
  );
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(ProjectDetail, {
        session,
        location: { kind: "project-settings", id: projectId },
        navigate: () => {},
        setTitle: () => {},
        command: assert.fail,
      }),
    ),
  );
  const rows = memberRows(html);
  assert.deepEqual(rows.map(accessBadges), [
    [],
    [["amber", "Waiting for repository access"]],
    [["amber", "GitHub invitation pending"]],
    [["destructive", "Couldn't grant repository access"]],
  ]);
  assert.match(rows[1].textContent, /GitHub not connected/);
  assert.doesNotMatch(rows[2].textContent, /Accept invitation/);
  assert.deepEqual(
    rows.map((row) => row.textContent.includes("Try again")),
    [false, false, false, true],
  );
  assert.match(html, /Couldn&#x27;t connect to the local runtime\./);
  assert.match(html, /Restart Work System and try again\./);
});

test("only Unlink uses the destructive folder action for linked and missing paths", () => {
  for (const state of ["linked", "not-found"]) {
    const html = renderToStaticMarkup(
      React.createElement(ProjectSettingsScreen, {
        workspaceName: "Work",
        nameDraft: "Alpha",
        content: {
          state: "ready",
          project: {
            name: "Alpha",
            identifier: "PRA",
            repository: "org/repo",
            visibility: "public",
            archived: false,
            role: "member",
          },
          members: [],
          localFolder: { state, path: "/Projects/Alpha", branch: "main" },
        },
      }),
    );
    const buttons = JSDOM.fragment(html).querySelectorAll(
      'button[aria-label$=" /Projects/Alpha"]',
    );
    assert.deepEqual(
      [...buttons].map((button) => [
        button.textContent,
        button.dataset.variant,
      ]),
      [
        ...(state === "linked" ? [["Reveal in Finder", "ghost"]] : []),
        ["Change folder", "ghost"],
        ["Unlink", "ghost-destructive"],
      ],
    );
  }
});

test("members can act on their own repository access only while the repository is reachable", () => {
  function render(access, overrides = {}, repositoryAccessible = true) {
    const viewer = {
      id: "me",
      isViewer: true,
      person: { name: "Alice" },
      githubLogin: "alice",
      role: "member",
      access,
      ...overrides,
    };
    const html = renderToStaticMarkup(
      React.createElement(ProjectSettingsScreen, {
        workspaceName: "Work",
        nameDraft: "Alpha",
        onAcceptInvitation: assert.fail,
        onRetryAccess: assert.fail,
        content: {
          state: "ready",
          project: {
            name: "Alpha",
            identifier: "PRA",
            repository: "org/repo",
            visibility: "public",
            archived: false,
            role: "member",
            repositoryAccessible,
          },
          members: [
            viewer,
            {
              id: "peer",
              person: { name: "Blair" },
              githubLogin: "blair",
              role: "member",
              access,
            },
          ],
        },
      }),
    );
    const [own, peer] = memberRows(html);
    assert.equal(peer.querySelector("button"), null);
    return own;
  }

  assert.match(render("pending").textContent, /Accept invitation on GitHub/);
  assert.match(render("failed").textContent, /Try again/);
  for (const access of ["pending", "failed"]) {
    assert.equal(render(access, {}, false).querySelector("button"), null);
  }
  for (const access of ["revoke", "retained"]) {
    const row = render(access);
    assert.deepEqual(accessBadges(row), [
      ["amber", "Waiting for repository access"],
    ]);
    assert.equal(row.querySelector("button"), null);
  }
  const accessError = "Couldn't reach GitHub. Try again in a few minutes.";
  const failed = render("failed", { accessError });
  assert.equal(failed.querySelector('[role="alert"]').textContent, accessError);
  const retrying = render("failed", { accessError, retryingAccess: true });
  assert.deepEqual(accessBadges(retrying), [
    ["amber", "Waiting for repository access"],
  ]);
  const retry = retrying.querySelector('button[aria-busy="true"]');
  assert.equal(retry.textContent, "Try again");
  assert.ok(retry.disabled);
  assert.equal(retrying.querySelector('[role="alert"]'), null);
});

test("composer current issue button uses the same status-aware PR stage rule", () => {
  // In progress + newer open PR + older draft PR -> draft icon (not green open).
  const progressHtml = renderComposerCurrentIssue("in_progress", [
    "open",
    "draft",
  ]);
  assert.match(progressHtml, /lucide-git-pull-request-draft/);
  assert.doesNotMatch(progressHtml, /text-success-foreground/);

  // Need review + newer draft PR + older open PR -> green open icon.
  const reviewHtml = renderComposerCurrentIssue("need_review", [
    "draft",
    "open",
  ]);
  assert.match(
    reviewHtml,
    /lucide-git-pull-request(?![-\w])[^"]*text-success-foreground/,
  );

  // To-do + newer draft PR + older open PR -> falls back to newest active PR (draft).
  const todoHtml = renderComposerCurrentIssue("todo", ["draft", "open"]);
  assert.match(todoHtml, /lucide-git-pull-request-draft/);
  assert.doesNotMatch(todoHtml, /text-success-foreground/);
});
