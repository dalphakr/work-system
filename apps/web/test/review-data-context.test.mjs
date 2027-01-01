import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
const { ReviewActivity } = await vite.ssrLoadModule(
  "/src/features/projects/review-activity.tsx",
);
const { ReviewDataContent, DataDiffNote, reviewDataNotes } =
  await vite.ssrLoadModule("/src/features/projects/review-data-context.tsx");
const { FrameNavigation } = await vite.ssrLoadModule("/src/location-link.tsx");
const client = new QueryClient();
const dom = new JSDOM("<!doctype html><main></main>", {
  url: "https://workspace.test/",
  pretendToBeVisual: true,
});
globalThis.window = dom.window;
globalThis.location = dom.window.location;
test.after(async () => {
  client.clear();
  await vite.close();
  await new Promise((resolve) => setImmediate(resolve));
  dom.window.close();
  delete globalThis.window;
  delete globalThis.location;
});
const createdAt = "2027-01-01T10:00:00.000Z";
const fileScope = {
  session: {
    member: { id: "reviewer", name: "Mina" },
    workspace: { id: "workspace" },
  },
};
const target = {
  targetKind: "table",
  targetId: "target",
  schemaName: "public",
  name: "ad_sets",
};
const summary = {
  dataVersion: 1,
  databases: [
    {
      access: "visible",
      rdbId: "workspace",
      displayName: "Workspace",
      targets: [target],
    },
  ],
};
const sql = (text, type = "text") => ({ type, text });
const primaryKey = { id: sql("youtube-prospecting") };
const anchor = {
  rdb: "workspace",
  schema: "public",
  table: "ad_sets",
  primaryKey,
  changeId: "row",
  newValue: {
    ...primaryKey,
    name: sql("Prospecting"),
    status: sql("paused"),
    channel: "YouTube",
    daily_budget: sql("200.00", "numeric"),
  },
};
const comment = {
  reviewId: "review",
  threadId: "note-a",
  body: "Only **Prospecting** pauses.",
  data_anchor: anchor,
  outdated: false,
};
const currentChange = {
  pullId: "pull",
  dataVersion: 1,
  targetId: "target",
  previousValues: { status: sql("active") },
};
const cell = {
  ...comment,
  threadId: "note-b",
  data_anchor: { ...anchor, column: "status", newValue: sql("paused") },
  currentChange,
};
const footer =
  "1 comments on data changes: https://workspace.test/#/thread/pull";
const notes = (items, access = summary) =>
  reviewDataNotes("pull", access, items);
function frame(child, navigate = () => {}) {
  return h(
    QueryClientProvider,
    { client },
    h(FrameNavigation.Provider, { value: { navigate, drawer: false } }, child),
  );
}
const render = (child) => JSDOM.fragment(renderToStaticMarkup(frame(child)));
const review = ({
  body = "Review comments",
  original = body,
  generatedDataSummary = true,
  items = [comment],
  access = summary,
  hidden = [],
  deletedAt,
}) =>
  render(
    h(ReviewActivity, {
      fileScope,
      person: () => ({ name: "Mina" }),
      threads: [
        {
          id: "review",
          authorId: "reviewer",
          createdAt,
          editedAt: "2027-01-01T10:00:01.000Z",
          body,
          deletedAt,
          parentThreadId: "pull",
        },
      ],
      timeline: {
        activities: [],
        comments: [],
        reviews: [
          {
            threadId: "review",
            body: original,
            generatedDataSummary,
            verdict: "approve",
          },
        ],
      },
      reviewData: { notes: notes(items, access), hidden, select() {} },
    }),
  );

test("the activity glyph alone carries each PR state, including partial merges", () => {
  for (const [kind, tone] of Object.entries({
    opened: "success-foreground",
    reopened: "success-foreground",
    open: "success-foreground",
    ready: "success-foreground",
    draft_opened: "muted-foreground",
    draft: "muted-foreground",
    closed: "destructive",
    files_merged: "badge-purple-foreground",
    merged: "badge-purple-foreground",
    commit: null,
    force_push: null,
    review_requested: null,
    review_request_removed: null,
    data: null,
  })) {
    const view = render(
      h(ReviewActivity, {
        fileScope,
        threads: [],
        timeline: {
          reviews: [],
          comments: [],
          activities: [
            { kind, createdAt, id: kind, actorId: "a", headSha: "abc" },
          ],
        },
        person: () => ({ name: "Anna" }),
        memberProfile: () => null,
      }),
    );
    const glyph = view.querySelector('[data-slot="activity"] > svg');
    assert.ok(glyph.classList.contains("size-5"));
    assert.deepEqual(
      [...glyph.classList].filter((t) => t.startsWith("text-")),
      tone ? [`text-${tone}`] : [],
    );
    assert.doesNotMatch(glyph.nextElementSibling.className, /text-/);
    if (kind === "files_merged")
      assert.match(view.textContent, /Data changes not applied yet/);
  }
});

