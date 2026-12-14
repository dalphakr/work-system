import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  applyConversationLink,
  dropConversationLink,
  pasteMarkdownOrConversationLink,
} from "../../../packages/editor/src/conversation-links.ts";
import {
  readDocument,
  writeDocument,
} from "../../../packages/editor/src/document.ts";
import { conversationLinkResolver } from "../src/features/conversations/conversation-link-resolver.ts";

const requireFromEditor = createRequire(
  new URL("../../../packages/editor/package.json", import.meta.url),
);
const { Schema } = await import(
  pathToFileURL(requireFromEditor.resolve("@tiptap/pm/model")).href
);
const { EditorState, TextSelection } = await import(
  pathToFileURL(requireFromEditor.resolve("@tiptap/pm/state")).href
);

const ORIGIN = "https://workspace.test";
const IDS = {
  publicChannel: "00000000-0000-4000-8000-000000000001",
  dmChannel: "00000000-0000-4000-8000-000000000002",
  groupDmChannel: "00000000-0000-4000-8000-000000000003",
  selfChannel: "00000000-0000-4000-8000-000000000004",
  hiddenChannel: "00000000-0000-4000-8000-000000000005",
  publicThread: "10000000-0000-4000-8000-000000000001",
  privateThread: "10000000-0000-4000-8000-000000000002",
  privateAncestorReply: "10000000-0000-4000-8000-000000000003",
  dmThread: "10000000-0000-4000-8000-000000000004",
  groupDmThread: "10000000-0000-4000-8000-000000000005",
  selfThread: "10000000-0000-4000-8000-000000000006",
  missingThread: "10000000-0000-4000-8000-000000000007",
  deletedThread: "10000000-0000-4000-8000-000000000008",
  failingThread: "10000000-0000-4000-8000-000000000009",
};

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: { sourceBlock: { default: null } },
    },
    codeBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      attrs: {
        sourceBlock: { default: null },
        language: { default: null },
        meta: { default: null },
      },
    },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true, selectable: false },
  },
  marks: {
    bold: {},
    italic: {},
    code: {},
    link: { attrs: { href: {}, title: { default: null } } },
  },
});

function createEditor(initial = "") {
  const doc = schema.nodeFromJSON(readDocument(initial).content);
  const emitter = new EventEmitter();
  const editor = Object.assign(emitter, {
    schema,
    state: EditorState.create({ schema, doc }),
    isDestroyed: false,
    isActive(name) {
      const { $from, empty, from, to } = editor.state.selection;
      if (schema.nodes[name]) return $from.parent.type.name === name;
      if (schema.marks[name]) {
        if (empty) {
          return (editor.state.storedMarks ?? $from.marks()).some(
            (mark) => mark.type.name === name,
          );
        }
        return editor.state.doc.rangeHasMark(from, to, schema.marks[name]);
      }
      return false;
    },
    view: {
      dispatch(tr) {
        editor.state = editor.state.apply(tr);
        emitter.emit("transaction", { transaction: tr });
      },
    },
    commands: {
      setLink({ href }) {
        const { from, to } = editor.state.selection;
        editor.view.dispatch(
          editor.state.tr.addMark(
            from,
            to,
            schema.marks.link.create({ href, title: null }),
          ),
        );
        return true;
      },
    },
    destroy() {
      editor.isDestroyed = true;
      emitter.emit("destroy");
    },
    markdown() {
      return writeDocument(readDocument(""), editor.state.doc);
    },
    select(from, to = from) {
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, from, to),
        ),
      );
    },
  });
  return editor;
}

function makeThread(overrides) {
  return {
    id: IDS.publicThread,
    channelId: IDS.publicChannel,
    parentThreadId: null,
    rootId: IDS.publicThread,
    authorId: "member-1",
    body: "Default body",
    authorAgent: null,
    isFollowing: false,
    savedState: null,
    agentPostKind: null,
    type: "thread",
    isPrivate: false,
    sendToChannel: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    publishedAt: "2026-12-01T00:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    source: null,
    shared: false,
    sourceDeleted: false,
    replyCount: 0,
    shareCount: 0,
    reactions: [],
    ...overrides,
  };
}

