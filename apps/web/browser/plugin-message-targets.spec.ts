import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { layoutKey } from "../src/features/account/shell-storage";
import { pluginLocation } from "../src/features/plugins/location";
import { fixtureDatabase } from "./rdb-fixture";

// 07 AG-06: an app without a connected thread drafts into the conversation
// beside it, or into the self chat. `send: true` never sends from these.
const guest = `<!doctype html><meta charset="utf-8">
<button data-target="active">Draft beside</button>
<button data-target="new">Draft in self chat</button>
<output>Connecting</output><script>
const out = document.querySelector("output");
const send = (message) => parent.postMessage({jsonrpc:"2.0", ...message}, "*");
let next = 2;
addEventListener("message", ({source,data}) => {
  if (source !== parent || !data) return;
  if (data.id === 1 && data.result) {
    send({method:"ui/notifications/initialized"});
    out.textContent = "Ready";
  } else if (data.id > 1) out.textContent = data.result ? data.result.status : "Error";
  if (data.method === "ui/resource-teardown") send({id:data.id,result:{}});
});
for (const button of document.querySelectorAll("button"))
  button.onclick = () => {
    out.textContent = "Waiting";
    send({id:next++, method:"ui/message", params:{role:"user",
      content:[{type:"text",text:"Summarize " + button.dataset.target}],
      target:button.dataset.target, send:true}});
  };
send({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",
  appInfo:{name:"Message fixture",version:"1.0.0"},appCapabilities:{}}});
</script>`;

const pluginId = randomUUID();
const releaseId = randomUUID();
const resource = "ui://message/screen";

async function wireGuest(page: Page) {
  const session = await invoke(page.request, accountCommands.getSession, {});
  const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };
  await page.route("**/api/commands/plugin.*", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    const input = route.request().postDataJSON();
    if (name === pluginCommands.list.name)
      return route.fulfill({
        json: {
          plugins: [
            {
              id: pluginId,
              name: "message-fixture",
              displayName: "Message fixture",
              version: "1.0.0",
              description: "",
              icon: null,
              fileTypes: [],
              menu: [],
              entrypoints: [
                { type: "global", toolName: null, resourceUri: resource },
              ],
              envKeys: [],
              skillCount: 0,
              csp,
              runOn: null,
              status: "enabled",
              addedBy: session.member.id,
              builtIn: false,
              source: "project",
              canManage: false,
              activeReleaseId: releaseId,
              latestReleaseId: releaseId,
              updateAvailable: false,
            },
          ],
        },
      });
    if (name === pluginCommands.open.name)
      return route.fulfill({
        json: {
          viewId: randomUUID(),
          pluginId,
          releaseId,
          entrypoint: input.entrypoint,
          toolName: null,
          input: {},
          result: null,
          csp,
          resource: { uri: resource, mimeType: "text/html", text: guest },
          hostContext: {
            workspace: session.workspace,
            member: session.member,
            path: "/",
          },
        },
      });
    if (name === pluginCommands.viewStatus.name)
      return route.fulfill({
        json: {
          state: "active",
          writable: false,
          canComment: false,
          attachment: false,
        },
      });
    if (name === pluginCommands.closeView.name)
      return route.fulfill({ json: { ok: true } });
    return route.fallback();
  });
  return session;
}