test("only generated labels disappear from the matching revision, preserving authored Markdown and URLs", () => {
  const view = review({});
  assert.doesNotMatch(view.textContent, /comments on data changes|id =/);
  assert.match(view.textContent, /Mina.*edited.*Approved/);
  assert.equal(view.querySelector("strong").textContent, "Prospecting");
  assert.equal(view.querySelectorAll(".review-entry").length, 1);
  assert.deepEqual(
    [...view.querySelectorAll("dt")].map((n) => n.textContent),
    Object.keys(anchor.newValue),
  );
  assert.equal(
    view.querySelector("dd:last-of-type")?.textContent,
    "youtube-prospecting",
  );
  assert.match(view.textContent, /200\.00/);
  assert.equal(view.querySelector("del"), null);
  const authored = `**Keep this**\n\n> ${footer}\n\n${footer}`;
  const combined = review({ body: authored, generatedDataSummary: false });
  assert.equal(combined.querySelector("strong").textContent, "Keep this");
  assert.equal(
    combined.querySelectorAll('a[href="https://workspace.test/#/thread/pull"]')
      .length,
    2,
  );
  assert.doesNotMatch(view.textContent, /Review comments/);
  assert.match(
    review({ generatedDataSummary: false }).textContent,
    /Review comments/,
  );
  assert.match(
    review({ body: "Edited " + footer, original: "Review comments" })
      .textContent,
    /Edited 1 comments/,
  );
  assert.doesNotMatch(
    review({ deletedAt: createdAt }).textContent,
    /Prospecting|ad_sets/,
  );
});

test("adjacent notes retain order and individual discussions, even when text matches", () => {
  const view = review({
    items: [
      comment,
      cell,
      { ...cell, threadId: "old", outdated: true },
      { ...cell, threadId: "last" },
    ],
  });
  assert.equal(view.querySelectorAll(".review-context").length, 3);
  assert.equal(
    view.querySelector(".review-context").querySelectorAll(".review-entry")
      .length,
    2,
  );
  assert.equal(view.querySelectorAll("strong").length, 4);
  assert.deepEqual(
    [...view.querySelectorAll("[data-thread-link]")].map(
      (a) => a.dataset.threadLink,
    ),
    ["note-a", "note-b", "old", "last"],
  );
  assert.equal(view.querySelectorAll("button.review-table").length, 2);
  assert.equal(view.querySelectorAll("del").length, 2);
  assert.equal(view.querySelector("del").textContent, "active");
  assert.equal(view.querySelector("ins").textContent, "paused");
  assert.match(view.textContent, /Outdated/);
  const diff = render(h(DataDiffNote, { comment: cell }));
  assert.equal(
    diff.querySelector("header .review-column").textContent,
    "status",
  );
  assert.equal(
    diff.querySelector(".review-message strong").textContent,
    "Prospecting",
  );
  assert.equal(diff.querySelector("a").dataset.threadLink, "note-b");
  assert.equal(diff.querySelector("dl, .review-table"), null);
});

