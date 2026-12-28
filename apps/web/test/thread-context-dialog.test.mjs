import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

const dialog = () => document.querySelector('[role="dialog"]');
const warning = () => document.querySelector('[role="alertdialog"]');
const field = () => dialog()?.querySelector("textarea");
const buttons = (name, root = dialog()) =>
  [...(root?.querySelectorAll("button") ?? [])].filter(
    (node) =>
      node.textContent.trim() === name ||
      node.getAttribute("aria-label") === name,
  );
const button = (name, root) => buttons(name, root)[0];
const text = () => dialog()?.textContent ?? "";
async function until(condition) {
  const end = Date.now() + 3500;
  while (!condition()) {
    assert.ok(
      Date.now() < end,
      `Waiting for ${condition}. Active: ${document.activeElement?.outerHTML.slice(0, 240)}. Dialog: ${text()}`,
    );
    await delay(10);
  }
}

async function setup(t) {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "https://workspace.example.test",
    pretendToBeVisual: true,
  });
  for (const name of [
    "window",
    "document",
    "location",
    "localStorage",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "Element",
    "Node",
    "NodeFilter",
    "ShadowRoot",
    "MutationObserver",
    "DOMRect",
    "Event",
    "CustomEvent",
    "PointerEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "customElements",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "AbortController",
    "AbortSignal",
  ])
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: dom.window[name],
    });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  const { createElement: h } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  // Use Vite's in-process TSX/CSS loader only. No HTTP, WebSocket or watcher.
  const loader = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  assert.equal(loader.httpServer, null);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await loader.close();
    dom.window.close();
  });
  const { ThreadContext } = await loader.ssrLoadModule(
    "/src/features/conversations/thread-context.tsx",
  );
  const { TooltipProvider } = await loader.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const { CommandError } = await loader.ssrLoadModule("/src/api.ts");
  const { historyAccessChanged } = await loader.ssrLoadModule(
    "/src/history-access.ts",
  );
  const { useConversationEvents } = await loader.ssrLoadModule(
    "/src/features/conversations/data.ts",
  );
  let socket;
  globalThis.WebSocket = class {
    constructor() {
      socket = this;
    }
    close() {}
  };
  function Mounted(props) {
    useConversationEvents(props);
    return h(ThreadContext, props);
  }
  function mount(props) {
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(TooltipProvider, null, h(Mounted, props)),
      ),
    );
  }
  return {
    user,
    client,
    CommandError,
    mount,
    unmount: () => flushSync(() => root.render(null)),
    recheck: () => window.dispatchEvent(new Event(historyAccessChanged)),
    notify: (type, payload = {}) =>
      socket.onmessage({ data: JSON.stringify({ type, payload }) }),
    disconnect: () => socket.onclose({ code: 4401 }),
  };
}