test("07 AG-06: a Global app drafts beside itself or in the self chat and never sends", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
  });
  await setupAccounts(owner.request, member.request, modelProvider);
  const page = await owner.newPage();
  const session = await wireGuest(page);
  const channels = await invoke(
    owner.request,
    conversationCommands.listChannels,
    { joinedOnly: true },
  );
  const general = channels.find((channel) => channel.isDefault);
  if (!general) throw new Error("Missing the default channel");
  const unjoined = await invoke(
    member.request,
    conversationCommands.createChannel,
    { name: `member-only-${Date.now()}` },
  );
  const threadsBefore = (
    await invoke(owner.request, conversationCommands.listThreads, {
      channelId: general.id,
    })
  ).threads.length;
  const app = {
    ...pluginLocation({ pluginId, entrypoint: "global" }, "Message fixture"),
    scroll: 0,
  };
  const frame = (id: string, entry: object) => ({
    id,
    entries: [entry],
    index: 0,
  });
  const layout = (panes: Record<string, object>) => ({
    frames: Object.fromEntries(
      Object.entries(panes).map(([id, entry]) => [id, frame(id, entry)]),
    ),
    tabs: [
      {
        id: "main",
        panes: Object.keys(panes),
        selected: Object.keys(panes)[0],
        ratio: 0.5,
      },
    ],
    active: "main",
    focus: Object.keys(panes)[0],
    floating: [],
    dialog: null,
    drawers: {},
    visits: [],
    closed: [],
    collapsed: true,
    app: "home",
  });
  const key = layoutKey(session.workspace.id, session.member.id);
  // Seed the next layout before the shell mounts or writes its previous state.
  await page.route("**/__fixture_layout", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  const open = async (state: object) => {
    await page.goto("/__fixture_layout");
    await page.evaluate(
      ({ key, state }) => localStorage.setItem(key, JSON.stringify(state)),
      { key, state },
    );
    await page.goto("/");
  };
  const guestIn = (frameId: string) =>
    page
      .locator(`[data-frame="${frameId}"]`)
      .frameLocator("iframe")
      .frameLocator('iframe[title="Plugin content"]');
  const composerIn = (frameId: string) =>
    page.locator(
      `[data-frame="${frameId}"] [data-slot="composer-input"] [contenteditable="true"]`,
    );

  // active beside a joined channel: a draft only, with Drafted by.
  await open(
    layout({
      left: { kind: "channel", id: general.id, title: general.name, scroll: 0 },
      right: app,
    }),
  );
  await expect(guestIn("right").locator("output")).toHaveText("Ready");
  await guestIn("right").getByRole("button", { name: "Draft beside" }).click();
  await expect(guestIn("right").locator("output")).toHaveText("drafted");
  await expect(composerIn("left")).toHaveText("Summarize active");
  await expect(
    page.locator('[data-frame="left"]').getByText("Drafted by Message fixture"),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("active-channel-1424.png") });
  expect(
    (
      await invoke(owner.request, conversationCommands.listThreads, {
        channelId: general.id,
      })
    ).threads.length,
  ).toBe(threadsBefore);

  // new from the right pane: the self chat opens in the other frame.
  await guestIn("right")
    .getByRole("button", { name: "Draft in self chat" })
    .click();
  await expect(guestIn("right").locator("output")).toHaveText("drafted");
  await expect(composerIn("left")).toHaveText("Summarize new");
  await page.screenshot({ path: info.outputPath("new-self-chat-1424.png") });

  // A channel the member hasn't joined shows a notice bar: unavailable.
  await open(
    layout({
      left: {
        kind: "channel",
        id: unjoined.id,
        title: unjoined.name,
        scroll: 0,
      },
      right: app,
    }),
  );
  await expect(
    page.locator('[data-frame="left"]').getByRole("button", {
      name: "Join channel",
    }),
  ).toBeVisible();
  await expect(guestIn("right").locator("output")).toHaveText("Ready");
  await guestIn("right").getByRole("button", { name: "Draft beside" }).click();
  await expect(guestIn("right").locator("output")).toHaveText("unavailable");

  // A private thread that isn't an AI thread: the author's reply composer.
  const privateThread = await invoke(
    owner.request,
    conversationCommands.createThread,
    {
      channelId: general.id,
      body: "Private notes",
      visibility: "private",
    },
  );
  await open(
    layout({
      left: {
        kind: "thread",
        id: privateThread.id,
        title: "Private notes",
        scroll: 0,
      },
      right: app,
    }),
  );
  await expect(composerIn("left")).toBeEditable();
  await expect(guestIn("right").locator("output")).toHaveText("Ready");
  await guestIn("right").getByRole("button", { name: "Draft beside" }).click();
  await expect(guestIn("right").locator("output")).toHaveText("drafted");
  await expect(composerIn("left")).toHaveText("Summarize active");
  await expect(
    page.locator('[data-frame="left"]').getByText("Drafted by Message fixture"),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("private-thread-1424.png") });
  expect(
    (
      await invoke(owner.request, conversationCommands.listReplies, {
        threadId: privateThread.id,
      })
    ).threads.length,
  ).toBe(0);

  // A file without a comment channel yet: the first-comment field. Sending
  // creates the channel (fileComment.ensure).
  const db = await fixtureDatabase(workspaceDataDir);
  const projectId = randomUUID();
  const file = { projectId, path: "guides/notes.md" };
  try {
    await db`
      insert into work_system_internal.projects
        (id, workspace_id, name, identifier, repository, repository_id, default_branch, visibility, file_paths_indexed)
      values
        (${projectId}, ${session.workspace.id}, 'Message Docs', 'MSG', 'org/message-docs', 'repo-message-docs', 'main', 'public', true)
    `;
    // The default-branch path index makes the address readable before its first comment.
    await db`
      insert into work_system_internal.project_file_paths (project_id, path_hash, leaves)
      values (${projectId}, encode(sha256(convert_to(${file.path}, 'UTF8')), 'hex'), 1)
    `;
    await db`
      insert into work_system_internal.project_members (project_id, user_id, role)
      values (${projectId}, ${session.member.id}, 'owner')
    `;
    await db`
      insert into work_system_internal.project_repository_grants (project_id, member_id, login, state)
      values (${projectId}, ${session.member.id}, 'owner', 'granted')
    `;
  } finally {
    await db.end({ timeout: 5 });
  }
  await open(
    layout({
      left: {
        kind: "fileComments",
        id: JSON.stringify(file),
        title: "Comments",
        scroll: 0,
      },
      right: app,
    }),
  );
  await expect(composerIn("left")).toBeVisible();
  await expect(guestIn("right").locator("output")).toHaveText("Ready");
  await guestIn("right").getByRole("button", { name: "Draft beside" }).click();
  await expect(guestIn("right").locator("output")).toHaveText("drafted");
  await expect(composerIn("left")).toHaveText("Summarize active");
  await expect(
    page.locator('[data-frame="left"]').getByText("Drafted by Message fixture"),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("file-comments-1424.png") });
  expect(
    (await invoke(owner.request, fileCommentCommands.get, file)).channelId,
  ).toBeNull();
  await page
    .locator('[data-frame="left"]')
    .getByRole("button", { name: "Send", exact: true })
    .click();
  // The draft remains visible while thread.create commits the first comment.
  await expect
    .poll(
      async () =>
        (await invoke(owner.request, fileCommentCommands.get, file))
          .threadCount,
    )
    .toBe(1);
  const { channelId } = await invoke(
    owner.request,
    fileCommentCommands.get,
    file,
  );
  if (!channelId) throw new Error("Missing the first comment's channel");
  const posts = await invoke(owner.request, conversationCommands.listThreads, {
    channelId,
  });
  expect(posts.threads.map((post) => post.body)).toEqual(["Summarize active"]);

  // Alone in the tab: active falls back to the self chat on the right.
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 920 });
    await open(layout({ solo: app }));
    await expect(guestIn("solo").locator("output")).toHaveText("Ready");
    await guestIn("solo").getByRole("button", { name: "Draft beside" }).click();
    await expect(guestIn("solo").locator("output")).toHaveText("drafted");
    await expect(
      page.locator('[data-slot="composer-input"] [contenteditable="true"]'),
    ).toContainText("Summarize active");
    await page.screenshot({ path: info.outputPath(`solo-${width}.png`) });
  }
  await owner.close();
  await member.close();
});
