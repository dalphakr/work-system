import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  managementCommands,
  repositoryName,
  suggestProjectIdentifier,
} from "@work-system/protocol/projects";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { suggestRepositoryName } from "../../../packages/ui/src/patterns/project/new-project-defaults.ts";

test("PJ-04/05: suggestions respect repository limits and preserve the project spelling", () => {
  for (const [name, slug, identifier] of [
    [" Project A ", "Project-A", "PRA"],
    ["Design", "Design", "DES"],
    ["Q4_Mobile 2.0", "Q4_Mobile-2.0", "QM"],
    ["Caf\u00e9", "Cafe", "CAF"],
    ["\uc11c\uc6b8 \ucea0\ud398\uc778", "seoul-kaempein", "SEK"],
  ]) {
    assert.equal(suggestRepositoryName(name), slug);
    assert.equal(suggestRepositoryName(name.normalize("NFD")), slug);
    assert.equal(suggestProjectIdentifier(name, slug), identifier);
  }
  assert.equal(suggestRepositoryName("  "), "");
  for (const name of [
    ".notes",
    "\u6771\u4eac",
    "\ud83d\ude80",
    "\ud55c".repeat(50),
  ]) {
    const slug = suggestRepositoryName(name);
    assert.match(slug, /[a-z0-9]/i);
    assert.ok(repositoryName.safeParse(`team/${slug}`).success);
  }
});