function makeChannel(id, type) {
  return {
    id,
    name: type,
    description: "",
    memberCount: 2,
    participants: [],
    unreadNotifications: 0,
    canPost: true,
    notificationLevel: "all",
    unreadCount: 0,
    type,
    projectId: null,
    folderPath: "",
    isDefault: false,
    joined: true,
    archived: false,
    unread: false,
    lastReadAt: null,
    creatorId: "member-1",
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

function createServer({ gate } = {}) {
  const channels = new Map([
    [IDS.publicChannel, makeChannel(IDS.publicChannel, "workspace")],
    [IDS.dmChannel, makeChannel(IDS.dmChannel, "dm")],
    [IDS.groupDmChannel, makeChannel(IDS.groupDmChannel, "group_dm")],
    [IDS.selfChannel, makeChannel(IDS.selfChannel, "self")],
  ]);
  const threads = new Map([
    [
      IDS.publicThread,
      {
        thread: makeThread({
          id: IDS.publicThread,
          channelId: IDS.publicChannel,
          body: "**Launch plan** for Q4\nSecond line",
        }),
        ancestors: [],
      },
    ],
    [
      IDS.privateThread,
      {
        thread: makeThread({
          id: IDS.privateThread,
          channelId: IDS.publicChannel,
          body: "Secret private draft",
          isPrivate: true,
        }),
        ancestors: [],
      },
    ],
    [
      IDS.privateAncestorReply,
      {
        thread: makeThread({
          id: IDS.privateAncestorReply,
          channelId: IDS.publicChannel,
          parentThreadId: IDS.privateThread,
          rootId: IDS.privateThread,
          body: "Reply under private parent",
          isPrivate: false,
        }),
        ancestors: [
          makeThread({
            id: IDS.privateThread,
            channelId: IDS.publicChannel,
            body: "Secret private parent",
            isPrivate: true,
          }),
        ],
      },
    ],
    [
      IDS.dmThread,
      {
        thread: makeThread({
          id: IDS.dmThread,
          channelId: IDS.dmChannel,
          body: "Private DM message",
        }),
        ancestors: [],
      },
    ],
    [
      IDS.groupDmThread,
      {
        thread: makeThread({
          id: IDS.groupDmThread,
          channelId: IDS.groupDmChannel,
          body: "Group DM discussion",
        }),
        ancestors: [],
      },
    ],
    [
      IDS.selfThread,
      {
        thread: makeThread({
          id: IDS.selfThread,
          channelId: IDS.selfChannel,
          body: "Personal note to self",
        }),
        ancestors: [],
      },
    ],
    [
      IDS.deletedThread,
      {
        thread: makeThread({
          id: IDS.deletedThread,
          channelId: IDS.publicChannel,
          body: "Deleted text",
          deletedAt: "2026-12-01T01:00:00.000Z",
        }),
        ancestors: [],
      },
    ],
  ]);

  const calls = [];
  async function command(def, input) {
    calls.push({ name: def.name, input });
    if (gate) await gate();
    if (def.name === "navigation.checkLocations") {
      return {
        readable: input.locations.map((loc) => {
          if (loc.id === IDS.failingThread) throw new Error("network down");
          if (loc.kind === "thread") return threads.has(loc.id);
          if (loc.kind === "channel") return channels.has(loc.id);
          return false;
        }),
      };
    }
    if (def.name === "thread.get") {
      const entry = threads.get(input.threadId);
      if (!entry) throw new Error("not_found");
      return { ...entry, privateReplyCount: 0 };
    }
    if (def.name === "channel.get") {
      const channel = channels.get(input.channelId);
      if (!channel) throw new Error("not_found");
      return channel;
    }
    throw new Error(`unexpected command: ${def.name}`);
  }
  return { command, calls };
}

const transfer = (data) => ({ getData: (type) => data[type] ?? "" });
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

test("T-10 & D-44: public threads resolve to first line across all address forms, while private, private-ancestor, DM, group DM, self, missing, deleted, and failed links save Private conversation", async () => {
  const { command, calls } = createServer();
  const resolveLink = conversationLinkResolver({ origin: ORIGIN, command });

  for (const url of [
    `${ORIGIN}/threads/${IDS.publicThread}`,
    `${ORIGIN}/#/thread/${IDS.publicThread}`,
    `/#/thread/${IDS.publicThread}`,
    `thread://${IDS.publicThread}`,
  ]) {
    const editor = createEditor();
    assert.equal(
      pasteMarkdownOrConversationLink(
        editor,
        transfer({ "text/plain": url }),
        resolveLink,
      ),
      true,
    );
    assert.equal(
      editor.markdown(),
      `[Private conversation](thread://${IDS.publicThread})`,
    );
    await flush();
    assert.equal(
      editor.markdown(),
      `[Launch plan for Q4](thread://${IDS.publicThread})`,
    );
  }

  for (const [label, threadId] of [
    ["private thread", IDS.privateThread],
    ["reply with private ancestor", IDS.privateAncestorReply],
    ["DM thread", IDS.dmThread],
    ["group DM thread", IDS.groupDmThread],
    ["self chat thread", IDS.selfThread],
    ["unreadable or missing thread", IDS.missingThread],
    ["deleted thread", IDS.deletedThread],
    ["failed check", IDS.failingThread],
  ]) {
    const editor = createEditor();
    pasteMarkdownOrConversationLink(
      editor,
      transfer({
        "text/plain": `[Leaked title](${ORIGIN}/threads/${threadId})`,
      }),
      resolveLink,
    );
    await flush();
    assert.equal(
      editor.markdown(),
      `[Private conversation](thread://${threadId})`,
      label,
    );
  }

  // Unreadable/missing thread stops at checkLocations without calling thread.get.
  assert.equal(
    calls.some(
      (call) =>
        call.name === "thread.get" && call.input.threadId === IDS.missingThread,
    ),
    false,
  );
});

test("D-44: DM, group DM, and self channel addresses keep their URL with Private conversation text; public channel, external, and other-server URLs keep normal behavior", async () => {
  const { command } = createServer();
  const resolveLink = conversationLinkResolver({ origin: ORIGIN, command });

  for (const url of [
    `${ORIGIN}/#/channel/${IDS.dmChannel}`,
    `/#/channel/${IDS.dmChannel}`,
    `${ORIGIN}/#/channel/${IDS.groupDmChannel}`,
    `${ORIGIN}/#/channel/${IDS.selfChannel}`,
    `${ORIGIN}/#/channel/${IDS.hiddenChannel}`,
  ]) {
    const editor = createEditor();
    pasteMarkdownOrConversationLink(
      editor,
      transfer({ "text/plain": url }),
      resolveLink,
    );
    await flush();
    assert.equal(editor.markdown(), `[Private conversation](${url})`);
  }

  // Public channel restores original URL / link text.
  const pubUrl = `${ORIGIN}/#/channel/${IDS.publicChannel}`;
  const barePublic = createEditor();
  pasteMarkdownOrConversationLink(
    barePublic,
    transfer({ "text/plain": pubUrl }),
    resolveLink,
  );
  assert.equal(barePublic.markdown(), `[Private conversation](${pubUrl})`);
  await flush();
  assert.equal(barePublic.markdown(), `<${pubUrl}>`);

  const labeledPublic = createEditor();
  pasteMarkdownOrConversationLink(
    labeledPublic,
    transfer({ "text/plain": `[#general](${pubUrl})` }),
    resolveLink,
  );
  await flush();
  assert.equal(labeledPublic.markdown(), `[#general](${pubUrl})`);

  // External and other-server URLs are untouched.
  for (const url of [
    "https://example.com/page",
    `https://other.workspace.test/threads/${IDS.publicThread}`,
    `https://other.workspace.test/#/channel/${IDS.dmChannel}`,
  ]) {
    const editor = createEditor();
    pasteMarkdownOrConversationLink(
      editor,
      transfer({ "text/plain": url }),
      resolveLink,
    );
    await flush();
    assert.equal(editor.markdown(), `<${url}>`);
  }
});

test("sending before resolution finishes stores Private conversation, and user edits or drop/link-command preserve invariants", async () => {
  const gate = Promise.withResolvers();
  const { command } = createServer({ gate: () => gate.promise });
  const resolveLink = conversationLinkResolver({ origin: ORIGIN, command });

  // Send before resolution completes.
  const sending = createEditor();
  pasteMarkdownOrConversationLink(
    sending,
    transfer({ "text/plain": `${ORIGIN}/threads/${IDS.publicThread}` }),
    resolveLink,
  );
  const sentBody = sending.markdown();
  assert.equal(
    sentBody,
    `[Private conversation](thread://${IDS.publicThread})`,
  );
  sending.destroy();

  // User edits link text before resolution finishes.
  const edited = createEditor();
  pasteMarkdownOrConversationLink(
    edited,
    transfer({ "text/plain": `${ORIGIN}/threads/${IDS.publicThread}` }),
    resolveLink,
  );
  edited.select(8, 21);
  edited.view.dispatch(edited.state.tr.insertText(" edited"));

  // Drag & drop of a public thread and Mod-K of a DM channel.
  const dropped = createEditor("Check  now");
  dropConversationLink(
    dropped,
    transfer({ "text/uri-list": `${ORIGIN}/threads/${IDS.publicThread}\r\n` }),
    7,
    resolveLink,
  );
  assert.equal(
    dropped.markdown(),
    `Check [Private conversation](thread://${IDS.publicThread}) now`,
  );

  const linkCmd = createEditor();
  applyConversationLink(
    linkCmd,
    `${ORIGIN}/#/channel/${IDS.dmChannel}`,
    "",
    resolveLink,
  );
  assert.equal(
    linkCmd.markdown(),
    `[Private conversation](${ORIGIN}/#/channel/${IDS.dmChannel})`,
  );

  gate.resolve();
  await flush();

  assert.equal(
    edited.markdown(),
    `[Private edited](thread://${IDS.publicThread})`,
  );
  assert.equal(
    dropped.markdown(),
    `Check [Launch plan for Q4](thread://${IDS.publicThread}) now`,
  );
  assert.equal(
    linkCmd.markdown(),
    `[Private conversation](${ORIGIN}/#/channel/${IDS.dmChannel})`,
  );
});

test("DB-12: pasting a Table or composite row keeps its workspace URL and a neutral stored label", async () => {
  const { command } = createServer();
  const resolve = conversationLinkResolver({
    origin: ORIGIN,
    command,
    postedData: true,
  });
  const table = `${ORIGIN}/data/workspace/schemas/sales/tables/order%20items`;
  for (const href of [
    table,
    `${table}?branch=FLOW-001&row=25,100%25%20off%2C%20now`,
  ]) {
    const editor = createEditor();
    assert.equal(
      pasteMarkdownOrConversationLink(
        editor,
        transfer({ "text/plain": href }),
        resolve,
      ),
      true,
    );
    await flush();
    const stored = readDocument(editor.markdown()).content.content[0]
      .content[0];
    assert.equal(stored.text, "Table");
    assert.equal(stored.marks[0].attrs.href, href);
  }
  assert.equal(resolve(table.replace(ORIGIN, "https://other.test")), undefined);
  assert.equal(resolve(`${table}/comments`), undefined);
});

test("EN-07: pasted Entity keys keep their URL and a neutral stored label", async () => {
  const { command, calls } = createServer();
  const resolve = conversationLinkResolver({
    origin: ORIGIN,
    command,
    postedData: true,
  });
  const entity = `${ORIGIN}/data/workspace/entities/customer`;
  for (const href of [
    `${entity}/keys/7`,
    `${entity}/keys/25,100%25%20off%2C%20now?branch=FLOW-001`,
  ]) {
    const editor = createEditor();
    assert.equal(
      pasteMarkdownOrConversationLink(
        editor,
        transfer({ "text/plain": href }),
        resolve,
      ),
      true,
    );
    await flush();
    const stored = readDocument(editor.markdown()).content.content[0]
      .content[0];
    assert.equal(stored.text, "Entity");
    assert.equal(stored.marks[0].attrs.href, href);
  }
  assert.equal(resolve(entity), undefined);
  assert.equal(
    resolve(`${entity.replace(ORIGIN, "https://other.test")}/keys/7`),
    undefined,
  );
  assert.deepEqual(calls, []);
});
