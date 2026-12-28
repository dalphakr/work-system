import assert from "node:assert/strict";
import test from "node:test";
import {
  setTimeout as delay,
  setImmediate as nextTurn,
} from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createServer } from "vite";

async function waitFor(check) {
  for (let attempt = 0; attempt < 50 && !check(); attempt++) await delay(10);
  assert.ok(check(), "Expected the data pull request to reach the next state");
}

test("a scoped partial failure exposes one retry for two rapid clicks", async () => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
    customElements: dom.window.customElements,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame,
    cancelAnimationFrame: dom.window.cancelAnimationFrame,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    WebSocket: class {
      close() {}
    },
  };
  const previous = Object.entries(globals).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    return [key, descriptor];
  });
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    logLevel: "error",
  });
  const { createRoot } = await import("react-dom/client");
  const host = dom.window.document.querySelector("main");
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const requests = [];
  const errors = [];
  const recheck = Promise.withResolvers();
  const response = Promise.withResolvers();
  try {
    const { useDataVersionAction } = await vite.ssrLoadModule(
      "/src/features/projects/data-version-actions.tsx",
    );
    const { DataPullThread } = await vite.ssrLoadModule(
      "/src/features/projects/device-pull-detail.tsx",
    );
    const { TooltipProvider } = await vite.ssrLoadModule(
      "@work-system/ui/components/ui/tooltip",
    );
    const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
    const database = (rdbId, displayName, state) => ({
      access: "visible",
      rdbId,
      displayName,
      state,
      applyId: null,
      targets: [],
    });
    function summary(member) {
      const restricted = member === "reader";
      const partial = requests.length > 0;
      return {
        dataVersion: 2,
        mergeBlock: restricted ? { code: "membership_required" } : null,
        databases: [
          database("workspace", "Workspace", partial ? "applied" : "pending"),
          restricted
            ? { access: "restricted" }
            : database(
                "warehouse",
                partial ? "Warehouse" : "Old Warehouse",
                partial ? "failed" : "pending",
              ),
        ],
        reviewState: {
          state: "open",
          latestReviews: [],
          approval: "current",
          changesRequested: false,
          canReview: [],
          mergeAllowed: !restricted,
          mergeBlockReason: restricted ? "membership_required" : null,
        },
      };
    }
    const reads = {
      "member.list": { members: [] },
      "thread.listReplies": { threads: [] },
      "pullRequest.getDataReviewComments": {
        dataComments: [],
        hiddenDataComments: [],
      },
      "thread.listFiles": { files: [] },
      "channel.get": { id: "data", name: "Data", canPost: false },
      "pullRequest.getDataReviewRoster": {
        canManage: false,
        candidates: [],
        pending: [],
        validApproverIds: [],
        activities: [],
      },
    };
    const thread = {
      id: "the-pull",
      body: "Review data changes",
      authorId: "member",
      channelId: "data",
      type: "pr",
      createdAt: "2026-12-03T04:00:00.000Z",
      reactions: [],
      replyCount: 0,
      shareCount: 0,
    };
    const noop = () => {};
    function Review({ member }) {
      const p = {
        session: { workspace: { id: "workspace" }, member: { id: member } },
        location: {},
        navigate: noop,
        setTitle: noop,
        command: async (definition, input) => {
          if (definition.name === "pullRequest.getDataChanges") {
            if (member === "member" && requests.length === 1)
              await recheck.promise;
            return summary(member);
          }
          if (definition.name !== "pullRequest.merge") {
            assert.ok(Object.hasOwn(reads, definition.name), definition.name);
            return reads[definition.name];
          }
          assert.equal(member, "member");
          requests.push([definition.name, input]);
          if (requests.length === 1)
            throw new CommandError(
              "not_mergeable",
              "Couldn't apply data to the old Warehouse name",
              409,
            );
          return response.promise;
        },
      };
      const versionAction = useDataVersionAction(p, thread.id, (error) =>
        errors.push(error),
      );
      return createElement(DataPullThread, {
        p,
        versionAction,
        thread,
        pullId: thread.id,
        person: (name) => ({ name }),
        section: "summary",
        setSection: noop,
        onAddReaction: noop,
        onSelectPost: noop,
        selected: "",
        select: noop,
        failure: "",
        setFailure: noop,
        parents: [],
      });
    }
    function renderReview(member) {
      flushSync(() => {
        root.render(
          createElement(
            QueryClientProvider,
            { client },
            createElement(
              TooltipProvider,
              null,
              createElement(Review, { key: member, member }),
            ),
          ),
        );
      });
    }
    const getAlert = () => host.querySelector('[data-slot="merge-failure"]');
    const getMerge = () =>
      Array.from(
        host.querySelectorAll('[data-slot="data-apply-actions"] button'),
      ).find((button) => button.textContent === "Merge pull request");

    renderReview("member");
    await waitFor(() => getMerge() && !getMerge().disabled);
    assert.equal(getAlert(), null);
    assert.match(host.textContent, /Old Warehouse/);
    getMerge().click();
    await waitFor(() => host.textContent.includes("Loading data changes…"));
    assert.equal(getMerge(), undefined);
    assert.equal(getAlert(), null);
    recheck.resolve();
    await waitFor(() => getAlert() && getMerge() && !getMerge().disabled);
    const alert = getAlert();
    const retry = getMerge();
    assert.equal(alert.textContent, "Couldn't apply data to Warehouse.");
    assert.doesNotMatch(host.textContent, /old Warehouse/i);
    assert.ok(
      alert.compareDocumentPosition(retry) &
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );

    flushSync(() => {
      retry.click();
      retry.click();
    });
    await waitFor(() => requests.length >= 2);
    await waitFor(() => retry.disabled);
    const sent = [
      "pullRequest.merge",
      { pullRequestId: "the-pull", expectedDataVersion: 2 },
    ];
    assert.deepEqual(requests, [sent, sent]);
    assert.deepEqual(errors, ["", ""]);
    response.resolve();
    await waitFor(() => getMerge() && !getAlert());

    renderReview("reader");
    await waitFor(() => getMerge()?.disabled);
    assert.equal(getAlert(), null);
    assert.doesNotMatch(host.textContent, /Warehouse/);
    getMerge().click();
    assert.deepEqual(requests, [sent, sent]);
  } finally {
    response.resolve();
    recheck.resolve();
    // Let React finish the unmount before restoring the jsdom globals.
    const env = "IS_REACT_ACT_ENVIRONMENT";
    previous.push([env, Object.getOwnPropertyDescriptor(globalThis, env)]);
    Object.defineProperty(globalThis, env, { configurable: true, value: true });
    await act(() => root.unmount());
    client.clear();
    await nextTurn();
    await vite.close();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