test("Diff attaches each note to its published reviewer, including separate reviews on the same row", () => {
  const publishedAt = "2027-01-02T10:00:00.000Z";
  const writers = {
    mina: { name: "Mina", avatarSrc: "/mina.png" },
    anna: { name: "Anna", avatarSrc: "/anna.png" },
  };
  const post = {
    id: "review",
    parentThreadId: "pull",
    createdAt,
    publishedAt,
    authorId: "mina",
  };
  const source = {
    replies: [{ ...post, id: "unrelated", authorId: "anna" }, post],
    reviews: [{ threadId: "other", authorId: "anna", createdAt }],
    person: (id) => writers[id],
  };
  const [row, other] = reviewDataNotes(
    "pull",
    summary,
    [comment, { ...cell, reviewId: "other" }],
    source,
  );
  assert.deepEqual(row.byline, { author: writers.mina, postedAt: publishedAt });
  assert.deepEqual(other.byline, { author: writers.anna, postedAt: createdAt });
  const view = render(h(DataDiffNote, other));
  const card = view.querySelector('article[data-review-note="note-b"]');
  assert.equal(card.getAttribute("aria-label"), "Review comment on status");
  assert.equal(card.querySelector('[data-slot="avatar"]').dataset.size, "sm");
  assert.equal(card.querySelector("header strong").textContent, "Anna");
  assert.equal(card.querySelector("time").dateTime, createdAt);
  assert.equal(card.querySelector(".review-column").textContent, "status");
  assert.equal(
    card.querySelector("a").textContent,
    "Open thread for youtube-prospecting status",
  );
  assert.equal(
    card.querySelector("a").nextElementSibling.className,
    "review-message",
  );
  const [dataOnly] = reviewDataNotes(
    "pull",
    summary,
    [{ ...comment, threadId: undefined }],
    {
      replies: [post],
      person: source.person,
    },
  );
  const noLink = render(h(DataDiffNote, dataOnly));
  assert.equal(noLink.querySelector("header strong").textContent, "Mina");
  assert.equal(noLink.querySelector("time").dateTime, publishedAt);
  assert.equal(noLink.querySelector("a, .review-column"), null);
  assert.equal(
    noLink.querySelector("[data-review-note]").dataset.reviewNote,
    anchor.changeId,
  );
});

test("hidden or deleted parents cannot contribute metadata or a note through a stale review", () => {
  const source = {
    person: () => ({ name: "Unrelated" }),
    reviews: [{ threadId: "review", authorId: "reviewer", createdAt }],
  };
  for (const denied of [
    { deletedAt: createdAt },
    { isPrivate: true },
    { parentThreadId: "other" },
  ]) {
    const replies = [{ id: "review", parentThreadId: "pull", ...denied }];
    assert.deepEqual(
      reviewDataNotes("pull", summary, [cell], { ...source, replies }),
      [],
    );
  }
  const [unknown] = reviewDataNotes("pull", summary, [cell], {
    ...source,
    reviews: [],
  });
  const view = render(h(DataDiffNote, unknown));
  assert.equal(
    view.querySelector('[data-slot="avatar"], time, header strong'),
    null,
  );
  assert.equal(view.querySelector(".review-column").textContent, "status");
  assert.equal(view.querySelector("a").dataset.threadLink, "note-b");
});

test("visibility, target identity and version guard links, prior values and hidden content", () => {
  for (const access of [
    undefined,
    { dataVersion: 1, databases: [{ access: "restricted" }] },
  ]) {
    const data = {
      notes: reviewDataNotes("pull", access, [cell]),
      hidden: [{ reviewId: "review", count: 2 }],
    };
    const view = render(
      h(ReviewDataContent, { reviewId: "review", data }, "Parent"),
    );
    assert.match(view.textContent, /Parent.*2 comments on data/);
    assert.doesNotMatch(
      view.textContent,
      /ad_sets|workspace|paused|active|Prospecting|youtube/i,
    );
    assert.equal(view.querySelector("a, button"), null);
  }
  for (const patch of [
    { pullId: "other" },
    { targetId: "other" },
    { dataVersion: 2 },
  ]) {
    const view = review({
      items: [
        {
          ...cell,
          currentChange: { ...currentChange, ...patch },
          threadId: undefined,
        },
      ],
    });
    assert.equal(view.querySelector("del, ins, button.review-table, a"), null);
    assert.match(view.textContent, /paused/);
  }
});

test("key columns appear once and SQL null, empty text and deletion stay distinct", () => {
  const key = { ...primaryKey, region: sql("East") };
  const view = review({
    items: [
      {
        ...comment,
        data_anchor: {
          ...anchor,
          primaryKey: key,
          newValue: { ...key, code: sql(""), price: sql(null) },
        },
      },
    ],
  });
  assert.deepEqual(
    [...view.querySelectorAll("dd")].map((n) => n.textContent),
    ["youtube-prospecting", "East", "Empty", "NULL"],
  );
  assert.equal(view.querySelectorAll('[aria-label="Primary key"]').length, 2);
  const deleted = review({
    items: [{ ...comment, data_anchor: { ...anchor, newValue: null } }],
  });
  assert.match(deleted.textContent, /Deleted/);
});

