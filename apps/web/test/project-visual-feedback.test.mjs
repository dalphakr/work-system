import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
test.after(() => vite.close());

const { PullRequestGroup, PullRequestRow } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/pr/pull-request-row",
);
const { IssueRow } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/issue/issue-row",
);
const { branchSwitchFailedToast } = await vite.ssrLoadModule(
  "@work-system/ui/patterns/project/branch-switch-notices",
);
const { LocalChangeDiff } = await vite.ssrLoadModule(
  "@work-system/ui/screens/pr/local-change-diff",
);

test("a local change in loading, empty, or error state retains the full selected path", () => {
  const path = "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx";
  const states = [
    { state: "loading" },
    { state: "empty" },
    { state: "error", onRetry() {} },
  ];
  for (const props of states) {
    const html = renderToStaticMarkup(
      createElement(LocalChangeDiff, { ...props, path }),
    );
    assert.ok(html.includes(path), props.state);
    assert.equal(html.includes("Try again"), props.state === "error");
  }
});

test("a Created review group and its PR badge use the same icon and both retain the status label", () => {
  const rows = [
    ["changes-requested", "Changes requested", /lucide-x\b/g],
    ["ready-to-merge", "Ready to merge", /lucide-check\b/g],
  ];
  for (const [kind, label, icon] of rows) {
    const html = renderToStaticMarkup(
      createElement(
        PullRequestGroup,
        { kind, count: 1 },
        createElement(PullRequestRow, {
          pullRequest: {
            id: "1",
            issueId: "PRA-001",
            title: "Keep the full title",
            state: kind,
            lastActivity: "2 hours ago",
          },
        }),
      ),
    );
    assert.equal(html.match(icon)?.length, 2);
    assert.equal(html.split(`>${label}<`).length - 1, 2);
  }
});

test("a branch-switch failure keeps raw multiline output separate from its title", () => {
  const message =
    "error: Your local changes would be overwritten by checkout:\n\tsrc/dashboard/mobile-layout.tsx\nAborting";
  const toast = branchSwitchFailedToast({ target: "PRA-001", message });
  const html = renderToStaticMarkup(toast.description);
  assert.equal(toast.title, "Couldn't switch to PRA-001.");
  assert.equal(toast.type, "error");
  assert.equal(toast.timeout, 0);
  assert.ok(html.includes(message));
});

test("compact Issue rows distinguish a due-only item and keep private, current, and assignee information", () => {
  const issue = {
    id: "PRA-005",
    title: "Keep the title",
    due: { label: "Dec 11", state: "upcoming" },
    priority: "none",
    status: "todo",
  };
  const dueOnly = renderToStaticMarkup(
    createElement(IssueRow, { issue, size: "compact" }),
  );
  assert.match(dueOnly, /data-list-size="compact"/);
  assert.match(dueOnly, /data-slot="issue-due"/);
  assert.doesNotMatch(dueOnly, /data-has-badges/);
  assert.doesNotMatch(dueOnly, /data-slot="issue-assignee"/);

  const assigned = renderToStaticMarkup(
    createElement(IssueRow, {
      href: "#PRA-005",
      issue: {
        ...issue,
        assignee: { id: "anna", name: "Anna" },
        isCurrent: true,
        isPrivate: true,
        pending: "merge-failed",
      },
      showAssignee: true,
      size: "floating",
    }),
  );
  assert.match(assigned, /data-has-badges="true"/);
  assert.match(assigned, /aria-label="Assignee: Anna"/);
  assert.match(assigned, /data-slot="issue-private"[^>]*>Private</);
  assert.match(assigned, /data-slot="issue-current"[^>]*>Current</);
  assert.match(assigned, /Merge failed/);
  assert.match(assigned, /href="#PRA-005"/);
});

