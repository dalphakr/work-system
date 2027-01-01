import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  githubCommands,
  grantCommands,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  active,
  pop,
  push,
  rootNavigation,
  withoutProjectDirectory,
} from "../src/navigation.ts";
import type { DirectoryProject } from "../src/project-directory.ts";

const phone = {
  workSystemReceive(_text: string) {},
  WorkSystemMobile: {
    postMessage(_text: string) {
      assert.fail("Unexpected native request");
    },
  },
};
Object.defineProperty(globalThis, "window", {
  value: phone,
  configurable: true,
});
const { Workspace, RequestError } = await import("../src/api.ts");
const { DirectoryRow } = await import("../src/browse-projects.tsx");
const {
  canBrowseProjects,
  directoryChannel,
  directoryKey,
  directoryRows,
  joinDirectoryProject,
  projectJoinFailure,
} = await import("../src/project-directory.ts");

const owner = accountCommands.getSession.output.parse({
  member: {
    id: "a",
    name: "Alex",
    email: "a@example.test",
    active: true,
    role: "owner",
  },
  workspace: { id: "team", name: "Team" },
  preferences: { navigation: {} },
});
const budget: DirectoryProject = {
  id: "budget",
  name: "Launch budget",
  identifier: "BUD",
  repository: "team/costs",
  role: null,
  memberCount: 7,
  defaultChannelId: null,
  visibility: "private",
  archived: false,
};
const design: DirectoryProject = {
  ...budget,
  id: "design",
  name: "Design",
  identifier: "DES",
  visibility: "public",
  repository: "team/design",
  defaultChannelId: "general",
};

test("losing workspace ownership retires the directory even behind a channel or another tab", () => {
  assert.ok(canBrowseProjects(owner.member));
  assert.ok(!canBrowseProjects({ role: "owner", active: false }));
  for (const role of ["admin", "member"] as const)
    assert.ok(!canBrowseProjects({ role, active: true }));
  const browse = push(rootNavigation(), { kind: "projectDirectory" });
  const channel = push(browse, { kind: "channel", id: "general" });
  assert.deepEqual(active(pop(channel)), active(browse));
  assert.equal(active(withoutProjectDirectory(browse)).route.kind, "home");
  const after = withoutProjectDirectory({ ...channel, tab: "dm" });
  assert.equal(after.tab, "dm");
  assert.equal(active(pop({ ...after, tab: "home" })).route.kind, "home");
});

test("search is section-specific and an ID alone cannot open a private or archived project", () => {
  const archived = { ...design, archived: true };
  const rows = [budget, design, archived];
  for (const term of [" Launch ", "bud", "TEAM/COSTS"])
    assert.deepEqual(directoryRows(rows, false, term), [budget]);
  assert.deepEqual(directoryRows(rows, true, "design"), [archived]);
  assert.equal(
    directoryChannel({ ...budget, defaultChannelId: "secret" }),
    null,
  );
  assert.equal(directoryChannel(archived), null);
  assert.equal(directoryChannel({ ...budget, role: "owner" }), null);
  assert.equal(directoryChannel({ ...archived, role: "member" }), "general");
  assert.equal(directoryChannel(design), "general");
});

test("a stale owner or unavailable directory cannot dispatch a project join", async (t) => {
  const api = new Workspace("https://team.example.test", "ios");
  const cache = new QueryClient();
  t.after(() => {
    api.dispose();
    cache.clear();
  });
  const send = t.mock.method(phone.WorkSystemMobile, "postMessage");
  const join = () => joinDirectoryProject(api, cache, owner, budget.id);
  const key = directoryKey(owner, false);
  cache.setQueryData(key, { projects: [budget] });
  for (const current of [
    { ...owner, member: { ...owner.member, role: "member" } },
    { ...owner, member: { ...owner.member, id: "other" } },
    { ...owner, workspace: { ...owner.workspace, id: "other" } },
  ]) {
    await cache.fetchQuery({ queryKey: ["identity"], queryFn: () => current });
    await join();
  }
  await cache.fetchQuery({ queryKey: ["identity"], queryFn: () => owner });
  cache.removeQueries({ queryKey: key });
  await join();
  for (const project of [
    { ...budget, archived: true },
    { ...budget, role: "member" },
  ]) {
    cache.setQueryData(key, { projects: [project] });
    await join();
  }
  assert.equal(send.mock.callCount(), 0);
});