async function withCardDOM(run) {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const host = dom.window.document.querySelector("main");
  const globalKeys = [
    "document",
    "HTMLElement",
    "Element",
    "Node",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ];
  for (const key of globalKeys) globalThis[key] = dom.window[key];
  const root = createRoot(host);
  try {
    await run({ root, host, flushSync });
  } finally {
    root.unmount();
    await new Promise((resolve) => setImmediate(resolve));
    for (const key of globalKeys) delete globalThis[key];
  }
}

test("the table selects its real diff target and each thread link uses its own saved ID", async () => {
  await withCardDOM(({ root, host, flushSync }) => {
    const targets = [],
      locations = [];
    const paint = (access) =>
      flushSync(() =>
        root.render(
          frame(
            h(
              ReviewDataContent,
              {
                reviewId: "review",
                data: {
                  notes: reviewDataNotes("pull", access, [comment, cell]),
                  select: (id, note) => targets.push([id, note]),
                },
              },
              "Parent",
            ),
            (location) => locations.push(location),
          ),
        ),
      );
    paint(summary);
    host.querySelector("button.review-table").click();
    assert.deepEqual(targets, [["target", "note-a"]]);
    assert.deepEqual(locations, []);
    for (const link of host.querySelectorAll("a[data-thread-link]"))
      link.click();
    assert.deepEqual(locations, [
      { kind: "thread", id: "note-a" },
      { kind: "thread", id: "note-b" },
    ]);
    paint(undefined);
    assert.equal(host.textContent, "Parent");
    assert.equal(host.querySelector("a,button,[title]"), null);
    paint(summary);
    paint({ dataVersion: 1, databases: [{ access: "restricted" }] });
    assert.equal(host.textContent, "Parent");
  });
});

test("the Diff header measures its actual text and keeps the cell-specific link on resize", async () => {
  await withCardDOM(({ root, host, flushSync }) => {
    let resize;
    globalThis.ResizeObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(node) {
        if (node.matches('[data-slot="diff-comment-thread"]'))
          resize = this.callback;
      }
      disconnect() {}
    };
    try {
      const locations = [];
      const paint = (item) =>
        flushSync(() =>
          root.render(
            frame(
              h(DataDiffNote, {
                comment: item,
                byline: { author: { name: "Mina" }, postedAt: createdAt },
              }),
              (location) => locations.push(location),
            ),
          ),
        );
      paint(comment);
      const box = host.querySelector('[data-slot="diff-comment-thread"]');
      let width = 262;
      Object.defineProperty(box, "clientWidth", { get: () => width });
      box.style.padding = "12px";
      box.style.columnGap = "8px";
      const header = box.querySelector("header");
      const avatar = box.querySelector('[data-slot="avatar"]');
      const link = box.querySelector("a");
      avatar.getBoundingClientRect = () => ({ width: 24 });
      link.getBoundingClientRect = () => ({
        width: link.hasAttribute("data-compact") ? 28 : 90,
      });
      header.getBoundingClientRect = () => ({
        width: header.querySelector(".review-column") ? 139 : 91,
      });
      resize();
      assert.equal(link.hasAttribute("data-compact"), false);
      paint(cell);
      assert.ok(link.hasAttribute("data-compact"));
      assert.equal(link.title, "Open thread");
      assert.equal(
        link.textContent,
        "Open thread for youtube-prospecting status",
      );
      assert.equal(link.tabIndex, 0);
      link.click();
      assert.deepEqual(locations, [{ kind: "thread", id: "note-b" }]);
      width = 332;
      resize();
      assert.equal(link.hasAttribute("data-compact"), false);
      assert.equal(link.title, "");
      assert.equal(header.style.width, "");
    } finally {
      delete globalThis.ResizeObserver;
    }
  });
});