test("a compact Reviews row retains change counts, a labelled status icon, and reviewer identities", () => {
  const html = renderToStaticMarkup(
    createElement(PullRequestRow, {
      size: "compact",
      pullRequest: {
        id: "1",
        issueId: "PRB-010",
        title: "Read the changes",
        state: "changes-requested",
        lastActivity: "2 hours ago",
        compactActivity: "2h",
        additions: 677,
        deletions: 580,
        reviewers: [
          { name: "Anna", review: "approved" },
          { name: "James", review: "pending" },
          { name: "Mina", review: "changes-requested" },
          { name: "Noah", review: "commented" },
        ],
      },
    }),
  );
  assert.match(html, /data-list-size="compact"/);
  assert.equal(html.match(/data-reviewer-overflow=""/g)?.length, 3);
  assert.match(html, /aria-label="Changes requested"/);
  assert.match(html, /data-slot="review-row-narrow-id"[^>]*>PRB-010</);
  assert.match(html, />\+677<\//);
  assert.match(html, />-580<\//);
  assert.match(
    html,
    /aria-label="James: Review requested, Mina: Changes requested, Noah: Commented"/,
  );
  assert.match(html, />\+3<\//);
  assert.match(html, />2h<\//);
});

test("Reviews uses the tightest strip and the tab-wide budget for a single badge mode", async (t) => {
  const dom = new JSDOM("<main></main>", { url: "http://localhost" });
  const keys = [
    "window",
    "document",
    "Element",
    "HTMLElement",
    "Node",
    "MutationObserver",
    "getComputedStyle",
  ];
  const previous = new Map(
    keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  function expose(key, value) {
    if (!previous.has(key))
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  for (const key of keys) expose(key, dom.window[key]);
  t.after(() => {
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  expose("IS_REACT_ACT_ENVIRONMENT", true);
  let secondStripWidth = 230;
  let resizeList;
  class ResizeObserverStub {
    constructor(update) {
      this.update = update;
    }
    observe(element) {
      if (element.dataset.slot === "pull-request-groups")
        resizeList = this.update;
    }
    disconnect() {}
  }
  expose("ResizeObserver", ResizeObserverStub);
  t.mock.method(
    dom.window.HTMLElement.prototype,
    "getBoundingClientRect",
    function () {
      if (this.hasAttribute("data-review-fit-gauge")) return { width: 282 };
      if (this.hasAttribute("data-review-fit-people")) return { width: 32 };
      if (this.hasAttribute("data-review-fit-expanded")) return { width: 68 };
      if (this.dataset.slot === "pull-request-status-slot") {
        return {
          width: this.textContent.includes("Changes requested")
            ? secondStripWidth
            : 340,
        };
      }
      return { width: 0 };
    },
  );

  const { createRoot } = await import("react-dom/client");
  const { ReviewsScreen } = await vite.ssrLoadModule(
    "@work-system/ui/screens/pr/reviews-screen",
  );
  const row = {
    id: "1",
    issueId: "PRA-012",
    title: "Add search to the audit log",
    state: "changes-requested",
    lastActivity: "1d",
    additions: 96,
    deletions: 31,
    reviewers: ["A", "B", "C", "D", "E"].map((name) => ({
      name,
      review: "approved",
    })),
  };
  const host = document.querySelector("main");
  const root = createRoot(host);
  try {
    await act(() =>
      root.render(
        createElement(ReviewsScreen, {
          section: "created",
          content: {
            state: "ready",
            counts: { "to-review": 0, created: 2 },
            groups: [
              {
                kind: "ready-to-merge",
                pullRequests: [{ ...row, id: "2", state: "ready-to-merge" }],
              },
              { kind: "changes-requested", pullRequests: [row] },
            ],
          },
        }),
      ),
    );
    const list = host.querySelector('[data-slot="pull-request-groups"]');
    assert.equal(list.dataset.reviewFit, "icons");
    secondStripWidth = 306;
    resizeList();
    assert.equal(list.dataset.reviewFit, "names");
    secondStripWidth = 330;
    resizeList();
    assert.equal(list.dataset.reviewFit, "full");
    const rows = list.querySelectorAll('[data-slot="pull-request-row"]');
    assert.equal(rows.length, 2);
    assert.equal(
      rows[1].querySelector('[data-slot="review-summary-badge"]').title,
      "Changes requested",
    );
    assert.equal(
      rows[1].querySelector('[data-slot="line-changes"]').textContent,
      "+96-31",
    );
  } finally {
    await act(() => root.unmount());
  }
});