test("New project dialog", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "Element",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLButtonElement",
    "Node",
    "ShadowRoot",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
    "customElements",
    "AbortController",
    "DOMRect",
    "PointerEvent",
    "NodeFilter",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  globalThis.WebSocket = class {
    close() {}
  };
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  const { createElement: h } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const { userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(async () => {
    await vite.close();
    dom.window.close();
  });
  const { NewProject } = await vite.ssrLoadModule(
    "/src/features/projects/new-project.tsx",
  );
  const field = (label) =>
    Array.from(document.querySelectorAll("label")).find(
      (item) => item.textContent === label,
    )?.control;
  const button = (label) =>
    Array.from(document.querySelectorAll("button")).find(
      (item) => item.textContent === label,
    );
  const option = (name) =>
    Array.from(document.querySelectorAll('[role="option"]')).find((item) =>
      item.textContent.startsWith(name),
    );
  const create = () => button("Create project");
  const wait = async (condition) => {
    const until = Date.now() + 3000;
    while (!condition() && Date.now() < until) await delay(10);
    assert.ok(condition(), document.body.textContent);
  };
  const fill = async (label, value) => {
    await user.clear(field(label));
    await user.paste(value);
  };
  function open(
    t,
    {
      owners = [{ login: "team" }],
      configured = true,
      role = "member",
      beforeSuggestion,
    } = {},
  ) {
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Infinity },
        mutations: { gcTime: Infinity },
      },
    });
    const root = createRoot(document.querySelector("main"));
    t.after(() => {
      root.unmount();
      client.clear();
    });
    const attempts = [];
    const command = async ({ name }, input) => {
      switch (name) {
        case "projects.github.status":
          return { configured, login: "author" };
        case "projects.github.repositoryOwner":
          return { owner: "unavailable", owners };
        case "projects.github.members":
          return { memberIds: ["me"] };
        case "member.list":
          return { members: [{ id: "me", name: "Author", active: true }] };
        case "projects.github.repositories":
          return {
            repositories: ["team/website", "team/claimed"],
            connections: [
              { repository: "team/claimed", projectName: "Hidden" },
            ],
            hasMore: false,
          };
        case "projects.identifier": {
          await beforeSuggestion?.(input);
          const taken = ["PRA", "PRA2"];
          return {
            suggestion: suggestProjectIdentifier(
              input.name,
              input.repository,
              taken,
            ),
            taken: taken.includes(input.candidate),
          };
        }
        case "projects.create":
          attempts.push(managementCommands.create.input.parse(input));
          return { ...input, channelId: "general" };
        default:
          throw Error(name);
      }
    };
    const session = {
      member: { id: "me", role },
      workspace: { id: "ws", name: "Team" },
    };
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(NewProject, { session, command, navigate() {} }),
      ),
    );
    return attempts;
  }

  await t.test(
    "name first, available identifier, independent edits, and new repository submission",
    async (t) => {
      const attempts = open(t);
      await wait(() => field("Project name") === document.activeElement);
      assert.equal(
        document.querySelector("fieldset input"),
        field("Project name"),
      );
      assert.ok(create().disabled);
      await fill("Project name", "Project A");
      await wait(
        () => field("Identifier").value === "PRA3" && !create().disabled,
      );
      assert.equal(field("Repository name").value, "Project-A");
      await fill("Repository name", "web-app");
      await fill("Project name", "Design");
      assert.equal(field("Repository name").value, "web-app");
      assert.equal(field("Identifier").value, "DES");
      await fill("Identifier", "ux9");
      await user.click(button("Existing repository"));
      assert.equal(field("Project name").value, "Design");
      assert.ok(create().disabled);
      await fill("Project name", "Site");
      await user.click(button("New repository"));
      await wait(() => !create().disabled);
      assert.equal(field("Identifier").value, "UX9");
      assert.equal(field("Repository name").value, "web-app");
      await user.click(create());
      await wait(() => attempts.length === 1);
      assert.deepEqual(attempts, [
        {
          name: "Site",
          repository: "team/web-app",
          identifier: "UX9",
          createRepository: true,
          visibility: "public",
          memberIds: ["me"],
        },
      ]);
    },
  );

  await t.test(
    "identifier edits leave repository suggestions live and invalid values block creation",
    async (t) => {
      const attempts = open(t);
      await wait(() => field("Project name"));
      const name = "\uc11c\uc6b8 \ucea0\ud398\uc778";
      await fill("Project name", name);
      await wait(() => !create().disabled);
      assert.equal(field("Project name").value, name);
      assert.equal(field("Repository name").value, "seoul-kaempein");
      assert.equal(field("Identifier").value, "SEK");
      await fill("Identifier", "pra");
      await wait(() => document.body.textContent.includes("already in use"));
      assert.ok(create().disabled);
      await fill("Identifier", "1x");
      assert.equal(field("Identifier").getAttribute("aria-invalid"), "true");
      assert.ok(create().disabled);
      await fill("Identifier", "app");
      await fill("Project name", "Project B");
      assert.equal(field("Identifier").value, "APP");
      assert.equal(field("Repository name").value, "Project-B");
      await fill("Repository name", ".bad/name");
      assert.equal(
        field("Repository name").getAttribute("aria-invalid"),
        "true",
      );
      assert.ok(create().disabled);
      await user.clear(field("Repository name"));
      await wait(() => !create().disabled);
      assert.equal(field("Repository name").placeholder, "Project-B");
      await user.click(create());
      await wait(() => attempts.length === 1);
      assert.equal(attempts[0].repository, "team/Project-B");
    },
  );

  await t.test(
    "a late suggestion cannot replace the edited identifier or change an existing repository",
    async (t) => {
      const pending = Promise.withResolvers();
      let requested = false;
      const attempts = open(t, {
        beforeSuggestion(input) {
          if (input.candidate === undefined) {
            requested = true;
            return pending.promise;
          }
        },
      });
      await wait(() => field("Project name"));
      await fill("Project name", "Project A");
      await wait(() => requested);
      assert.equal(field("Identifier").value, "PRA");
      assert.ok(create().disabled);
      await fill("Identifier", "custom");
      await wait(() => !create().disabled);
      pending.resolve();
      await user.click(button("Existing repository"));
      await user.click(field("Repository"));
      await wait(() => option("team/website"));
      await user.click(option("team/website"));
      await wait(() => !create().disabled);
      assert.equal(field("Project name").value, "Project A");
      assert.equal(field("Identifier").value, "CUSTOM");
      await user.click(create());
      await wait(() => attempts.length === 1);
      assert.equal(attempts[0].repository, "team/website");
      assert.equal(attempts[0].identifier, "CUSTOM");
      assert.equal(attempts[0].name, "Project A");
    },
  );

  await t.test(
    "an existing repository remains usable without permission to create a new one",
    async (t) => {
      const attempts = open(t, { owners: [] });
      await wait(() => field("Repository"));
      assert.equal(
        button("New repository").getAttribute("aria-disabled"),
        "true",
      );
      await user.click(button("New repository"));
      assert.ok(field("Repository") && !field("Repository name"));
      await user.click(field("Repository"));
      await wait(() => option("team/website"));
      assert.equal(
        option("team/claimed").getAttribute("aria-disabled"),
        "true",
      );
      assert.ok(!document.body.textContent.includes("Hidden"));
      await user.click(option("team/website"));
      await wait(() => !create().disabled);
      assert.equal(field("Project name").value, "website");
      assert.equal(field("Identifier").value, "WEB");
      await user.click(create());
      await wait(() => attempts.length === 1);
      assert.equal(attempts[0].visibility, "private");
      assert.equal(attempts[0].repository, "team/website");
      assert.equal(attempts[0].createRepository, false);
    },
  );

  for (const role of ["member", "admin"]) {
    await t.test(`GitHub setup access for ${role}`, async (t) => {
      open(t, { configured: false, role });
      await wait(() =>
        document.querySelector('[data-slot="github-not-ready"]'),
      );
      assert.equal(!!button("Open workspace settings"), role === "admin");
      assert.ok(!create() && !field("Project name"));
    });
  }
});