const session = {
  member: { id: "author", name: "Alex", role: "member", active: true },
  workspace: { id: "team" },
};
const time = "2026-12-02T10:15:00Z";
const initial = {
  preceding: "**Daily review**",
  body: "A concise report",
  following: "Read the two notes",
};
function sample() {
  const values = { ...initial };
  const edited = new Set(["preceding", "body"]);
  const writes = [];
  const calls = [];
  const destinations = [];
  const state = {
    access: true,
    canPost: true,
    failRead: false,
    failRefresh: false,
    failWrite: false,
    closed: 0,
  };
  function result(threadId, part) {
    const summary = values[part];
    const saved = summary && {
      summary,
      editedBy: edited.has(part) ? "author" : null,
      updatedAt: time,
      ...(part === "preceding" && { sources: ["root"], changesSinceEdit: 1 }),
    };
    const row = {
      kind: !saved ? "original" : edited.has(part) ? "edited" : "summary",
      text: summary ?? "Original report",
      threadIds:
        part === "following"
          ? ["first", "second"]
          : [part === "body" ? threadId : "root"],
      at: time,
    };
    const more =
      part === "preceding"
        ? [
            {
              kind: "change",
              text: "Use the revised sample.",
              afterEdit: true,
              author: "Writer",
              at: time,
              threadIds: ["root"],
            },
            {
              kind: "summary",
              text: "Shared evidence",
              shared: true,
              threadIds: ["other"],
            },
            {
              kind: "removed",
              text: "Never show removed text",
              author: "Hidden author",
              threadIds: ["gone"],
            },
          ]
        : part === "following"
          ? [
              {
                kind: "original",
                text: "An independent note",
                author: "Alex",
                at: time,
                threadIds: ["later"],
                private: true,
              },
            ]
          : [];
    const rows = state.empty
      ? []
      : [row, ...more.filter((item) => !state.revoked || !item.shared)];
    return {
      threadId,
      sections: { [part]: rows },
      summaries: { [part]: state.empty ? null : saved },
      [part]: '<thread id="internal">Never display this</thread>',
    };
  }
  const props = {
    session,
    threadId: "chosen",
    channelId: "room",
    navigate: (location) => destinations.push(location),
    onClose() {
      state.closed++;
    },
    async command({ name }, input, signal) {
      calls.push({ name, input, signal });
      switch (name) {
        case "member.list":
          return { members: [session.member] };
        case "channel.get":
          return {
            id: input.channelId,
            name: "Room",
            joined: true,
            canPost: state.canPost,
            archived: false,
          };
        case "thread.get":
          return {
            thread: {
              id: input.threadId,
              channelId: "room",
              parentThreadId: "root",
            },
            ancestors: [
              {
                channelId: "room",
                id: "root",
                body: "Original goal\n\nBackground",
              },
            ],
          };
        case "context.getThread": {
          assert.equal(input.parts.length, 1);
          const part = input.parts[0];
          if (state.readGate) return state.readGate.promise;
          if (state.failRead) throw Error("Transport failure");
          if (!state.access) throw state.denied;
          return result(input.threadId, part);
        }
        case "context.refresh":
          return {
            state: state.failRefresh ? "unavailable" : "ready",
            updatedAt: time,
          };
        case "context.editThread": {
          writes.push(input);
          if (state.writeGate) await state.writeGate.promise;
          if (state.failWrite) throw Error("Sensitive server details");
          if (input.reset) edited.delete(input.part);
          else edited.add(input.part);
          values[input.part] = input.reset ? "Rebuilt report" : input.summary;
          return input.reset
            ? null
            : result(input.threadId, input.part).summaries[input.part];
        }
        default:
          throw Error(`Unexpected call ${name}`);
      }
    },
  };
  return { props, state, values, writes, calls, destinations, result };
}

