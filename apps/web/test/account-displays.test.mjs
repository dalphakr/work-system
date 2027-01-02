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
    "CustomEvent",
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
    "A-42/43: a project plan belongs to one authorized member action",
    async (t) => {
      const { MembersScreen } = await vite.ssrLoadModule(
        "/src/features/account/members.tsx",
      );
      let socket;
      t.mock.method(globalThis, "WebSocket", function MemberSocket() {
        socket = { close() {} };
        return socket;
      });
      const owner = {
        id: "owner",
        role: "owner",
        name: "Owner",
        email: "owner@example.com",
        active: true,
      };
      const peer = {
        id: "peer",
        role: "member",
        name: "Mina",
        email: "mina@example.com",
        active: false,
        needsOwnerTransfer: true,
      };
      const session = { workspace: { id: "members" }, member: owner };
      let viewer = owner;
      let listed = { ...peer, needsOwnerTransfer: undefined };
      const initial = Promise.withResolvers();
      let initialSignal;
      const reads = [];
      const writes = [];
      const command = async (def, input, signal) => {
        if (def.name === "member.list") {
          if (!initialSignal) {
            initialSignal = signal;
            return initial.promise;
          }
          return { members: [viewer, listed] };
        }
        if (def.name === "invitation.list") return { invites: [] };
        if (def.name === "member.deactivationPlan") {
          const read = Promise.withResolvers();
          reads.push({ ...read, input, signal });
          return read.promise;
        }
        writes.push(def.name);
      };
      const props = { location: { kind: "members" }, command, session };
      const repair = () =>
        host.querySelector('[aria-label="Reassign projects for Mina"]');
      const dialog = () =>
        document.querySelector('[data-slot="dialog-content"]');
      const inactive = () =>
        all('[role="tab"]').find((tab) =>
          tab.textContent.startsWith("Deactivated"),
        );
      let sequence = 0;
      const notify = (type) =>
        act(async () =>
          socket.onmessage({
            data: JSON.stringify({ sequence: ++sequence, type }),
          }),
        );
      await render(MembersScreen, props);
      await waitFor(() => initialSignal);
      await notify("member.updated");
      await waitFor(() => host.textContent.includes(owner.email));
      assert.equal(initialSignal.aborted, true);
      await act(async () => initial.resolve({ members: [owner, peer] }));
      await act(async () => inactive().click());
      await waitFor(() => host.querySelector('[aria-label="Reactivate Mina"]'));
      assert.equal(repair(), null);
      listed = peer;
      await notify("projects.ownerChanged");
      await waitFor(repair);
      assert.equal(reads.length, 0);
      await act(async () => repair().click());
      await waitFor(
        () =>
          reads.length === 1 &&
          dialog()?.textContent.includes("Checking project ownership"),
      );
      assert.deepEqual(reads[0].input, { memberId: peer.id });
      await notify("projects.membershipChanged");
      await waitFor(() => reads.length === 2);
      assert.equal(reads[0].signal.aborted, true);
      await act(async () => {
        reads[0].resolve({ projects: [] });
        reads[1].reject(Error("Unavailable"));
      });
      await waitFor(() => dialog()?.textContent.includes("Try again"));
      await notify("projects.ownerChanged");
      await waitFor(() => dialog()?.textContent.includes("Try again"));
      assert.equal(reads.length, 2);
      assert.doesNotMatch(dialog().textContent, /owns no projects/);
      await act(async () =>
        dialog().querySelector('[data-slot="dialog-body"] button').click(),
      );
      await waitFor(() => reads.length === 3);
      viewer = { ...owner, role: "member" };
      await notify("member.updated");
      await waitFor(() => !dialog() && !repair());
      assert.equal(reads[2].signal.aborted, true);
      viewer = owner;
      await notify("member.updated");
      await waitFor(repair);
      assert.equal(dialog(), null);
      listed = { ...peer, needsOwnerTransfer: undefined };
      await notify("projects.ownerChanged");
      await waitFor(() => !repair());
      assert.ok(host.querySelector('[aria-label="Reactivate Mina"]'));
      listed = peer;
      await notify("projects.ownerChanged");
      await waitFor(repair);
      await act(async () => repair().click());
      await waitFor(() => dialog() && !reads.at(-1).signal.aborted);
      const pending = reads.at(-1);
      listed = { ...peer, active: true, needsOwnerTransfer: undefined };
      await notify("member.updated");
      await waitFor(() => !dialog() && !repair());
      assert.ok(pending.signal.aborted);
      listed = peer;
      await notify("member.updated");
      await waitFor(repair);
      assert.equal(dialog(), null);
      await act(async () => repair().click());
      await waitFor(() => dialog() && !reads.at(-1).signal.aborted);
      const last = reads.at(-1);
      await render(MembersScreen, {
        ...props,
        session: { ...session, workspace: { id: "other" } },
      });
      await act(async () => last.resolve({ projects: [] }));
      assert.equal(last.signal.aborted, true);
      assert.equal(dialog(), null);
      assert.deepEqual(writes, []);
      await render("div", {});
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
    "A-62: GitHub URLs keep their full value, selection and verification when copying or retrying",
    async (t) => {
      const { GitHubSettings } = await vite.ssrLoadModule(
        "/src/features/projects/github.tsx",
      );
      t.mock.method(globalThis, "WebSocket", function SilentSocket() {
        return { close() {} };
      });
      const origin =
        "https://work-system-engineering-north-america.product-development.workspace.example.com:43123";
      const callback = `${origin}/github/callback`;
      const webhook = `${origin}/github/webhook`;
      const writes = [];
      const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          async writeText(value) {
            writes.push(value);
            if (writes.length === 1) throw Error("Clipboard unavailable");
          },
        },
      });
      t.after(() => {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
        else delete navigator.clipboard;
      });
      const management = {
        app: { name: "Work System TeamName" },
        installations: [
          { id: "1", account: { login: "teamname" }, repositories: "all" },
        ],
        members: { connected: 1, total: 1, notConnected: [] },
        delivery: "polling",
        webhook: { url: webhook, secretConfigured: true, verified: false },
      };
      const addressStatus = {
        callback: { url: callback, verified: true },
        webhook: { url: webhook, verified: false },
      };
      const show = async (id, data) => {
        await render(GitHubSettings, {
          location: { kind: "github-workspace" },
          session: {
            workspace: { id },
            member: { id: "admin", role: "admin" },
          },
          command: async (def, input) => {
            assert.equal(def.name, "projects.github.status");
            assert.deepEqual(input, { includeAddressStatus: true });
            return { management, ...data };
          },
        });
        await waitFor(
          () => all('[data-slot="github-setup-step"]').length === 3,
        );
      };
      await show("urls", { addressStatus });
      const [create, install, receive] = all('[data-slot="github-setup-step"]');
      const fields = all('input[type="text"][readonly]');
      assert.deepEqual(
        fields.map((input) => input.value),
        [management.app.name, callback, webhook],
      );
      assert.deepEqual(
        fields.map((input) => input.labels[0].textContent),
        ["App name", "Callback URL", "Webhook URL"],
      );
      assert.equal(all('button[aria-label^="Copy "]').length, 2);
      const description = (field) =>
        field
          .getAttribute("aria-describedby")
          .split(" ")
          .map((id) => document.getElementById(id).textContent);
      assert.deepEqual(description(fields[1]), ["Verified"]);
      assert.deepEqual(description(fields[2]), ["Waiting for verification"]);
      assert.match(
        description(
          create.querySelector('[aria-label="GitHub App addresses"]'),
        )[0],
        /If your workspace address changes/,
      );
      assert.equal(
        install.querySelector("header [data-slot=badge]").textContent,
        "Installed on teamname",
      );
      assert.equal(receive.querySelectorAll('[role="status"]').length, 1);
      assert.equal(
        receive.querySelector('header [role="status"]').textContent,
        "Waiting for first delivery",
      );
      assert.equal(receive.querySelector('input[type="text"]'), null);
      const field = fields[1];
      const copy = field
        .closest('[data-slot="input-group"]')
        .querySelector("button");
      await act(async () => {
        copy.focus();
        copy.click();
      });
      await waitFor(() => create.querySelector('[role="alert"]'));
      assert.equal(document.activeElement, field);
      assert.deepEqual(
        [field.selectionStart, field.selectionEnd],
        [0, callback.length],
      );
      assert.deepEqual(description(field), [
        "Verified",
        "Couldn't copy the address. Select it and copy it.",
      ]);
      field.setSelectionRange(callback.length, callback.length);
      const down = new window.MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      assert.equal(copy.dispatchEvent(down), false);
      await act(async () => copy.click());
      await waitFor(() => copy.getAttribute("aria-label") === "Copied");
      assert.deepEqual(writes, [callback, callback]);
      assert.equal(document.activeElement, field);
      assert.equal(field.selectionStart, callback.length);
      assert.deepEqual(description(field), ["Verified"]);
      assert.equal(create.querySelector('[role="alert"]'), null);
      await show("setup", {
        management: { ...management, app: null, installations: [] },
        addressStatus,
      });
      assert.match(host.textContent, /If GitHub asks for a URL during setup/);
      assert.equal(
        all('[data-slot="github-setup-step"][aria-disabled="true"]').length,
        2,
      );
      await show("legacy", {});
      const fallback = host.querySelector(
        '[data-slot="github-webhook-controls"]',
      );
      assert.equal(fallback.querySelector("input[readonly]").value, webhook);
      await act(async () =>
        fallback.querySelector('[aria-label="Copy Webhook URL"]').click(),
      );
      await waitFor(() => fallback.querySelector('[aria-label="Copied"]'));
      assert.equal(writes.at(-1), webhook);
    },
  );

  await t.test(
    "GitHub shows the request before reloading, checks approval and counts only confirmed installations",
    async (t) => {
      const { GitHubSettings } = await vite.ssrLoadModule(
        "/src/features/projects/github.tsx",
      );
      t.mock.method(globalThis, "WebSocket", function SilentSocket() {
        return { close() {} };
      });
      const opened = [];
      window.workSystemGitHub = {
        beginAppSetup: () => ({
          open: async (url) => opened.push(url),
          cancel() {},
        }),
      };
      t.after(() => {
        delete window.workSystemGitHub;
      });
      const callback = Promise.withResolvers();
      const reads = [];
      const commands = [];
      const command = async ({ name }, input) => {
        commands.push(name);
        if (name === "projects.github.status") {
          assert.deepEqual(input, { includeAddressStatus: true });
          const read = Promise.withResolvers();
          reads.push(read);
          return read.promise;
        }
        if (name === "projects.github.beginInstallation") {
          assert.deepEqual(input, { recoverExisting: true });
          return {
            state: "install",
            url: "https://github.com/apps/renamed/installations/new",
          };
        }
        assert.equal(name, "projects.github.callbackResult");
        assert.deepEqual(input, { state: "install" });
        return callback.promise;
      };
      const show = (id) =>
        render(GitHubSettings, {
          location: { kind: "github-workspace" },
          session: {
            workspace: { id, name: "Workspace" },
            member: { id: "admin", role: "admin" },
          },
          command,
        });
      const reply = async (requests, installed = [], name = "Renamed") => {
        const read = reads.shift();
        assert.ok(read);
        await act(async () => {
          read.resolve({
            management: {
              app: { name },
              installations: installed.map((login, i) => ({
                id: String(i + 1),
                account: { login },
                repositories: 2,
              })),
              installationRequests: requests?.map((login) => ({ login })),
              members: { connected: 1, total: 1, notConnected: [] },
              delivery: "polling",
              webhook: {
                url: "https://work.example.com/github/webhook",
                secretConfigured: false,
                verified: false,
              },
            },
          });
          await delay(10);
        });
      };
      const focus = () =>
        act(async () => window.dispatchEvent(new window.Event("focus")));
      const setupStep = (title) =>
        all('[data-slot="github-setup-step"]').find(
          (section) => section.querySelector("h3").textContent === title,
        );
      const step = () => setupStep("Install on GitHub");
      const delivery = () => setupStep("Receive changes");
      const check = () =>
        [...step().querySelectorAll("button")].find(
          (b) => b.textContent === "Check status",
        );
      const rows = (scope = step()) =>
        [...scope.querySelectorAll('[data-slot="item-title"]')].map(
          (e) => e.textContent,
        );
      const assertApproval = (pending) => {
        const group = step().querySelector(
          '[role="group"][aria-label="Waiting for approval"]',
        );
        assert.ok(group);
        const list = group.querySelector('[role="list"]');
        assert.deepEqual(rows(list), pending);
        assert.ok(list.id);
        assert.equal(check().getAttribute("aria-controls"), list.id);
        assert.equal(group.querySelector("button"), check());
        assert.equal(group.querySelectorAll("button").length, 1);
        assert.ok(!group.contains(button("Install on another account")));
      };
      await show("requests");
      await reply([], [], "Original");
      await waitFor(() => button("Install on GitHub"));
      assert.equal(host.querySelector("input[readonly]").value, "Original");
      await focus();
      await reply([]);
      assert.equal(host.querySelector("input[readonly]").value, "Renamed");
      await act(async () => button("Install on GitHub").click());
      assert.deepEqual(opened, [
        "https://github.com/apps/renamed/installations/new",
      ]);
      assert.match(step().textContent, /Waiting for GitHub/);
      await act(async () =>
        callback.resolve({
          ready: true,
          installationRequested: true,
          installationId: null,
          code: null,
          error: null,
        }),
      );
      assert.deepEqual(rows(), ["Installation requested"]);
      assert.match(step().textContent, /Waiting for approval/);
      assert.doesNotMatch(
        step().textContent,
        /Install it on|Installed on|Invalid response/,
      );
      assert.ok(button("Install on another account"));
      assert.equal(delivery().getAttribute("aria-disabled"), "true");
      assert.equal(delivery().querySelector("button"), null);
      await reply(undefined);
      assert.deepEqual(rows(), ["Installation requested"]);
      assertApproval(["Installation requested"]);
      await act(async () => check().click());
      assert.equal(check().disabled, true);
      assert.equal(check().getAttribute("aria-busy"), "true");
      assert.ok(check().querySelector('[data-slot="spinner"]'));
      await reply(["teamspace", "other-org"]);
      assert.deepEqual(rows(), ["teamspace", "other-org"]);
      assertApproval(["teamspace", "other-org"]);
      assert.equal(step().querySelectorAll("button").length, 2);
      assert.equal(delivery().getAttribute("aria-disabled"), "true");
      await focus();
      await reply(["TeamSpace", "other-org"], ["teamspace"]);
      assert.deepEqual(rows(), ["teamspace", "other-org"]);
      assertApproval(["other-org"]);
      assert.match(step().textContent, /Installed on teamspace/);
      assert.equal(
        step().querySelectorAll('[role="listitem"] button').length,
        1,
      );
      assert.equal(delivery().getAttribute("aria-disabled"), null);
      assert.ok(delivery().querySelector("button"));
      await act(async () => check().click());
      await reply([], ["teamspace", "other-org"]);
      assert.match(step().textContent, /Installed on 2 accounts/);
      assert.equal(check(), undefined);
      await act(async () => button("Install on another account").click());
      assert.deepEqual(rows(), [
        "teamspace",
        "other-org",
        "Installation requested",
      ]);
      assert.match(step().textContent, /Installed on 2 accounts/);
      await reply(["third-org"], ["teamspace", "other-org"]);
      assert.deepEqual(rows(), ["teamspace", "other-org", "third-org"]);
      await focus();
      await reply([], ["teamspace", "other-org"]);
      assert.equal(check(), undefined);
      await focus();
      await reply(undefined, ["teamspace", "other-org"]);
      assert.deepEqual(rows(), ["teamspace", "other-org"]);
      assert.ok(!commands.includes("projects.github.installApp"));

      // A fresh workspace can already have requests without any callback here.
      await show("fresh");
      await reply(["pending"]);
      assert.deepEqual(rows(), ["pending"]);
      await act(async () => check().click());
      await reply([]);
      assert.deepEqual(rows(), []);
      assert.ok(button("Install on GitHub"));
      assert.equal(delivery().getAttribute("aria-disabled"), "true");

      // GitHub can return the same empty list before the request propagates.
      await act(async () => button("Install on GitHub").click());
      await reply([]);
      assert.deepEqual(rows(), ["Installation requested"]);
      assert.equal(delivery().getAttribute("aria-disabled"), "true");
      await act(async () => check().click());
      await reply([]);
      assert.deepEqual(rows(), []);
      assert.ok(button("Install on GitHub"));

      // A failed refetch also exposes the previous empty list in the cache.
      await act(async () => button("Install on GitHub").click());
      await act(async () => {
        reads.shift().reject(new Error("GitHub unavailable"));
        await delay(10);
      });
      assert.deepEqual(rows(), ["Installation requested"]);
      assert.equal(delivery().getAttribute("aria-disabled"), "true");
      await focus();
      await reply(["teamspace"]);
      assert.deepEqual(rows(), ["teamspace"]);
      assert.equal(delivery().getAttribute("aria-disabled"), "true");
      await focus();
      await reply([]);
      assert.deepEqual(rows(), []);
      assert.ok(!commands.includes("projects.github.installApp"));
    },
  );

  await t.test(
    "GitHub keeps pending accounts visible during installation and retry, and hides them for members",
    async () => {
      const { WorkspaceGitHubSettings } = await vite.ssrLoadModule(
        "@work-system/ui/patterns/github/workspace-github-settings",
      );
      const show = (props) =>
        render(WorkspaceGitHubSettings, {
          canManage: true,
          content: {
            state: "ready",
            app: { name: "Demo" },
            installations: [],
            installationRequests: [{ login: "teamspace" }],
            members: { connected: 1, total: 1, notConnected: [] },
            delivery: "polling",
          },
          ...props,
        });
      const step = () =>
        host.querySelector('[data-slot="github-installations"]');
      await show({ waitingFor: "install" });
      assert.match(step().textContent, /teamspace/);
      assert.match(step().textContent, /Waiting for GitHub/);
      assert.doesNotMatch(
        step().textContent,
        /Check status|Install on another account/,
      );
      await show({
        error: { step: "install", message: "Installation failed" },
      });
      assert.match(step().textContent, /teamspace/);
      assert.match(step().textContent, /Try again/);
      assert.doesNotMatch(
        step().textContent,
        /Check status|Install on another account/,
      );
      await show({ canManage: false });
      assert.doesNotMatch(step().textContent, /teamspace/);
      assert.equal(step().querySelector("button"), null);
    },
  );

  await t.test(
    "A-62: horizontal wheels move an overflowing address without taking focus or changing its selection",
    async () => {
      const { SettingsCopyField } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/settings-parts",
      );
      const address =
        "https://work-system-engineering-north-america.product-development.workspace.example.com:43123/github/callback";
      const props = { label: "Callback URL", value: address };
      await render(SettingsCopyField, { ...props, value: null });
      await render(SettingsCopyField, props);
      const input = host.querySelector("input");
      // jsdom has neither layout nor default wheel scrolling.
      Object.defineProperties(input, {
        clientWidth: { value: 555 },
        scrollWidth: { value: 760, configurable: true },
      });
      const wheel = (deltaX, deltaY = 0, extra = {}) => {
        const event = new window.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaX,
          deltaY,
          ...extra,
        });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      };
      input.setSelectionRange(3, 10);
      assert.equal(wheel(120), true);
      assert.equal(input.scrollLeft, 120);
      assert.notEqual(document.activeElement, input);
      assert.equal(wheel(0, 90), false);
      assert.equal(wheel(1, 90), false);
      assert.equal(wheel(50, 0, { ctrlKey: true }), false);
      assert.equal(input.scrollLeft, 120);
      assert.equal(wheel(-120), true);
      assert.equal(input.scrollLeft, 0);
      assert.deepEqual([input.selectionStart, input.selectionEnd], [3, 10]);
      assert.equal(input.value, address);
      Object.defineProperty(input, "scrollWidth", {
        value: 555,
        configurable: true,
      });
      assert.equal(wheel(120), false);
      assert.equal(input.scrollLeft, 0);
      await render(SettingsCopyField, { ...props, value: null });
      Object.defineProperty(input, "scrollWidth", { value: 760 });
      assert.equal(wheel(120), false);
      assert.equal(input.scrollLeft, 0);
    },
  );

  await t.test(
    "A-62: read-only edge shortcuts reveal either end and extend from the native selection anchor",
    async () => {
      const { SettingsCopyField } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/settings-parts",
      );
      const value = "https://work.example.com/github/webhook";
      await render(SettingsCopyField, { label: "Webhook URL", value });
      const input = host.querySelector("input");
      Object.defineProperties(input, {
        clientWidth: { value: 140 },
        scrollWidth: { value: 270 },
      });
      const press = (key, extra = {}) => {
        const event = new window.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...extra,
        });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const selection = () => [
        input.selectionStart,
        input.selectionEnd,
        input.scrollLeft,
      ];
      await act(async () => input.focus());
      input.scrollLeft = 90;
      press("ArrowLeft", { metaKey: true });
      assert.deepEqual(selection(), [0, 0, 0]);
      press("ArrowRight", { metaKey: true, shiftKey: true });
      assert.deepEqual(selection(), [0, value.length, 130]);
      press("ArrowRight", { metaKey: true });
      assert.deepEqual(selection(), [value.length, value.length, 130]);
      input.setSelectionRange(3, 9, "backward");
      press("ArrowLeft", { metaKey: true, shiftKey: true });
      assert.deepEqual(selection(), [0, 9, 0]);
      assert.equal(input.selectionDirection, "backward");
      press("ArrowRight", { metaKey: true, shiftKey: true });
      assert.deepEqual(selection(), [9, value.length, 130]);
      assert.equal(input.selectionDirection, "forward");
      assert.equal(press("ArrowLeft", { shiftKey: true }), false);
      assert.equal(press("ArrowLeft", { altKey: true }), false);
      assert.equal(
        press("ArrowLeft", { metaKey: true, isComposing: true }),
        false,
      );
      assert.equal(press("c", { metaKey: true }), false);
      assert.equal(press("Tab"), false);
      assert.equal(input.value, value);
    },
  );

  await t.test(
    "A-62: unavailable GitHub addresses never get copy controls or stale verification",
    async () => {
      const { GitHubAppAddresses } = await vite.ssrLoadModule(
        "@work-system/ui/patterns/github/github-app-addresses",
      );
      const unavailable = { url: null, verified: true };
      let opened = 0;
      const props = {
        appCreated: false,
        callback: unavailable,
        webhook: unavailable,
        viewer: "this-device",
        onSetPublicAddress: () => opened++,
        onCopy: () => assert.fail("Unavailable address was copied"),
      };
      await render(GitHubAppAddresses, props);
      assert.match(host.textContent, /need a public HTTPS address/);
      assert.doesNotMatch(host.textContent, /matching URL|Verified/);
      assert.equal(all("input").length, 0);
      await act(async () => button("Set public address").click());
      assert.equal(opened, 1);
      await render(GitHubAppAddresses, { ...props, viewer: "member" });
      assert.equal(all("button").length, 0);
      await render(GitHubAppAddresses, {
        ...props,
        webhook: {
          url: "https://work.example.com/github/webhook",
          verified: false,
        },
      });
      assert.match(host.textContent, /Callback URLUnavailable/);
      assert.equal(all("input").length, 1);
      assert.deepEqual(
        all("button").map((control) => control.getAttribute("aria-label")),
        ["Copy Webhook URL"],
      );
    },
  );

  await t.test(
    "A-62: Server local, tested and workspace address copies never submit a public address change",
    async () => {
      const { ServerSettings } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/server-settings",
      );
      const local = [
        "http://studio-mac.local:43123",
        "http://192.168.0.24:43123",
      ];
      const draft = "https://workspace.marketing.teamname.example.com";
      const saved = "https://work.example.com";
      const writes = [];
      const props = {
        status: "running",
        localNetwork: { allowed: true, addresses: local },
        publicAddress: {
          saved,
          draft,
          tested: true,
          onSave: () => writes.push("save"),
        },
        shareAddress: saved,
      };
      await render(ServerSettings, {
        ...props,
        onCopy: (value) => writes.push(value),
      });
      const values = [
        ...local,
        `${draft}/github/callback`,
        `${draft}/github/webhook`,
        saved,
      ];
      assert.equal(host.querySelector('input[type="url"]').readOnly, false);
      const inputs = all('input[type="text"][readonly]');
      assert.deepEqual(
        inputs.map((input) => input.value),
        values,
      );
      for (const input of inputs) {
        const group = input.closest('[data-slot="input-group"]');
        const copy = group.querySelector("button");
        assert.equal(copy.type, "button");
        await act(async () => {
          input.focus();
          copy.click();
        });
        assert.equal(
          input.selectionEnd - input.selectionStart,
          input.value.length,
        );
      }
      assert.deepEqual(writes, values);
      await render(ServerSettings, props);
      assert.equal(all('[data-slot="input-group"] button').length, 0);
      assert.equal(all('input[type="text"][readonly]').length, values.length);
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
      const badges = () =>
        all('[data-slot="github-setup-step"] header [data-slot="badge"]').map(
          (badge) => badge.dataset.variant,
        );
      assert.deepEqual(badges(), ["green", "green", "secondary"]);
      assert.match(host.textContent, /1 repository/);
      assert.match(host.textContent, /Only selected repositories/);
      assert.match(host.textContent, /Polling/);
      assert.equal(done(), false);
      await show(2, "polling", true);
      assert.match(host.textContent, /2 repositories/);
      assert.match(host.textContent, /Waiting for first delivery/);
      assert.equal(done(), false);
      await show("all", "webhooks", true);
      assert.deepEqual(badges(), ["green", "green", "green"]);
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
        assert.deepEqual(
          all("button").map((item) => item.textContent),
          [
            "",
            "Check status",
            "Replace secret",
            "Disable webhook reception on this server",
          ],
        );
        assert.equal(button("Check status").dataset.variant, "outline");
        assert.equal(
          button("Disable webhook reception on this server").dataset.variant,
          "ghost-destructive",
        );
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
    "Notifications keeps the saved banner choice on failure and retries the attempted value",
    async () => {
      const { NotificationSettings } = await vite.ssrLoadModule(
        "@work-system/ui/screens/notifications/notification-settings",
      );
      const changes = [];
      const show = (saveState) =>
        render(NotificationSettings, {
          value: saveState?.state === "saving" ? "off" : "all",
          onValueChange: (value) => changes.push(value),
          device: {
            client: "mac",
            workspace: "Workshop",
            account: "Owner",
            permission: "denied",
            preferences: {
              pauseUntil: 0,
              quietHours: false,
              quietStart: "22:00",
              quietEnd: "08:00",
              previews: true,
              sound: false,
              dockBadge: true,
            },
            soundAvailable: true,
            update: () => false,
          },
          saveState,
        });
      await show();
      const legend = host.querySelector("legend");
      assert.equal(legend.textContent, "Show banners for");
      assert.equal(legend.dataset.variant, "legend");
      assert.equal(all('[role="switch"]').length, 4);
      assert.match(
        host.textContent,
        /Applies to Workshop as Owner on this Mac/,
      );
      assert.equal(
        all("label").filter((item) => item.classList.contains("font-normal"))
          .length,
        3,
      );
      assert.ok(button("Open System Settings"));
      const options = all('[role="radio"]');
      assert.equal(options.length, 3);
      const nothing = all("label").find(
        (label) => label.textContent === "Nothing",
      );
      await act(async () => nothing.click());
      assert.deepEqual(changes, ["off"]);
      await show({ state: "saving" });
      assert.equal(options[2].getAttribute("aria-checked"), "true");
      assert.equal(
        host.querySelector('[role="radiogroup"]').getAttribute("aria-busy"),
        "true",
      );
      await act(async () => options[1].click());
      assert.deepEqual(changes, ["off"]);
      await show({ state: "error", attemptedValue: "off" });
      assert.equal(options[0].getAttribute("aria-checked"), "true");
      assert.match(host.textContent, /Couldn't save notification settings/);
      await act(async () => button("Try again").click());
      assert.deepEqual(changes, ["off", "off"]);
    },
  );

  await t.test(
    "Notifications lists only eligible rooms in sidebar order and disambiguates project names before searching",
    async () => {
      const { notificationConversations } = await vite.ssrLoadModule(
        "/src/features/account/notifications.tsx",
      );
      const { ConversationNotifications, conversationSummary } =
        await vite.ssrLoadModule(
          "@work-system/ui/screens/notifications/conversation-notifications",
        );
      const room = (id, type, extra) => ({
        id,
        name: id,
        type,
        isDefault: false,
        folderPath: "",
        projectId: null,
        joined: true,
        archived: false,
        notificationLevel: "mentions",
        ...extra,
      });
      const rows = notificationConversations(
        [
          room("later", "project", {
            projectId: "web",
            name: "Launch",
            notificationLevel: "muted",
          }),
          room("design", "project", { projectId: "spring" }),
          room("main", "project", {
            projectId: "spring",
            name: "Launch",
            isMain: true,
            notificationLevel: "all",
          }),
          room("General", "workspace"),
          room("former", "workspace", { joined: false }),
          room("archive", "project", { archived: true }),
          room("file", "file"),
          room("data", "table"),
          room("closed", "dm"),
        ],
        [
          room("me", "self"),
          room("Alex", "dm", { notificationLevel: "all" }),
          room("Team", "group_dm", { notificationLevel: "muted" }),
        ],
        [
          { id: "spring", name: "Spring Sale" },
          { id: "web", name: "Website" },
        ],
      );
      assert.deepEqual(
        rows.map((row) => row.id),
        ["General", "main", "design", "later", "Alex", "Team"],
      );
      assert.equal(conversationSummary(rows), "2 muted, 1 set to All threads");
      assert.equal(
        conversationSummary([rows[0], rows[4]]),
        "All use the default",
      );
      const attempts = [];
      rows[3].failed = "mentions";
      rows[4].saving = true;
      const show = (conversations) =>
        render(ConversationNotifications, {
          conversations,
          onLevelChange: (...args) => attempts.push(args),
        });
      await show(rows);
      const search = host.querySelector('input[type="search"]');
      assert.equal(document.activeElement, search);
      const levels = () => all('[role="combobox"]');
      assert.deepEqual(
        all('[data-slot="select-value"]').map((el) => el.textContent),
        ["Mentions", "All threads", "Mentions", "Mute", "On", "Mute"],
      );
      assert.equal(levels()[4].getAttribute("aria-disabled"), "true");
      assert.equal(
        levels().filter((el) => el.getAttribute("aria-busy") === "true").length,
        1,
      );
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      await act(async () => user.type(search, " WEbSite "));
      assert.equal(levels().length, 1);
      assert.equal(
        levels()[0].getAttribute("aria-label"),
        "Notifications for #Launch in Website",
      );
      await act(async () => button("Try again").click());
      assert.deepEqual(attempts, [["later", "mentions"]]);
      assert.equal(document.activeElement, levels()[0]);
      await act(async () => user.type(search, "x"));
      assert.match(host.textContent, /No channels or direct messages match/);
      await show([]);
      assert.match(
        host.textContent,
        /You haven’t joined any channels or direct messages yet/,
      );
      assert.equal(host.querySelector("input"), null);
    },
  );

  await t.test(
    "Notifications requests permission only on click and still saves the account choice when blocked",
    async (t) => {
      const { Notifications } = await vite.ssrLoadModule(
        "/src/features/account/notifications.tsx",
      );
      const session = {
        workspace: { id: "notification-settings", name: "Workspace" },
        member: { id: "owner", name: "Owner" },
      };
      const calls = [];
      let banner = "all";
      const command = async ({ name }, input) => {
        calls.push(name);
        if (name === "preference.getConversation") return { banner };
        if (name === "preference.setNotificationBanner") {
          banner = input.banner;
          return { ok: true };
        }
        if (name === "dm.list" || name === "channel.list") return [];
        throw new Error(name);
      };
      let requested = 0;
      globalThis.Notification = {
        permission: "default",
        async requestPermission() {
          requested++;
          this.permission = "denied";
          return this.permission;
        },
      };
      t.after(async () => {
        await render("div");
        delete globalThis.Notification;
        client.clear();
      });
      await render(Notifications, { session, command });
      await waitFor(() => button("Allow banners"));
      assert.equal(requested, 0);
      assert.deepEqual(calls.sort(), [
        "channel.list",
        "dm.list",
        "preference.getConversation",
      ]);
      assert.equal(all('[role="switch"]').length, 3);
      await act(async () => {
        const action = button("Allow banners");
        action.focus();
        action.click();
      });
      assert.equal(requested, 1);
      assert.match(host.textContent, /Notifications are blocked for this site/);
      assert.equal(
        document.activeElement,
        host.querySelector('[aria-haspopup="menu"]'),
      );
      await act(async () => all('[role="radio"]')[2].click());
      await waitFor(
        () =>
          banner === "off" &&
          !host.querySelector('[aria-busy="true"]') &&
          all('[role="radio"]')[2].getAttribute("aria-checked") === "true",
      );
      assert.equal(
        all('[role="radio"]')[2].getAttribute("aria-checked"),
        "true",
      );
      await render("div");
      delete globalThis.Notification;
      await render(Notifications, { session, command });
      await waitFor(() =>
        host.textContent.includes("This browser can't show banners."),
      );
      assert.equal(all('[role="switch"]').length, 0);
      assert.equal(
        all('[role="radio"]')[2].getAttribute("aria-checked"),
        "true",
      );
    },
  );

  await t.test(
    "Notifications restores failed device changes and retries only the affected row",
    async () => {
      const { DeviceSettings } = await vite.ssrLoadModule(
        "@work-system/ui/screens/notifications/device-settings",
      );
      const preferences = {
        pauseUntil: Date.now() + 60_000,
        quietHours: true,
        quietStart: "22:00",
        quietEnd: "08:00",
        previews: true,
        sound: false,
        dockBadge: true,
      };
      const writes = [];
      let writable = false;
      const show = () =>
        render(DeviceSettings, {
          account: "Owner",
          workspace: "Workshop",
          client: "mac",
          permission: "granted",
          preferences,
          soundAvailable: true,
          update(patch) {
            writes.push(patch);
            if (writable) Object.assign(preferences, patch);
            return writable;
          },
        });
      await show();
      assert.match(host.textContent, /Ends the next day/);
      const controls = all('[role="switch"]');
      await act(async () => button("Resume").click());
      assert.ok(button("Resume"));
      await act(async () => controls[1].click());
      assert.equal(controls[1].getAttribute("aria-checked"), "true");
      const errors = all('[role="alert"]');
      assert.equal(errors.length, 2);
      assert.match(
        errors[0].textContent,
        /Couldn't save this setting on this Mac./,
      );
      writable = true;
      await act(async () => errors[1].querySelector("button").click());
      await show();
      assert.equal(controls[1].getAttribute("aria-checked"), "false");
      assert.equal(all('[role="alert"]').length, 1);
      assert.ok(button("Resume"));
      await act(async () => button("Try again").click());
      await show();
      assert.equal(
        host.querySelector('[aria-haspopup="menu"]')?.textContent.trim(),
        "Pause",
      );
      assert.equal(all('[role="alert"]').length, 0);
      assert.deepEqual(writes, [
        { pauseUntil: 0 },
        { previews: false },
        { previews: false },
        { pauseUntil: 0 },
      ]);
    },
  );

  await t.test(
    "Notifications updates the channel and DM caches before refetch or a socket echo",
    async (t) => {
      const { useConversationLevels } = await vite.ssrLoadModule(
        "/src/features/account/notifications.tsx",
      );
      const { key } = await vite.ssrLoadModule(
        "/src/features/conversations/data.ts",
      );
      const { dmView } = await vite.ssrLoadModule(
        "/src/features/conversations/direct.tsx",
      );
      const session = {
        workspace: { id: "workspace" },
        member: { id: "owner" },
      };
      const scope = key({ session });
      const channel = {
        id: crypto.randomUUID(),
        type: "workspace",
        name: "Design",
        joined: true,
        participants: [],
        notificationLevel: "mentions",
      };
      const dm = {
        id: crypto.randomUUID(),
        type: "dm",
        name: "Evan",
        joined: true,
        participants: [],
        notificationLevel: "all",
      };
      for (const room of [channel, dm])
        client.setQueryData([...scope, "channel", room.id], room);
      const other = [
        ...key({ session: { ...session, member: { id: "other" } } }),
        "dm",
      ];
      client.setQueryData(other, [dm]);
      let levels;
      const hold = Promise.withResolvers();
      const saved = new Map();
      const command = async ({ name }, input) => {
        if (name === "channel.setNotificationLevel") {
          saved.set(input.channelId, input.level);
          return { ok: true };
        }
        if (saved.size) await hold.promise;
        const room = name === "dm.list" ? dm : channel;
        return [
          {
            ...room,
            notificationLevel: saved.get(room.id) ?? room.notificationLevel,
          },
        ];
      };
      function Management() {
        levels = useConversationLevels({ session, command }, true);
        return null;
      }
      t.after(async () => {
        hold.resolve();
        await render("div");
        client.clear();
      });
      await render(Management);
      await waitFor(() => levels.rows.length === 2);
      await act(async () => levels.save(channel.id, "muted"));
      await waitFor(() => levels.rows[0].saving);
      assert.equal(levels.rows[1].saving, undefined);
      await act(async () => levels.save(dm.id, "muted"));
      await waitFor(() => levels.rows[1].saving);
      assert.equal(
        client.getQueryData([...scope, "channels"])[0].notificationLevel,
        "muted",
      );
      const direct = client.getQueryData([...scope, "dm"])[0];
      assert.equal(dmView(direct, session.member.id).muted, true);
      for (const room of [channel, dm]) {
        assert.equal(
          client.getQueryData([...scope, "channel", room.id]).notificationLevel,
          "muted",
        );
      }
      assert.equal(client.getQueryData(other)[0].notificationLevel, "all");
      hold.resolve();
      await waitFor(() => !levels.rows.some((item) => item.saving));
      assert.deepEqual(
        levels.rows.map((item) => item.level),
        ["muted", "muted"],
      );
    },
  );

  const frames = [
    ["main", "Main frame"],
    ["mainSplitLeft", "First split frame"],
    ["mainSplitRight", "Second split frame"],
    ["floating", "Floating tab"],
    ["drawer", "Drawer"],
  ];
  const frameTabs = () =>
    all('[role="tablist"][aria-label="Frame"] [role="tab"]');
  const selectedFrame = () =>
    frameTabs().find((tab) => tab.getAttribute("aria-selected") === "true");

  await t.test(
    "Navigation exposes all 25 choices through the frame tabs without saving tab changes",
    async () => {
      const { NavigationSettingsContent } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/navigation-settings",
      );
      const { defaultAction } = await vite.ssrLoadModule("/src/navigation.ts");
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      const changes = [];
      await render(NavigationSettingsContent, {
        sidebarMode: "preview",
        floatingClickOutside: "keepOpen",
        actionFor: defaultAction,
        onChange: (edit) => changes.push(edit),
      });
      assert.match(host.textContent, /Open links and items/);
      assert.equal(selectedFrame().textContent, "Main frame");
      assert.deepEqual(
        frameTabs().map((tab) => tab.textContent),
        frames.map(([, name]) => name),
      );
      for (const [area, name] of frames) {
        await act(async () => button(name).click());
        const tab = selectedFrame();
        assert.equal(tab.textContent, name);
        const [panel] = all('[role="tabpanel"]');
        assert.equal(panel.id, tab.getAttribute("aria-controls"));
        assert.equal(panel.getAttribute("aria-labelledby"), tab.id);
        const controls = all('[role="tabpanel"] select');
        const gestures = ["button", "thread", "link", "file", "longPress"];
        assert.deepEqual(
          controls.map((control) => control.id),
          gestures.map((gesture) => `${area}.${gesture}`),
        );
        for (const [i, control] of controls.entries()) {
          assert.equal(control.value, defaultAction(area, gestures[i]));
          assert.equal(control.disabled, control.id === "drawer.longPress");
          assert.equal(
            !!control.querySelector('option[value="drawer"]'),
            area !== "drawer",
          );
        }
      }
      await act(async () => selectedFrame().focus());
      for (const [key, label] of [
        ["ArrowRight", "Main frame"],
        ["ArrowRight", "First split frame"],
        ["End", "Drawer"],
        ["Home", "Main frame"],
        ["ArrowLeft", "Drawer"],
        ["ArrowLeft", "Floating tab"],
      ]) {
        await act(async () => user.keyboard(`{${key}}`));
        assert.equal(selectedFrame().textContent, label);
        assert.equal(document.activeElement, selectedFrame());
      }
      await act(async () => user.tab());
      assert.equal(document.activeElement.id, "floating.button");
      assert.deepEqual(changes, []);
    },
  );

  await t.test(
    "The segmented frame list centers the selected tab without scrolling the settings body",
    async (t) => {
      const { NavigationSettingsContent } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/navigation-settings",
      );
      await render(NavigationSettingsContent, {
        key: "narrow",
        sidebarMode: "preview",
        floatingClickOutside: "keepOpen",
        actionFor: () => "newTab",
        onChange: () =>
          assert.fail("Switching frames must not save a preference"),
      });
      const list = host.querySelector('[role="tablist"][aria-label="Frame"]');
      const middle = button("Second split frame");
      assert.equal(list.dataset.variant, "default");
      // Model a 400px strip with the middle segment already fully visible.
      Object.defineProperties(list, {
        clientWidth: { value: 400 },
        scrollWidth: { value: 510 },
      });
      t.mock.method(list, "getBoundingClientRect", () => ({
        left: 40,
        right: 440,
      }));
      t.mock.method(middle, "getBoundingClientRect", () => ({
        left: 251 - list.scrollLeft,
        right: 389 - list.scrollLeft,
      }));
      host.scrollTop = 24;
      list.scrollLeft = 12;
      await act(async () => middle.click());
      assert.equal(selectedFrame(), middle);
      assert.equal(list.scrollLeft, 80);
      list.scrollLeft = 0;
      await act(async () => middle.focus());
      assert.equal(document.activeElement, middle);
      assert.equal(list.scrollLeft, 80);
      assert.equal(host.scrollTop, 24);
      host.scrollTop = 0;
    },
  );

  await t.test(
    "A new frame error is revealed once, even when the user switches tabs during a save",
    async () => {
      const { NavigationSettingsContent } = await vite.ssrLoadModule(
        "@work-system/ui/screens/settings/navigation-settings",
      );
      const show = (pending, field, message = "Save failed.") =>
        render(NavigationSettingsContent, {
          sidebarMode: "preview",
          floatingClickOutside: "keepOpen",
          actionFor: () => "newTab",
          onChange: () => {},
          pending,
          error: field ? { field, message } : undefined,
        });
      await show(true);
      await act(async () => {
        button("Drawer").focus();
        button("Drawer").click();
      });
      assert.equal(selectedFrame().textContent, "Drawer");
      assert.ok(all("select").every((select) => select.disabled));
      await show(false, "floating.button");
      const failed = selectedFrame();
      assert.equal(failed.textContent, "Floating tab, has an error");
      assert.equal(document.activeElement, failed);
      assert.ok(failed.querySelector('[aria-hidden="true"].bg-destructive'));
      assert.equal(
        host.querySelector('[aria-invalid="true"]').id,
        "floating.button",
      );
      await act(async () => button("Main frame").click());
      await show(false, "floating.button");
      assert.equal(selectedFrame().textContent, "Main frame");
      assert.equal(failed.textContent, "Floating tab, has an error");
      assert.equal(all('[role="alert"]').length, 0);
      await show(false, "floating.thread");
      assert.equal(selectedFrame(), failed);
      assert.equal(
        host.querySelector('[aria-invalid="true"]').id,
        "floating.thread",
      );
      await act(async () => button("Main frame").click());
      await show(false, "floating.thread", "Permission denied.");
      assert.equal(selectedFrame(), failed);
      await show(false);
      assert.equal(failed.textContent, "Floating tab");
      assert.equal(all('[role="alert"]').length, 0);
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
      let saving;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        assert.equal(url, "/api/commands/me.updatePreferences");
        requests.push(JSON.parse(init.body));
        await saving.promise;
        if (reject)
          return Response.json(
            { error: { code: "forbidden", message: "Permission denied." } },
            { status: 403 },
          );
        return Response.json({ navigation: {} });
      });
      await render(NavigationSettings, {
        preferences: { "mainSplitRight.link": "floating" },
        session: { workspace: { id: "w" }, member: { id: "m" } },
        sidebarMode: "preview",
        floatingClickOutside: "keepOpen",
      });
      const get = (id) => document.getElementById(id);
      assert.equal(selectedFrame().textContent, "Main frame");
      const reset = button("Reset to defaults");
      async function submit(control, value) {
        saving = Promise.withResolvers();
        await act(async () => {
          if (control === reset) control.click();
          else {
            control.value = value;
            control.dispatchEvent(
              new window.Event("change", { bubbles: true }),
            );
          }
        });
        await waitFor(() => reset.disabled);
        assert.ok(all("select").every((select) => select.disabled));
        if (control === reset) {
          assert.equal(get("mainSplitRight.link").value, "newTab");
        } else {
          assert.equal(control.value, value);
        }
        if (control.id === "mainSplitLeft.thread") {
          await act(async () => button("Drawer").click());
          assert.equal(selectedFrame().textContent, "Drawer");
          assert.ok(get("drawer.thread").disabled);
        }
        saving.resolve();
        await waitFor(() => {
          if (reset.disabled) return false;
          const error = host.querySelector('[data-slot="field-error"]');
          if (!reject) return !error;
          return (
            error &&
            (control === reset ? reset : get(control.id))
              ?.getAttribute("aria-describedby")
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
        const frame = frames.find(([area]) => id.startsWith(`${area}.`));
        if (frame) await act(async () => button(frame[1]).click());
        const previous = get(id).value;
        await submit(get(id), next);
        const control = get(id);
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
      assert.equal(get("mainSplitRight.link").value, "floating");
      assert.equal(selectedFrame().textContent, "Second split frame");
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
      for (const [label, id, expected] of [
        ["First split frame", "mainSplitLeft.thread", "newTab"],
        ["Second split frame", "mainSplitRight.thread", "split"],
        ["Floating tab", "floating.link", "inPlace"],
      ]) {
        await act(async () => button(label).click());
        assert.equal(document.getElementById(id).value, expected);
      }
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

  await t.test("R-08/09/11: About updates", async (t) => {
    const { WorkspaceAbout } = await vite.ssrLoadModule(
      "/src/features/account/about.tsx",
    );
    const { serverInfoQuery } = await vite.ssrLoadModule("/src/web-release.ts");
    const app = { version: "0.1.1681", build: "7e4aa0fdcc81" };
    const snapshot = (status, extra) => ({
      app,
      status,
      target: null,
      ...extra,
    });
    const key = serverInfoQuery().queryKey;
    client.setQueryData(key, app);
    t.after(() => {
      delete window.workSystemUpdates;
    });
    const emit = (status, extra) =>
      act(async () => {
        window.dispatchEvent(
          new CustomEvent("work-system:update-state", {
            detail: snapshot(status, extra),
          }),
        );
      });
    const action = (label, busy = false) => {
      const row = host.querySelector('[data-slot="item"]');
      const control = row.querySelector('[data-slot="item-actions"] button');
      assert.equal(row.querySelectorAll("button").length, 1);
      assert.equal(control.textContent, label);
      assert.equal(control.disabled, busy);
      assert.equal(control.getAttribute("aria-busy"), busy ? "true" : null);
      const spinner = '[data-slot="spinner"]';
      assert.equal(row.querySelectorAll(spinner).length, Number(busy));
      if (busy) assert.ok(control.querySelector(spinner));
      return control;
    };
    const statusLine = () => host.querySelector('p[role="status"]');
    const clickTwice = (label) =>
      act(async () => {
        const control = action(label);
        control.click();
        control.click();
      });

    await t.test(
      "native progress wins over late checks and stays in one action",
      async () => {
        const checks = [];
        window.workSystemUpdates = {
          getState: async () => snapshot("up-to-date"),
          check() {
            const task = Promise.withResolvers();
            checks.push(task);
            return task.promise;
          },
        };
        await render(WorkspaceAbout, { key: "progress" });
        await clickTwice("Check for updates");
        assert.equal(checks.length, 1);
        action("Checking…", true);
        const line = statusLine();
        assert.ok(line.classList.contains("sr-only"));
        assert.equal(line.textContent, "Checking for updates…");
        await emit("downloading");
        action("Downloading…", true);
        assert.equal(line, statusLine());
        assert.ok(line.classList.contains("sr-only"));
        assert.equal(line.textContent, "Downloading update…");
        await emit("download-error");
        assert.equal(line.textContent, "Couldn't download the update.");
        assert.ok(!line.classList.contains("sr-only"));
        await clickTwice("Try again");
        assert.equal(checks.length, 2);
        await act(async () => checks[0].resolve(snapshot("up-to-date")));
        action("Checking…", true);
        await emit("downloading");
        action("Downloading…", true);
        await emit("ready");
        await act(async () => checks[1].reject(Error("late")));
        action("Restart now");
        assert.equal(line.textContent, "Update ready");
        assert.equal(all("button").length, 1);
      },
    );

    await t.test(
      "each bridge failure retries the original request in the App row",
      async () => {
        const cases = [
          [
            "getState",
            "up-to-date",
            null,
            "Couldn't read the installed app's update status.",
          ],
          [
            "check",
            "up-to-date",
            "Check for updates",
            "Couldn't check for updates.",
          ],
          ["restart", "ready", "Restart now", "Couldn't restart the app."],
          [
            "downloadInstaller",
            "install-error",
            "Download installer",
            "Couldn't download the installer.",
          ],
        ];
        for (const [method, initial, label, reason] of cases) {
          const retry = Promise.withResolvers();
          let calls = 0;
          window.workSystemUpdates = {
            getState: async () => snapshot(initial),
            [method]() {
              if (++calls === 1) throw Error("refused");
              return retry.promise;
            },
          };
          await render(WorkspaceAbout, { key: method });
          if (label) await act(async () => action(label).click());
          assert.equal(statusLine().textContent, reason);
          assert.equal(all("button").length, 1);
          assert.equal(all('[role="alert"]').length, 0);
          await clickTwice("Try again");
          assert.equal(calls, 2);
          action("Try again", true);
          assert.equal(statusLine().textContent, reason);
          await act(async () =>
            retry.resolve(
              method === "getState" || method === "check"
                ? snapshot("up-to-date")
                : undefined,
            ),
          );
          action(label ?? "Check for updates");
          assert.notEqual(statusLine().textContent, reason);
        }
      },
    );

    await t.test(
      "backup retry preserves native reasons and never rechecks the download",
      async () => {
        const reason =
          "The updated server couldn’t start with a copy of your workspace.";
        const first = Promise.withResolvers();
        const second = Promise.withResolvers();
        let restarts = 0;
        window.workSystemUpdates = {
          getState: async () => snapshot("ready"),
          restart: () => (++restarts === 1 ? first : second).promise,
        };
        await render(WorkspaceAbout, { key: "backup" });
        await clickTwice("Restart now");
        assert.equal(restarts, 1);
        await emit("backing-up");
        action("Backing up…", true);
        await emit("checking-update");
        action("Checking update…", true);
        await emit("backup-error", {
          failureStage: "preflight",
          failureReason: reason,
        });
        await clickTwice("Try again");
        assert.equal(restarts, 2);
        await act(async () => first.reject(Error("late")));
        action("Try again", true);
        assert.equal(
          statusLine().textContent,
          "Couldn't start the new version.",
        );
        assert.ok(host.textContent.includes(reason));
        await emit("backing-up");
        await act(async () => second.reject(Error("late")));
        action("Backing up…", true);
        assert.ok(!host.textContent.includes(reason));
        await emit("backup-error", {
          failureStage: "backup",
          failureReason: "Disk full",
        });
        await act(async () => action("Try again").click());
        action("Try again");
        assert.equal(
          statusLine().textContent,
          "Couldn't back up the workspace.",
        );
        assert.ok(host.textContent.includes("Disk full"));
      },
    );

    await t.test(
      "browser versions and server read errors stay independent",
      async () => {
        delete window.workSystemUpdates;
        await render(WorkspaceAbout, { key: "browser" });
        assert.equal(all("button").length, 0);
        assert.ok(host.textContent.includes(app.build));
        window.workSystemUpdates = {
          getState: async () => snapshot("download-error"),
        };
        await render(WorkspaceAbout, { key: "server" });
        await act(async () => {
          await assert.rejects(
            client.fetchQuery({
              queryKey: key,
              staleTime: 0,
              retry: false,
              queryFn: async () => {
                throw Error("Server unavailable");
              },
            }),
          );
        });
        await waitFor(() => host.querySelector('[role="alert"]'));
        action("Try again");
        assert.equal(statusLine().textContent, "Couldn't download the update.");
        const alert = host.querySelector('[role="alert"]');
        assert.match(alert.textContent, /Server unavailable/);
        assert.equal(alert.querySelector("button").textContent, "Try again");
        await emit("ready");
        action("Restart now");
        assert.equal(host.querySelector('[role="alert"]'), alert);
      },
    );
  });
});
