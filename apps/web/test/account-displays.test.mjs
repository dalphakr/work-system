import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("account and registration states", async (t) => {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "location",
    "Element",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLFormElement",
    "FileReader",
    "Node",
    "ShadowRoot",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
    "MutationObserver",
    "localStorage",
    "customElements",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { act, createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const client = new QueryClient({
    defaultOptions: { mutations: { gcTime: Infinity } },
  });
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  const host = document.getElementById("app");
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const render = (component, props) =>
    act(async () => {
      root.render(h(QueryClientProvider, { client }, h(component, props)));
    });
  const all = (selector) => Array.from(host.querySelectorAll(selector));
  const button = (label) => all("button").find((b) => b.textContent === label);
  // Wait for React Query to notify observers, including pending states.
  const waitFor = async (ready) => {
    const until = Date.now() + 2000;
    while (!ready() && Date.now() < until) await act(async () => delay(5));
    assert.ok(ready(), "Request did not reach the expected state");
  };

  await t.test(
    "A-10/63: edit the prefilled failed address and retry without opening a different registration",
    async () => {
      const { DesktopAddWorkspace } = await vite.ssrLoadModule(
        "/src/features/account/add-workspace.tsx",
      );
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      const calls = [];
      const corrected = "https://new.example.com";
      await render(DesktopAddWorkspace, {
        initialError: "unreachable",
        initialAddress: "https://old.example.com",
        connect: async (address) => {
          calls.push(address);
          if (calls.length === 1) throw { code: "not_work_system" };
        },
      });
      const input = host.querySelector("input");
      assert.match(host.textContent, /Couldn't reach this server/);
      await act(async () => {
        await user.clear(input);
        await user.paste(corrected);
      });
      assert.doesNotMatch(host.textContent, /Couldn't reach this server/);
      assert.equal(calls.length, 0);
      await act(async () => button("Continue").click());
      assert.equal(input.value, corrected);
      assert.match(host.textContent, /isn't a Work System server/);
      await act(async () => button("Continue").click());
      assert.deepEqual(calls, [corrected, corrected]);
      assert.doesNotMatch(host.textContent, /isn't a Work System server/);
    },
  );

  await t.test(
    "A-50: Profile, thread and project avatars follow upload, replacement, reopen and removal without a socket echo",
    async (t) => {
      const { AccountSettingsSection } = await vite.ssrLoadModule(
        "/src/features/account/settings-sections.tsx",
      );
      const { commands } = await vite.ssrLoadModule(
        "/src/features/account/api.ts",
      );
      const { meKey } = await vite.ssrLoadModule(
        "/src/navigation-settings.tsx",
      );
      const { usePeople } = await vite.ssrLoadModule(
        "/src/features/conversations/data.ts",
      );
      const { postAuthor } = await vite.ssrLoadModule(
        "/src/features/conversations/post-author.ts",
      );
      const { useData } = await vite.ssrLoadModule(
        "/src/features/projects/data.ts",
      );
      const { ThreadAvatar } = await vite.ssrLoadModule(
        "@work-system/ui/patterns/thread/thread-parts",
      );
      const { PersonAvatar } = await vite.ssrLoadModule(
        "@work-system/ui/patterns/pr/person-avatar",
      );
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      const session = {
        workspace: { id: "photos" },
        member: { id: "author", name: "Jane Chen", active: true, avatar: null },
      };
      const first = "/api/avatars/author?v=4318398d1b706bba";
      const next = "/api/avatars/author?v=6eef897838140c72";
      const photos = [];
      let member = session.member;
      const command = async (def, input) => {
        if (def === commands.getSession) return { ...session, member };
        if (def === commands.listMembers) return { members: [member] };
        assert.equal(def.name, "me.updateProfile");
        photos.push(input.photo);
        const avatar =
          input.photo === null ? null : photos.length === 1 ? first : next;
        member = { ...member, avatar };
        return member;
      };
      function SilentSocket() {
        return { close() {} };
      }
      t.mock.method(globalThis, "WebSocket", SilentSocket);
      // JSDOM doesn't decode images. Let Base UI preload only the current server URL.
      function PhotoImage() {
        return {
          set src(value) {
            this.complete = true;
            this.naturalWidth = value === member.avatar ? 256 : 0;
          },
        };
      }
      t.mock.method(window, "Image", PhotoImage);
      function Surfaces() {
        const access = { session, command };
        const people = usePeople(access);
        const roster = useData(access, commands.listMembers, {
          includeDeactivated: true,
        });
        const author = (query) =>
          postAuthor({ authorId: member.id }, query.data.members);
        return h(
          "div",
          null,
          h(AccountSettingsSection, { ...access, section: "profile" }),
          people.data && h(ThreadAvatar, { person: author(people) }),
          roster.data && h(PersonAvatar, { person: author(roster) }),
        );
      }
      const images = () =>
        all('[data-slot="avatar-image"]').map((img) => img.getAttribute("src"));
      const initials = () =>
        all('[data-slot="avatar-fallback"]').map((el) => el.textContent);
      const expectPhoto = async (src) => {
        await waitFor(
          () =>
            button("Remove photo")?.disabled === false &&
            images().length === 3 &&
            images().every((url) => url === src),
        );
        assert.deepEqual(images(), [src, src, src]);
        assert.deepEqual(initials(), []);
        assert.equal(client.getQueryData(meKey(session)).member.avatar, src);
      };
      const upload = async (bytes) => {
        const file = new window.File([bytes], "profile.png", {
          type: "image/png",
        });
        await act(async () =>
          user.upload(host.querySelector('input[type="file"]'), file),
        );
      };
      const other = [
        "projects",
        session.workspace.id,
        "another",
        commands.listMembers.name,
        {},
      ];
      client.setQueryData(other, { members: [] });
      client.setQueryData(meKey(session), session);
      await render(Surfaces);
      await waitFor(() => initials().length === 3);
      await upload("blue");
      await expectPhoto(first);
      await upload("red");
      await expectPhoto(next);
      assert.equal(client.getQueryState(other).isInvalidated, false);
      await render("div");
      client.clear();
      await render(Surfaces);
      await expectPhoto(next);
      await act(async () => button("Remove photo").click());
      await waitFor(() => !button("Remove photo") && initials().length === 3);
      assert.deepEqual(images(), []);
      assert.deepEqual(initials(), ["JC", "JC", "JC"]);
      assert.equal(client.getQueryData(meKey(session)).member.avatar, null);
      assert.deepEqual(photos, [
        "data:image/png;base64,Ymx1ZQ==",
        "data:image/png;base64,cmVk",
        null,
      ]);
    },
  );

  await t.test(
    "A05: distinguish other devices while preserving the current session",
    async () => {
      const { SessionsSettings } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/account-settings",
      );
      const sessions = ["Current", "Office", "Home"].map((id, i) => ({
        id,
        deviceName: `Long repeated device name for a workstation ${id}`,
        client: "desktop",
        lastUsedAt: "2026-11-27T12:00:00Z",
        current: i === 0,
      }));
      const chosen = [];
      await render(SessionsSettings, {
        content: { state: "ready", sessions },
        onSignOut: (id) => chosen.push(id),
      });
      const names = all('button[aria-label^="Sign out "]');
      assert.deepEqual(
        names.map((b) => b.getAttribute("aria-label")),
        sessions.slice(1).map((s) => `Sign out ${s.deviceName}`),
      );
      await act(async () => names[1].click());
      assert.deepEqual(chosen, ["Home"]);
    },
  );

  await t.test(
    "A-54: web names stay distinct when last use changes",
    async () => {
      const { SessionsSettings } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/account-settings",
      );
      const ua =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 HeadlessChrome/158.0.0.0 Safari/537.36";
      const sessions = [ua, ua, `${ua} Edg/155.0`, "Office browser"].map(
        (deviceName, index) => ({
          id: `session-${index}`,
          client: "web",
          deviceName,
          current: index === 1,
          lastUsedAt: "2026-11-27T12:00:00Z",
        }),
      );
      const chosen = [];
      for (const order of [sessions, sessions.toReversed()]) {
        await render(SessionsSettings, {
          content: { state: "ready", sessions: order },
          onSignOut: (id) => chosen.push(id),
        });
        assert.doesNotMatch(host.textContent, /Mozilla|AppleWebKit|session-/);
        assert.match(host.textContent, /Edge 155 on macOS/);
        assert.match(host.textContent, /Office browser/);
        const current = host.querySelector('[data-slot="item"]');
        assert.match(
          current.textContent,
          /Chrome 158 on macOS \(2\).*This device/,
        );
        assert.equal(current.querySelector("button"), null);
        await act(async () =>
          host
            .querySelector('[aria-label="Sign out Chrome 158 on macOS (1)"]')
            .click(),
        );
      }
      assert.deepEqual(chosen, ["session-0", "session-0"]);
      assert.equal(sessions[0].deviceName, ua);
    },
  );

  await t.test(
    "A-63: distinguish mismatches from connection failures without changing submit",
    async () => {
      const { UpdateServerAddressDialog } = await vite.ssrLoadModule(
        "/src/features/account/update-server-address-dialog.tsx",
      );
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      const address = "https://new.example.test";
      const added = [];
      const verified = [];
      await render(UpdateServerAddressDialog, {
        open: true,
        target: {
          workspaceName: "Test",
          origin: "https://old.example.test",
          memberEmail: "owner@example.test",
        },
        onOpenChange: () => {},
        onVerify: async (value) => {
          verified.push(value);
          return verified.length === 1
            ? {
                ok: false,
                code: "unreachable",
                reason: "Can't reach the server.",
              }
            : {
                ok: false,
                code: "identity_mismatch",
                reason: "Different server.",
              };
        },
        onAddWorkspace: (value) => added.push(value),
      });
      const dialog = document.querySelector(
        '[data-slot="update-server-address-dialog"]',
      );
      const input = dialog.querySelector("input");
      const action = (name) =>
        Array.from(dialog.querySelectorAll("button")).find(
          (b) => b.textContent === name,
        );
      await act(async () => {
        await user.click(input);
        await user.paste(address);
      });
      await act(async () => action("Verify address").click());
      assert.equal(action("Try again").dataset.variant, "outline");
      assert.equal(action("Add a workspace").dataset.variant, "ghost");
      await act(async () => user.keyboard("{Enter}"));
      assert.deepEqual(verified, [address, address]);
      assert.deepEqual(added, []);
      assert.equal(input.value, address);
      const error = dialog.querySelector('[role="alert"]');
      assert.equal(input.nextElementSibling, error);
      assert.ok(
        input.getAttribute("aria-describedby").split(" ").includes(error.id),
      );
      assert.match(error.textContent, /Different server/);
      assert.equal(action("Add a workspace").dataset.variant, "default");
      assert.equal(action("Cancel").dataset.variant, "ghost");
      await act(async () => action("Add a workspace").click());
      assert.deepEqual(added, [address]);
    },
  );

  await t.test(
    "A-40/41: show the confirmed role next to the pending or failed change",
    async () => {
      const { MembersScreen } = await vite.ssrLoadModule(
        "@work-system/ui/screens/members/members-screen",
      );
      const member = {
        id: "peer",
        name: "Peer",
        email: "peer@example.test",
        active: true,
        role: "member",
      };
      const show = async (role, status) =>
        render(MembersScreen, {
          viewer: { id: "owner", role: "owner" },
          section: "members",
          search: "",
          status: "active",
          content: {
            state: "ready",
            invitations: [],
            members: [
              {
                ...member,
                role,
                roleChange: status && { target: "admin", status },
              },
            ],
          },
          memberProgress: () =>
            status === "pending" ? "Changing role…" : undefined,
        });
      await show("member", "pending");
      const row = host.querySelector("li");
      const badge = () => row.querySelector('[data-slot="badge"]').textContent;
      assert.equal(badge(), "Member");
      const feedback = () =>
        document.getElementById(row.getAttribute("aria-describedby"));
      assert.equal(feedback().getAttribute("role"), "status");
      assert.equal(feedback().textContent, "Changing role to Admin…");
      await show("member", "error");
      assert.equal(badge(), "Member");
      assert.equal(feedback().getAttribute("role"), "alert");
      assert.match(row.textContent, /Couldn't change the role to Admin/);
      await show("member", "pending");
      assert.equal(row.querySelector('[role="alert"]'), null);
      await show("admin");
      assert.equal(badge(), "Admin");
      assert.equal(row.hasAttribute("aria-describedby"), false);
      assert.doesNotMatch(row.textContent, /Changing role|Couldn't change/);
    },
  );

  await t.test(
    "A-35: label the pending count without hiding invitation history",
    async () => {
      const { MembersScreen } = await vite.ssrLoadModule(
        "@work-system/ui/screens/members/members-screen",
      );
      const invitations = [
        "pending",
        "pending",
        "accepted",
        "revoked",
        "expired",
      ].map((status, index) => ({
        id: String(index),
        email: `peer${index}@example.test`,
        role: index === 1 ? "admin" : "member",
        inviterName: "Owner",
        expiresAt: "2026-12-20T12:00:00Z",
        status,
      }));
      const show = (role, rows) =>
        render(MembersScreen, {
          viewer: { id: "viewer", role },
          section: "invitations",
          search: "",
          status: "active",
          content: { state: "ready", members: [], invitations: rows },
        });
      const counts = () =>
        all('[data-slot="tabs-counter"]').map((el) => el.textContent);
      await show("admin", invitations);
      assert.deepEqual(counts(), ["0", "2 pending"]);
      assert.equal(all("li").length, 5);
      assert.equal(
        all("button").filter((b) => b.textContent === "Revoke").length,
        1,
      );
      await show("owner", invitations.slice(2));
      assert.deepEqual(counts(), ["0", "0 pending"]);
      assert.equal(all("li").length, 3);
      await show("member", invitations);
      assert.doesNotMatch(host.textContent, /Invitations|pending|@example/);
    },
  );

  await t.test(
    "A-60: a restart opens confirmation, retry repeats only the failed request",
    async (t) => {
      const { ServerSettings } = await vite.ssrLoadModule(
        "/src/features/account/server-settings.tsx",
      );
      const retry = Promise.withResolvers();
      let attempts = 0;
      window.workSystemServer = {
        available: async () => true,
        restart: async () => {
          if (++attempts === 1) throw Error("Test failure.");
          await retry.promise;
        },
      };
      t.after(() => {
        delete window.workSystemServer;
      });
      await render(ServerSettings, {
        session: { workspace: { id: "test" }, member: { id: "owner" } },
        command: async (def) => {
          assert.equal(def.name, "server.getNetworkSettings");
          return { status: "running", publicAddress: null, lanAccess: false };
        },
      });
      const restart = () => button("Restart server");
      await waitFor(restart);
      assert.equal(restart().hasAttribute("aria-describedby"), false);
      await act(async () => restart().click());
      assert.equal(attempts, 0);
      await act(async () =>
        document.querySelector('[data-slot="alert-dialog-action"]').click(),
      );
      await waitFor(() => button("Try again"));
      assert.equal(attempts, 1);
      const description = restart().getAttribute("aria-describedby");
      assert.equal(
        button("Try again").getAttribute("aria-describedby"),
        description,
      );
      assert.match(
        document.getElementById(description).textContent,
        /asks for confirmation.*restarts immediately/,
      );
      assert.ok(button("View server log"));
      await act(async () => button("Try again").click());
      await waitFor(() => button("Restarting server…")?.disabled);
      assert.equal(button("Try again"), undefined);
      assert.equal(attempts, 2);
      await act(async () => retry.resolve());
      await waitFor(restart);
      assert.equal(restart().hasAttribute("aria-describedby"), false);
      assert.equal(attempts, 2);
    },
  );

  await t.test(
    "V02/A03: a failed account is unambiguous even with the same name and address",
    async () => {
      const { WorkspaceChooserScreen } = await vite.ssrLoadModule(
        "@work-system/ui/screens/account/workspace-chooser-screen",
      );
      const rows = ["one", "two"].map((key) => ({
        key,
        workspaceName: "Design",
        email: `team.product.research.and.design.${key}@example.com`,
        serverAddress: "https://team.example.com",
        signedIn: key === "one",
      }));
      const picked = [];
      const props = {
        rows,
        onSelect: (key) => picked.push(key),
        onBack: () => {},
        onAdd: () => {},
        onOpenThisMac: () => {},
        server: { state: "failed", reason: "Local server is offline." },
      };
      await render(WorkspaceChooserScreen, {
        ...props,
        rows: [{ ...rows[0], failure: "Can't reach the server." }, rows[1]],
      });
      const [first, second] = all('[role="listitem"]');
      const alert = first.querySelector('[role="alert"]');
      assert.ok(
        first
          .querySelector("button")
          .getAttribute("aria-describedby")
          .split(" ")
          .includes(alert.id),
      );
      assert.ok(!second.querySelector('[role="alert"]'));
      assert.equal(
        second.querySelector('[data-slot="badge"]').textContent,
        "Signed out",
      );
      assert.equal(
        second.querySelector("[aria-haspopup]").getAttribute("aria-label"),
        `More options for Design, ${rows[1].email}`,
      );
      assert.ok(
        host.querySelector('[data-slot="card"] [aria-label="Built-in server"]'),
      );
      await act(async () => second.querySelector("button").click());
      assert.deepEqual(picked, ["two"]);
      await render(WorkspaceChooserScreen, {
        ...props,
        rows: [rows[0], { ...rows[1], opening: true }],
      });
      assert.equal(
        host.querySelector('p[role="status"]').textContent,
        "Opening Design…",
      );
      assert.equal(all('button[aria-busy="true"]').length, 1);
      for (const b of all("button")) {
        assert.ok(
          b.disabled || b.getAttribute("aria-disabled") === "true",
          b.outerHTML,
        );
        b.click();
      }
      assert.deepEqual(picked, ["two"]);
      await render(WorkspaceChooserScreen, { ...props, retrying: "server" });
      assert.ok(button("Try again").disabled);
      assert.ok(button("Try again").querySelector('[data-slot="spinner"]'));
    },
  );

  await t.test(
    "V12/A08: installation scope and delivery verification vary independently",
    async () => {
      const { WorkspaceGitHubSettings } = await vite.ssrLoadModule(
        "@work-system/ui/patterns/github/workspace-github-settings",
      );
      const show = (
        repositories,
        delivery = "polling",
        webhookSecretConfigured = false,
      ) =>
        render(WorkspaceGitHubSettings, {
          canManage: true,
          content: {
            state: "ready",
            app: { name: "Demo" },
            installations: [
              { id: "id", account: { login: "design" }, repositories },
            ],
            members: { connected: 1, total: 1, notConnected: [] },
            delivery,
            webhookUrl: "https://example.com/hook",
            webhookSecretConfigured,
          },
        });
      const done = () =>
        !!all('[data-slot="github-setup-step"]')[2].querySelector(
          '[aria-label="Done"]',
        );
      await show(1);
      assert.match(host.textContent, /1 repository/);
      assert.match(host.textContent, /Only selected repositories/);
      assert.match(host.textContent, /Polling/);
      assert.equal(done(), false);
      await show(2, "polling", true);
      assert.match(host.textContent, /2 repositories/);
      assert.match(host.textContent, /Waiting for first delivery/);
      assert.equal(done(), false);
      await show("all", "webhooks", true);
      assert.doesNotMatch(
        host.textContent,
        /Only selected repositories|choose All repositories/i,
      );
      assert.equal(done(), true);
      await show("all");
      assert.equal(done(), false);
    },
  );

  await t.test(
    "A08: only the active webhook operation spins and competing actions stay disabled",
    async () => {
      const { WorkspaceWebhookSettings } = await vite.ssrLoadModule(
        "/src/features/account/workspace-webhook.tsx",
      );
      for (const label of [
        "Replace secret",
        "Disable webhook reception on this server",
        "Check status",
      ]) {
        const gate = Promise.withResolvers();
        const commands = [];
        let checks = 0;
        await render(WorkspaceWebhookSettings, {
          webhook: {
            secretConfigured: true,
            verified: false,
            url: "https://example.com/hook",
          },
          command: async (def) => {
            commands.push(def.name);
            await gate.promise;
          },
          refresh: async () => {
            checks++;
            await gate.promise;
          },
        });
        const input = host.querySelector('input[type="password"]');
        if (label === "Replace secret") input.value = "sample";
        await act(async () => button(label).click());
        assert.equal(all('[data-slot="spinner"]').length, 1);
        assert.ok(button(label).querySelector('[data-slot="spinner"]'));
        assert.equal(input.value, "");
        for (const b of all("button")) {
          assert.ok(b.disabled);
          b.click();
        }
        await act(async () => gate.resolve());
        assert.equal(commands.length, label === "Check status" ? 0 : 1);
        assert.equal(checks, 1);
        assert.ok(all("button").every((b) => !b.disabled));
      }
    },
  );

  await t.test(
    "02-10: associate each rejected save with its control and clear it on recovery",
    async (t) => {
      const { NavigationSettings } = await vite.ssrLoadModule(
        "/src/navigation-settings.tsx",
      );
      const requests = [];
      let reject = true;
      const first = Promise.withResolvers();
      t.mock.method(globalThis, "fetch", async (url, init) => {
        assert.equal(url, "/api/commands/me.updatePreferences");
        requests.push(JSON.parse(init.body));
        if (requests.length === 1) await first.promise;
        if (reject)
          return Response.json(
            { error: { code: "forbidden", message: "Permission denied." } },
            { status: 403 },
          );
        return Response.json({ navigation: {} });
      });
      await render(NavigationSettings, {
        preferences: {},
        session: { workspace: { id: "w" }, member: { id: "m" } },
        sidebarMode: "preview",
        floatingClickOutside: "keepOpen",
      });
      assert.equal(all("fieldset").length, 5);
      assert.equal(all("fieldset select").length, 25);
      const get = (id) => document.getElementById(id);
      assert.ok(get("drawer.longPress").disabled);
      assert.equal(get("drawer.longPress").value, "none");
      assert.equal(
        all('select[id^="drawer."] option[value="drawer"]').length,
        0,
      );
      const reset = button("Reset to defaults");
      async function submit(control, value) {
        await act(async () => {
          if (control === reset) control.click();
          else {
            control.value = value;
            control.dispatchEvent(
              new window.Event("change", { bubbles: true }),
            );
          }
        });
        if (requests.length === 1) {
          await waitFor(() => reset.disabled);
          assert.ok(all("select").every((select) => select.disabled));
          first.resolve();
        }
        await waitFor(() => {
          if (reset.disabled) return false;
          const error = host.querySelector('[data-slot="field-error"]');
          if (!reject) return !error;
          return (
            error &&
            control
              .getAttribute("aria-describedby")
              ?.split(" ")
              .includes(error.id)
          );
        });
      }
      for (const [id, next, expected] of [
        ["sidebar-mode", "tab_per_item", { sidebarOpenMode: "tab_per_item" }],
        [
          "floating-click-outside",
          "minimize",
          { floatingClickOutside: "minimize" },
        ],
        [
          "mainSplitLeft.thread",
          "floating",
          { navigation: { "mainSplitLeft.thread": "floating" } },
        ],
        [
          "mainSplitRight.thread",
          "split",
          { navigation: { "mainSplitRight.thread": "split" } },
        ],
      ]) {
        const control = get(id);
        const previous = control.value;
        await submit(control, next);
        assert.deepEqual(requests.at(-1), expected);
        assert.equal(control.value, previous);
        const [error] = all('[data-slot="field-error"]');
        assert.match(
          error.textContent,
          /Couldn't save this setting.*Permission denied/,
        );
        assert.equal(get(control.getAttribute("aria-describedby")), error);
        assert.equal(
          control.closest('[data-slot="native-select-wrapper"]').parentElement
            .nextElementSibling,
          error,
        );
        assert.deepEqual(all('[aria-invalid="true"]'), [control]);
        assert.equal(all('[role="alert"]').length, 1);
      }
      reject = false;
      await submit(get("mainSplitRight.thread"), "split");
      assert.deepEqual(requests.at(-1), {
        navigation: { "mainSplitRight.thread": "split" },
      });
      assert.equal(all('[aria-invalid="true"]').length, 0);
      assert.equal(all('[role="alert"]').length, 0);
      reject = true;
      await submit(reset);
      assert.deepEqual(requests.at(-1), { reset: true });
      assert.equal(all('[aria-invalid="true"]').length, 0);
      const [scope, error] = reset
        .getAttribute("aria-describedby")
        .split(" ")
        .map(get);
      assert.match(scope.textContent, /sidebar/);
      assert.match(
        error.textContent,
        /Couldn't reset navigation settings.*Permission denied/,
      );
      reject = false;
      await submit(reset);
      assert.equal(all('[role="alert"]').length, 0);
      assert.equal(reset.getAttribute("aria-describedby"), scope.id);
      assert.equal(requests.length, 7);
    },
  );
  await t.test(
    "V13: a single reset clears overrides without replacing intent-specific defaults",
    async () => {
      const { NavigationSettings } = await vite.ssrLoadModule(
        "/src/navigation-settings.tsx",
      );
      const { openingPolicy } = await vite.ssrLoadModule("/src/navigation.ts");
      const requests = [];
      t.mock.method(globalThis, "fetch", async (url, init) => {
        requests.push([url, JSON.parse(init.body)]);
        return Response.json({ navigation: {} });
      });
      await render(NavigationSettings, {
        preferences: {
          "floating.link": "inPlace",
          "mainSplitLeft.thread": "newTab",
          "mainSplitRight.thread": "split",
        },
        session: { workspace: { id: "w" }, member: { id: "m" } },
        sidebarMode: "current_tab",
        floatingClickOutside: "minimize",
      });
      assert.deepEqual(
        all("legend").map((e) => e.textContent),
        [
          "Main frame",
          "First split frame",
          "Second split frame",
          "Floating tab",
          "Drawer",
        ],
      );
      const reset = button("Reset to defaults");
      assert.match(
        document.getElementById(reset.getAttribute("aria-describedby"))
          .textContent,
        /sidebar.*floating.*drawer/i,
      );
      assert.equal(
        all("button").filter((b) => b.textContent.startsWith("Reset")).length,
        1,
      );
      await act(async () => reset.click());
      assert.deepEqual(requests, [
        ["/api/commands/me.updatePreferences", { reset: true }],
      ]);
      const target = (area, element, intent) =>
        openingPolicy(area, { element, intent }, false, {}).target;
      assert.equal(target("floating", "link", "bodyThreadReference"), "drawer");
      assert.equal(target("floating", "link"), "new-tab");
      assert.equal(target("mainSplitLeft", "thread"), "split");
      assert.equal(target("mainSplitRight", "thread"), "current");
      assert.equal(target("drawer", "longPress"), undefined);
      assert.equal(
        target("mainSplitRight", "button", "schemaTable"),
        "current",
      );
    },
  );
});