test("the native bridge lists without GitHub and refreshes membership only after an explicit join", async (t) => {
  const api = new Workspace("https://team.example.test", "android");
  const cache = new QueryClient();
  const requests: string[] = [];
  const joined = {
    ...budget,
    role: "member",
    defaultChannelId: "private",
    memberCount: 8,
  };
  let accepted = false;
  t.mock.method(phone.WorkSystemMobile, "postMessage", (message: string) => {
    const { id, op, name, body } = JSON.parse(message);
    assert.equal(op, "command");
    requests.push(name);
    if (name === "projects.join") {
      assert.deepEqual(body, { projectId: budget.id });
      accepted = true;
    } else {
      assert.equal(name, "projects.directory");
      assert.deepEqual(body, { archived: false });
    }
    const result =
      name === "projects.join"
        ? { ...joined, defaultBranch: "main" }
        : { projects: [accepted ? joined : budget] };
    queueMicrotask(() =>
      phone.workSystemReceive(
        JSON.stringify({ id, value: { status: 200, body: result } }),
      ),
    );
  });
  const list = new QueryObserver(cache, {
    queryKey: directoryKey(owner, false),
    queryFn: () => api.call(projectCommands.directory, { archived: false }),
    retry: false,
  });
  const stop = list.subscribe(() => {});
  t.after(() => {
    stop();
    api.dispose();
    cache.clear();
  });
  await list.refetch();
  assert.deepEqual(requests, ["projects.directory"]);
  assert.deepEqual(list.getCurrentResult().data?.projects, [budget]);
  await cache.fetchQuery({ queryKey: ["identity"], queryFn: () => owner });
  let refreshed = 0;
  for (const key of [
    ["files", projectCommands.list.name, {}],
    ["chat", conversationCommands.listChannels.name, { joinedOnly: true }],
  ])
    await cache.fetchQuery({ queryKey: key, queryFn: () => ++refreshed });
  await joinDirectoryProject(api, cache, owner, budget.id);
  assert.deepEqual(requests, [
    "projects.directory",
    "projects.join",
    "projects.directory",
  ]);
  assert.deepEqual(list.getCurrentResult().data?.projects, [joined]);
  assert.equal(refreshed, 4);
  await assert.rejects(api.call(githubCommands.authorize, {}), {
    code: "unsupported",
  });
  await assert.rejects(
    api.call(grantCommands.retry, { projectId: budget.id, userId: "a" }),
    { code: "unsupported" },
  );
  await assert.rejects(
    api.call(managementCommands.addMembers, {
      projectId: budget.id,
      memberIds: ["a"],
    }),
    { code: "unsupported" },
  );
});

test("Join distinguishes account and write failures without exposing upstream text", () => {
  const failure = (code: string) =>
    projectJoinFailure(new RequestError(code, "upstream details", 403));
  assert.equal(
    failure("github_account_missing"),
    "Connect your GitHub account on desktop.",
  );
  for (const code of ["github_account_expired", "github_authorization_failed"])
    assert.equal(failure(code), "Reconnect your GitHub account on desktop.");
  assert.equal(
    failure("repository_write_required"),
    "You need GitHub write access to join.",
  );
  assert.equal(
    projectJoinFailure(new Error("offline")),
    "Couldn’t join. Can’t reach the server.",
  );
  assert.doesNotMatch(failure("github_error"), /upstream/);
});

function renderRow(project: DirectoryProject, pending = false) {
  return renderToStaticMarkup(
    createElement(DirectoryRow, {
      project,
      pending,
      onOpen: () => assert.fail("Unexpected navigation"),
      onJoin: () => assert.fail("Unexpected join"),
    }),
  );
}

test("pending joins keep the same row controls and never place feedback in the list", () => {
  const both = renderRow(design, true) + renderRow(budget, true);
  assert.equal(both.match(/aria-busy="true"/g)?.length, 2);
  const waiting = renderRow(design, true) + renderRow(budget);
  assert.match(waiting, /aria-label="Joining Design"/);
  assert.match(waiting, /aria-label="Join Launch budget"/);
  assert.doesNotMatch(waiting, /<button[^>]+aria-label="Launch budget,/);
  assert.doesNotMatch(
    waiting + both,
    /aria-describedby|role="alert"|f-problem/,
  );
});

test("the count precedes the action and readable rows announce metadata once", () => {
  const privateRow = renderRow({ ...budget, memberCount: 1 });
  assert.match(
    privateRow,
    /class="l1"><b>Launch budget<\/b><\/span><span class="l2"><span class="project-key">BUD/,
  );
  assert.match(
    privateRow,
    /class="repo">team\/costs.*class="right-group"><span class="people">.*1<span class="f-sr"> member<\/span>.*class="state"/,
  );
  const joined = renderRow({ ...design, role: "member", memberCount: 12108 });
  assert.match(
    joined,
    /aria-label="Design, DES, team\/design, 12,108 members, joined"/,
  );
  assert.match(
    joined,
    /class="people" aria-hidden="true".*class="joined" aria-hidden="true"/,
  );
  const archive = renderRow({ ...design, archived: true });
  assert.match(archive, /class="people"/);
  assert.doesNotMatch(archive, /<button|class="state"/);
});