test("Thread context dialog", async (t) => {
  const {
    mount,
    unmount,
    user,
    client,
    notify,
    disconnect,
    CommandError,
    recheck,
  } = await setup(t);
  const click = async (name, scope = dialog) => {
    await until(() => button(name, scope()));
    await user.click(button(name, scope()));
  };
  async function typeDraft(value) {
    await click("Edit");
    await until(() => field() && field() === document.activeElement);
    await user.clear(field());
    await user.type(field(), value);
  }
  async function reset(part) {
    await click("Reset");
    await until(
      () => warning() && document.activeElement === button("Cancel", warning()),
    );
    assert.ok(warning().textContent.includes(`Reset ${part}?`));
    await click("Reset", warning);
  }
  t.afterEach(clean);
  async function clean() {
    unmount();
    await until(
      () => !dialog() && client.getQueryCache().getAll().length === 0,
    );
  }

  await t.test(
    "keeps distinct drafts, confirms discard, freezes Save and restores focus on failure and success",
    async () => {
      const { props, state, writes, values } = sample();
      mount(props);
      await until(() => text().includes("Daily review"));
      assert.equal(
        dialog().querySelector("strong").textContent,
        "Daily review",
      );
      assert.match(text(), /Edited by Alex/);
      assert.match(text(), /1 change since edit/);
      assert.match(text(), /Shared original/);
      assert.doesNotMatch(text(), /Never|Hidden author|<thread/);
      await click("Edit");
      assert.equal(field().value, initial.preceding);
      await user.clear(field());
      await user.type(field(), "Keep reviews daily");
      await click("Replies");
      await until(() => text().includes("Summary of 2 replies"));
      assert.match(text(), /Replies outside this summary/);
      assert.match(text(), /Private/);
      await typeDraft("Two confirmed notes");
      assert.equal(
        dialog().querySelectorAll('[aria-description="Unsaved changes"]')
          .length,
        2,
      );
      await user.keyboard("{Escape}");
      await until(
        () =>
          warning() &&
          document.activeElement === button("Keep editing", warning()),
      );
      assert.match(warning().textContent, /Earlier and Replies/);
      await user.keyboard("{Escape}");
      await until(() => !warning() && field()?.value === "Two confirmed notes");
      button("Replies").focus();
      for (const tab of ["Body", "Earlier"]) {
        await user.keyboard("{ArrowLeft}");
        await until(() => button(tab).getAttribute("aria-selected") === "true");
        assert.equal(document.activeElement, button(tab));
      }
      await until(() => field()?.value === "Keep reviews daily");
      assert.equal(document.activeElement, button("Earlier"));
      state.failWrite = true;
      await click("Save");
      await until(
        () =>
          text().includes("Your draft is still here.") &&
          document.activeElement === field(),
      );
      assert.equal(field().value, "Keep reviews daily");
      assert.doesNotMatch(text(), /Sensitive/);
      state.failWrite = false;
      state.writeGate = Promise.withResolvers();
      await click("Save");
      await until(() => field()?.readOnly);
      assert.equal(button("Body").getAttribute("aria-disabled"), "true");
      await click("Body");
      await user.keyboard("{Enter}");
      assert.equal(button("Earlier").getAttribute("aria-selected"), "true");
      assert.equal(button("Cancel").disabled, true);
      await user.keyboard("{Escape}");
      assert.ok(dialog() && !warning());
      notify("context.threadUpdated", { threadId: props.threadId });
      state.writeGate.resolve();
      await until(() => !field() && text().includes("Keep reviews daily"));
      assert.equal(document.activeElement, button("Edit"));
      assert.deepEqual(writes.at(-1), {
        threadId: "chosen",
        part: "preceding",
        summary: "Keep reviews daily",
      });
      assert.equal(values.following, initial.following);
      await click("Replies");
      await until(() => field()?.value === "Two confirmed notes");
      await click("Cancel");
      await click("Earlier");
      await until(() => text().includes("Keep reviews daily"));
      await click("Reset");
      await until(
        () =>
          warning() && document.activeElement === button("Cancel", warning()),
      );
      await user.keyboard("{Escape}");
      await until(
        () => !warning() && document.activeElement === button("Reset"),
      );
      state.failWrite = true;
      await reset("Earlier");
      await until(
        () =>
          text().includes("Your edit is unchanged.") &&
          document.activeElement === button("Reset"),
      );
      assert.match(text(), /Keep reviews daily/);
      state.failWrite = false;
      await reset("Earlier");
      await until(
        () =>
          text().includes("Rebuilt report") &&
          document.activeElement === button("Edit"),
      );
      assert.deepEqual(writes.at(-1), {
        threadId: "chosen",
        part: "preceding",
        reset: true,
      });
      const writeCount = writes.length;
      await typeDraft("Local changes");
      await user.keyboard("{Escape}");
      await click("Discard", warning);
      await until(() => !dialog());
      assert.equal(writes.length, writeCount);
      await until(() => client.getQueryCache().getAll().length === 0);
    },
  );

  await t.test(
    "refresh preserves the edit, retry is singular, and empty and viewer states have no writes",
    async () => {
      const { props, state, writes, calls } = sample();
      state.failRead = true;
      mount(props);
      await until(() => button("Try again"));
      assert.equal(buttons("Try again").length, 1);
      assert.equal(button("Refresh"), undefined);
      state.failRead = false;
      await click("Try again");
      await until(() => button("Edit"));
      state.failRefresh = true;
      await click("Refresh");
      await until(() => button("Try again"));
      assert.equal(buttons("Try again").length, 1);
      assert.equal(button("Refresh"), undefined);
      assert.match(text(), /Last successful update/);
      assert.match(text(), /Daily review/);
      state.failRefresh = false;
      await click("Try again");
      await until(() => button("Edit"));
      assert.equal(
        calls.filter((call) => call.name === "context.refresh").length,
        2,
      );
      assert.match(text(), /Edited by Alex/);
      state.empty = true;
      await click("Replies");
      await until(() => text().includes("No replies yet."));
      assert.equal(button("Edit"), undefined);
      state.empty = false;
      state.canPost = false;
      recheck();
      await click("Earlier");
      await until(() => text().includes("Daily review"));
      assert.equal(button("Edit"), undefined);
      assert.equal(button("Reset"), undefined);
      assert.deepEqual(writes, []);
    },
  );

  await t.test(
    "routes only explicit authorized source clicks and never reads posts per excerpt",
    async () => {
      const { props, destinations, calls } = sample();
      mount(props);
      await until(() => text().includes("Shared evidence"));
      assert.equal(buttons("Open post").length, 2);
      await click("Replies");
      await until(() => button("Open replies"));
      assert.deepEqual(
        calls
          .filter((call) => call.name === "thread.get")
          .map((call) => call.input.threadId),
        ["chosen"],
      );
      assert.deepEqual(
        calls
          .filter((call) => call.name === "context.getThread")
          .map((call) => call.input),
        [
          { threadId: "chosen", parts: ["preceding"], preview: true },
          { threadId: "chosen", parts: ["following"], preview: true },
        ],
      );
      assert.deepEqual(destinations, []);
      await click("Open replies");
      await until(() => !dialog());
      assert.deepEqual(destinations, [{ kind: "thread", id: "first" }]);
    },
  );

  await t.test(
    "uses the selected Body or Replies for reset and preserves the other part and reply membership",
    async () => {
      const { props, values, writes } = sample();
      mount(props);
      await until(() => button("Edit"));
      await click("Body");
      await until(() => text().includes(initial.body));
      await reset("Body");
      await until(() => text().includes("Rebuilt report"));
      assert.deepEqual(writes.at(-1), {
        threadId: "chosen",
        part: "body",
        reset: true,
      });
      await click("Replies");
      await until(() => text().includes(initial.following));
      await typeDraft("Review both notes");
      await click("Save");
      await until(() => !field() && text().includes("Review both notes"));
      assert.match(text(), /Edited by Alex/);
      assert.match(text(), /Summary of 2 replies/);
      assert.match(text(), /An independent note/);
      assert.ok(button("Open replies"));
      await reset("Replies");
      await until(() => text().includes("Rebuilt report"));
      assert.deepEqual(writes.at(-1), {
        threadId: "chosen",
        part: "following",
        reset: true,
      });
      assert.equal(values.preceding, initial.preceding);
      assert.equal(values.body, "Rebuilt report");
    },
  );

  await t.test(
    "late reads cannot cross branches, principals or workspace connections",
    async () => {
      const { props, state, calls, result } = sample();
      state.readGate = Promise.withResolvers();
      const gate = state.readGate;
      mount(props);
      await until(() =>
        calls.some((call) => call.name === "context.getThread"),
      );
      const late = result("chosen", "preceding");
      late.sections.preceding[0].text = "Prior branch";
      state.readGate = null;
      const other = { ...props, threadId: "other" };
      mount(other);
      await until(() => text().includes("Daily review"));
      gate.resolve(late);
      await delay(30);
      assert.equal(
        calls.find((call) => call.name === "context.getThread").signal.aborted,
        true,
      );
      assert.doesNotMatch(text(), /Prior branch/);
      await typeDraft("Branch only");
      mount(props);
      await until(() => !field() && button("Edit"));
      await typeDraft("Private draft");
      const next = {
        ...props,
        session: { ...session, member: { ...session.member, id: "reader" } },
      };
      mount(next);
      await until(() => !field() && button("Edit"));
      await typeDraft("Same origin only");
      window.workSystemWorkspaces = { origin: "https://new.example.test" };
      mount(next);
      await until(() => !field() && button("Edit"));
      assert.equal(
        dialog().querySelectorAll('[aria-description="Unsaved changes"]')
          .length,
        0,
      );
      delete window.workSystemWorkspaces;
    },
  );

  await t.test(
    "revocation hides shared sources immediately, ignores a delayed response and closes on denial",
    async () => {
      const { props, state, calls, result } = sample();
      mount(props);
      await until(() => text().includes("Shared evidence"));
      state.readGate = Promise.withResolvers();
      const gate = state.readGate;
      const late = result("chosen", "preceding");
      const count = calls.length;
      recheck();
      await until(
        () => calls.length > count && !text().includes("Shared evidence"),
      );
      state.revoked = true;
      state.readGate = null;
      notify("channel.memberLeft", {
        memberId: session.member.id,
        channelId: "relay",
      });
      await until(() => text().includes("Daily review"));
      gate.resolve(late);
      await delay(60);
      assert.doesNotMatch(text(), /Shared evidence/);
      assert.ok(
        !JSON.stringify(client.getQueriesData({})).includes("Shared evidence"),
      );
      state.access = false;
      state.denied = new CommandError("forbidden", "Never render this", 403);
      recheck();
      await until(() => state.closed && !dialog());
      assert.doesNotMatch(
        document.body.textContent,
        /Never render|Daily review/,
      );
    },
  );

  await t.test(
    "unrelated activity retains input, loss of write access clears drafts and a lost socket closes the dialog",
    async () => {
      const { props, state } = sample();
      mount(props);
      await until(() => button("Edit"));
      await typeDraft("Do not discard this");
      notify("thread.updated", { threadId: "unrelated" });
      await delay(100);
      assert.equal(field()?.value, "Do not discard this");
      state.canPost = false;
      notify("channel.updated", { channelId: "room" });
      await until(() => !field() && text().includes("Daily review"));
      assert.equal(button("Edit"), undefined);
      state.canPost = true;
      recheck();
      await until(() => button("Edit"));
      await click("Edit");
      assert.equal(field().value, initial.preceding);
      disconnect();
      await until(() => !dialog() && state.closed);
    },
  );
});