test("a delayed file diff moves the row and note together until the user scrolls or the jump expires", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { useDataDiffJump } = await vite.ssrLoadModule(
    "/src/features/projects/use-data-diff-jump.ts",
  );
  const host = dom.window.document.querySelector("main");
  const root = createRoot(host);
  const observed = new Set();
  let resize, frame, expire;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      resize = callback;
    }
    observe(element) {
      observed.add(element);
    }
    disconnect() {
      observed.clear();
    }
  };
  globalThis.requestAnimationFrame = (cb) => {
    frame = cb;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    frame = undefined;
  };
  t.mock.method(window, "setTimeout", (cb) => {
    expire = cb;
    return 1;
  });
  t.mock.method(window, "clearTimeout", () => {
    expire = undefined;
  });
  function Shell({ loaded }) {
    const { request, jump } = useDataDiffJump(true);
    return h(
      "div",
      { "data-slot": "thread-screen-body" },
      h(
        "button",
        { type: "button", onClick: () => request("ad_sets", "note-a") },
        "Open",
      ),
      h(
        "div",
        { "data-slot": "reply-list" },
        h("section", { "data-slot": "diff-section" }, "brief.md"),
        loaded &&
          h(
            "p",
            { ref: jump?.targetId === "ad_sets" ? jump.ready : undefined },
            "Data version 1",
          ),
        loaded &&
          h(
            "section",
            { "data-slot": "data-diff" },
            h(
              "table",
              null,
              h(
                "tbody",
                null,
                h("tr", null, h("td", null, "youtube-prospecting")),
                h(
                  "tr",
                  null,
                  h(
                    "td",
                    null,
                    h(
                      "div",
                      { "data-review-note": "note-a" },
                      "Only Prospecting pauses.",
                    ),
                  ),
                ),
              ),
            ),
          ),
      ),
    );
  }
  const paint = (loaded) => flushSync(() => root.render(h(Shell, { loaded })));
  const open = () => flushSync(() => host.querySelector("button").click());
  try {
    paint(false);
    const pane = host.firstElementChild;
    const files = pane.querySelector('[data-slot="diff-section"]');
    let height = 0,
      extraRows = 0;
    Object.defineProperties(pane, {
      clientHeight: { value: 500 },
      scrollHeight: { get: () => 952 + height + extraRows },
    });
    pane.getBoundingClientRect = () => ({ top: 94, bottom: 594 });
    open();
    assert.equal(observed.size, 0);
    paint(true);
    const marker = pane.querySelector("p");
    const row = pane.querySelector("tr");
    const note = pane.querySelector("[data-review-note]");
    const box = (y, h) => ({
      top: 94 + y + height - pane.scrollTop,
      bottom: 94 + y + height + h - pane.scrollTop,
    });
    marker.getBoundingClientRect = () => box(620, 20);
    row.getBoundingClientRect = () => box(800 + extraRows, 58);
    note.getBoundingClientRect = () => box(858 + extraRows, 44);
    resize();
    assert.equal(frame, undefined);
    Object.defineProperty(marker, "offsetHeight", { value: 20 });
    function layout(element) {
      assert.ok(observed.has(element));
      resize([{ target: element }]);
      const next = frame;
      frame = undefined;
      flushSync(next);
    }
    layout(marker);
    assert.equal(pane.scrollTop, 452);
    // Pierre finishes brief.md after the table's first layout. Marker height
    // does not change, but the old scroll limit now hides both row and note.
    height = 380;
    assert.ok(row.getBoundingClientRect().top > 594);
    layout(files);
    assert.equal(pane.scrollTop, 832);
    assert.ok(row.getBoundingClientRect().top >= 94);
    assert.ok(note.getBoundingClientRect().bottom <= 594);
    extraRows = 700;
    layout(marker.closest('[data-slot="reply-list"]'));
    assert.ok(row.getBoundingClientRect().top >= 94);
    assert.ok(note.getBoundingClientRect().bottom <= 594);
    assert.equal(host.scrollTop, 0);
    resize();
    const queued = frame;
    flushSync(() => window.dispatchEvent(new window.WheelEvent("wheel")));
    pane.scrollTop = 158;
    queued();
    assert.equal(pane.scrollTop, 158);
    assert.equal(observed.size, 0);
    assert.equal(expire, undefined);
    open();
    flushSync(expire);
    assert.equal(observed.size, 0);
    paint(false);
    paint(true);
    assert.equal(observed.size, 0);
    assert.equal(pane.scrollTop, 158);
    open();
    flushSync(() =>
      window.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "PageDown" }),
      ),
    );
    assert.equal(observed.size, 0);
  } finally {
    root.unmount();
    await new Promise((resolve) => setImmediate(resolve));
    delete globalThis.ResizeObserver;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
