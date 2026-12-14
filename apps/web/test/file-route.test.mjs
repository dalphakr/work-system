import assert from "node:assert/strict";
import test from "node:test";
import { fileAddressOf, fileUrl, resolveFileLink } from "../src/file-route.ts";
import { fresh, restore, serialize } from "../src/layout.ts";

const origin = "https://workspace.test";
const sha = "ac".repeat(20);
const project = {
  id: "project-1",
  identifier: "WS",
  name: "Workspace",
  repository: "fixture/work",
  archived: false,
  defaultBranch: "main",
  visibility: "private",
  role: "member",
  memberCount: 1,
  defaultChannelId: null,
};
const signal = new AbortController().signal;

for (const [fragment, position] of [
  ["#L12-L18", { line: 12, endLine: 18 }],
  ["#page=3", { page: 3 }],
]) {
  test(`a commit file URL restores its exact path, revision and ${fragment}`, async (t) => {
    t.mock.method(globalThis, "fetch", async (url, init) => {
      assert.equal(url, "/api/commands/projects.browse");
      assert.deepEqual(JSON.parse(init.body), { archived: false });
      return Response.json({ projects: [project] });
    });
    const url = new URL(
      `/projects/WS/files/문서/hello%20%23%25.pdf?ref=${sha}${fragment}`,
      origin,
    );
    const entry = await resolveFileLink(url, signal);
    const { location, identifier } = entry;
    assert.deepEqual(fileAddressOf(location), {
      projectId: project.id,
      path: "문서/hello #%.pdf",
      ref: sha,
      refOrigin: { kind: "project" },
      ...position,
    });
    const layout = restore(serialize(fresh(location)), location);
    assert.equal(layout.tabs.length, 1);
    const restored = layout.frames[layout.focus].entries[0];
    assert.equal(fileUrl(restored, identifier, origin).href, url.href);
  });
}
test("comments use the same path on an archived project without a revision", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, init) =>
    Response.json({
      projects: JSON.parse(init.body).archived
        ? [{ ...project, archived: true }]
        : [],
    }),
  );
  const entry = await resolveFileLink(
    new URL("/projects/ws/comments/docs/a.md", origin),
    signal,
  );
  assert.equal(entry.location.kind, "fileComments");
  assert.equal(
    fileUrl(entry.location, entry.identifier, origin).pathname,
    "/projects/WS/comments/docs/a.md",
  );
});
test("invalid commit refs, encoded slashes and invalid ranges do not open a different file", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ projects: [] }),
  );
  for (const tail of ["a?ref=main", "a%2Fb", "a#L18-L12", "a#page=0"]) {
    await assert.rejects(
      resolveFileLink(new URL("/projects/WS/files/" + tail, origin), signal),
    );
  }
  assert.equal(request.mock.callCount(), 0);
  await assert.rejects(
    resolveFileLink(new URL("/projects/WS/files/a", origin), signal),
    /unavailable/,
  );
  assert.equal(request.mock.callCount(), 2);
});

test("reload keeps the local HEAD visit but opening its shared URL checks the project", async (t) => {
  const { historyAccessOf, historyTargets } = await import(
    "../src/history-access.ts"
  );
  const address = {
    projectId: project.id,
    path: "docs/notes.md",
    ref: sha,
    refOrigin: { kind: "local-head" },
    line: 12,
    endLine: 18,
  };
  const local = { kind: "file", id: JSON.stringify(address) };
  const layout = fresh(local);
  const widget = { owner: "markdown", position: { markdown: 1, top: 2750 } };
  layout.frames[layout.focus].entries[0].widgetState = widget;
  const saved = serialize(layout);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ projects: [project] }),
  );
  const share = fileUrl(local, project.identifier, origin);
  assert.equal(
    share.href,
    origin + "/projects/WS/files/docs/notes.md?ref=" + sha + "#L12-L18",
  );
  const { location } = await resolveFileLink(share, signal);
  const remote = fileAddressOf(location);
  assert.equal(remote.refOrigin.kind, "project");
  const restored = restore(saved, location, true);
  assert.equal(restored.tabs.length, 1);
  assert.equal(restored.focus, layout.focus);
  assert.deepEqual(
    restored.frames[restored.focus].entries[0].widgetState,
    widget,
  );
  assert.deepEqual(
    historyTargets(restored).map((target) => target.id),
    [local.id],
  );
  assert.equal(historyAccessOf(restored.historyAccess, local), "checking");

  const opened = restore(saved, location);
  assert.equal(opened.frames[opened.focus].entries[0].id, location.id);
  for (const change of [
    { projectId: "other" },
    { path: "docs/other.md" },
    { ref: "ab".repeat(20) },
    { refOrigin: { kind: "pull", pullId: "pull-1" } },
    { line: 13 },
    { endLine: 19 },
    { page: 2, line: undefined, endLine: undefined },
  ]) {
    const id = JSON.stringify({ ...remote, ...change });
    const next = restore(saved, { kind: "file", id }, true);
    assert.equal(next.frames[next.focus].entries[0].id, id);
  }
});

test("the server-confirmed pull survives history, fresh links and a child Preview at the same SHA", async (t) => {
  const { bindFrameFile, current } = await import("../src/layout.ts");
  const { registerPinnedParent, fromPinnedParent } = await import(
    "../src/pinned-file.ts"
  );
  const base = { projectId: project.id, path: "docs/notes.md", ref: sha };
  const source = { ...base, refOrigin: { kind: "pull", pullId: "pull-1" } };
  const requested = {
    kind: "file",
    id: JSON.stringify({ ...base, page: 3, refOrigin: { kind: "project" } }),
  };
  const s = fresh(requested);
  bindFrameFile(s, s.focus, requested, source);
  const saved = restore(serialize(s));
  const focused = current(saved.frames[saved.focus]);
  assert.deepEqual(fileAddressOf(focused), { ...source, page: 3 });
  assert.equal(saved.frames[saved.focus].entries.length, 1);
  const url = fileUrl(focused, "WS", origin);
  assert.equal(url.searchParams.get("pullId"), "pull-1");
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ projects: [project] }),
  );
  const restored = await resolveFileLink(url, signal);
  assert.deepEqual(fileAddressOf(restored.location), fileAddressOf(focused));
  bindFrameFile(saved, saved.focus, focused, {
    ...source,
    refOrigin: { kind: "pull", pullId: "pull-2" },
  });
  assert.deepEqual(
    fileAddressOf(current(saved.frames[saved.focus])),
    fileAddressOf(focused),
  );
  const release = registerPinnedParent("parent", source);
  const child = {
    projectId: project.id,
    filePath: "docs/diagram.png",
    fileSource: "remote",
  };
  assert.deepEqual(fromPinnedParent(child, "parent"), {
    ...child,
    ref: sha,
    refOrigin: source.refOrigin,
  });
  const other = { ...child, projectId: "other" };
  assert.equal(fromPinnedParent(other, "parent"), other);
  const attachment = { attachmentId: "attachment" };
  assert.equal(fromPinnedParent(attachment, "parent"), attachment);
  release();
  assert.equal(fromPinnedParent(child, "parent"), child);
});

test("share links follow the selected registration and round-trip on another device", async (t) => {
  const { locationUrl, browserLocation } = await import(
    "../src/location-url.ts"
  );
  const { createFileMentionContext } = await import(
    "../src/file-mentions/context.ts"
  );
  const { handleFileAction } = await import(
    "../src/features/local/file-navigation.ts"
  );
  const prior = globalThis.window;
  const device = { location: new URL("http://127.0.0.1:49180/") };
  globalThis.window = device;
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let copied;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (s) => {
        copied = s;
      },
    },
  });
  t.after(() => {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else delete navigator.clipboard;
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/api/commands/projects.browse");
    return Response.json({ projects: [project] });
  });
  const thread = { kind: "thread", id: "root/한 글" };
  const address = {
    projectId: project.id,
    path: "자료/a #2.md",
    ref: "ac".repeat(32),
    refOrigin: { kind: "pull", pullId: "pr-17" },
    line: 12,
    endLine: 18,
  };
  const file = { kind: "file", id: JSON.stringify(address) };
  for (const origin of [
    "https://first.example.test",
    "http://second.example.test:8081",
    device.location.origin,
  ]) {
    device.workSystemWorkspaces =
      origin === device.location.origin ? undefined : { origin };
    const link = locationUrl(thread);
    assert.equal(link.origin, origin);
    globalThis.window = { location: link };
    assert.deepEqual(browserLocation(), thread);
    globalThis.window = device;
    const share = locationUrl(file, project.identifier);
    assert.equal(share.origin, origin);
    assert.equal(share.searchParams.get("pullId"), "pr-17");
    assert.equal(share.hash, "#L12-L18");
    await handleFileAction(
      assert.fail,
      project.identifier,
      address,
      "copy-link",
    );
    assert.equal(copied, share.href);
    const restored = await resolveFileLink(new URL(copied), signal);
    assert.deepEqual(
      JSON.parse(JSON.stringify(fileAddressOf(restored.location))),
      address,
    );
    for (const currentProjectId of [undefined, project.id]) {
      const mentions = createFileMentionContext({
        origin,
        currentProjectId,
        sources: [{ ...project, projectId: project.id, paths: [address.path] }],
        onFileAction: assert.fail,
      });
      assert.deepEqual(mentions.resolveFileLink(copied), address);
      const foreign = new URL(
        share.pathname + share.search + share.hash,
        "https://elsewhere.example.test",
      );
      assert.equal(mentions.resolveFileLink(foreign.href), undefined);
    }
    const comments = locationUrl(
      { ...file, kind: "fileComments" },
      project.identifier,
    );
    assert.equal(comments.origin, origin);
    assert.deepEqual((await resolveFileLink(comments, signal)).location, {
      kind: "fileComments",
      id: JSON.stringify({ projectId: project.id, path: address.path }),
      title: "Comments",
    });
  }
});

test("a shared attachment opens the recipient's File while reload keeps the chosen viewer and page", async (t) => {
  const { attachmentShareUrl, browserLocation, browserUrl, locationUrl } =
    await import("../src/location-url.ts");
  const prior = globalThis.window;
  t.after(() => {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  });
  const attachmentId = "82dd2508-80d9-4b8f-83a7-a584aba3d28a";
  const file = { kind: "file", id: JSON.stringify({ attachmentId }) };
  const builtin = {
    kind: "file",
    id: JSON.stringify({ attachmentId, fileViewer: "builtin", page: 2 }),
  };
  const installed = {
    kind: "plugin",
    id: JSON.stringify({
      source: "installed",
      pluginId: "viewer",
      entrypoint: "file",
      attachmentId,
      page: 3,
    }),
  };
  const local = {
    kind: "file",
    id: JSON.stringify({ attachmentId, attachmentSource: "local" }),
  };
  for (const origin of [
    "https://first.example.test",
    "http://second.example.test:8081",
    undefined,
  ]) {
    const location = new URL("http://127.0.0.1:49180/");
    globalThis.window = {
      location,
      workSystemWorkspaces: origin && { origin },
    };
    const share = attachmentShareUrl(attachmentId);
    assert.equal(
      share.href,
      (origin ?? location.origin) + "/attachments/" + attachmentId,
    );
    assert.equal(browserUrl(file).href, share.href);
    for (const place of [file, builtin, installed]) {
      assert.equal(locationUrl(place).href, share.href);
      const address = browserUrl(place);
      globalThis.window.location = address;
      assert.deepEqual(browserLocation(), place);
    }
    assert.equal(locationUrl(local).pathname, "/");
    globalThis.window.location = share;
    assert.deepEqual(browserLocation(), file);
  }
  assert.throws(() => attachmentShareUrl("../thread"));
  globalThis.window.location = new URL(
    "https://first.example.test/attachments/invalid",
  );
  assert.equal(browserLocation(), undefined);
});

test("opening a shared attachment through different replies preserves each visit's host-only hint", async (t) => {
  const {
    attachmentPostOf,
    withAttachmentPost,
    browserUrl,
    locationUrl,
    browserLocation,
  } = await import("../src/location-url.ts");
  const { fresh, navigate, current, restore, serialize } = await import(
    "../src/layout.ts"
  );
  const old = globalThis.window;
  t.after(() => {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  });
  globalThis.window = { location: new URL("https://example.test/") };
  const attachmentId = "a5b86810-35ea-4faf-b08f-7e5c4016ce68";
  const a = "cd69d4a3-6db2-42d6-9ced-e085ca8359c2",
    b = "c1f78f4a-f661-4dec-8aed-c762954ceae6";
  const loc = { kind: "file", id: JSON.stringify({ attachmentId }) };
  const first = withAttachmentPost(loc, attachmentId, a),
    second = withAttachmentPost(loc, attachmentId, b);
  assert.deepEqual(attachmentPostOf(first), { attachmentId, postId: a });
  assert.equal(withAttachmentPost(loc, b, a), loc);
  const state = fresh(first);
  navigate(state, state.focus, second, { target: "current" });
  const frame = state.frames[state.focus];
  assert.equal(frame.entries.length, 2);
  assert.deepEqual(frame.entries.map(attachmentPostOf), [
    { attachmentId, postId: a },
    { attachmentId, postId: b },
  ]);
  const share = locationUrl(second);
  assert.equal(share.pathname, "/attachments/" + attachmentId);
  assert.ok(!browserUrl(second).href.includes(b));
  globalThis.window.location = share;
  const recipient = restore(serialize(state), browserLocation());
  assert.equal(
    attachmentPostOf(current(recipient.frames[recipient.focus])),
    undefined,
  );
});

test("local change links share only the selected path and its optional original issue", async (t) => {
  const { parseFileLink } = await import("../src/file-route.ts");
  const projectId = crypto.randomUUID(),
    threadId = crypto.randomUUID(),
    path = "거래처/한빛 #1.company";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ projects: [{ ...project, id: projectId }] }),
  );
  for (const issue of [undefined, threadId]) {
    const location = {
      kind: "project-change-diff",
      id: JSON.stringify({
        projectId,
        path,
        threadId: issue,
        paths: [path + "/private.md"],
        branch: "private-branch",
      }),
    };
    const url = fileUrl(location, "WS", origin);
    assert.equal(
      url.pathname,
      "/projects/WS/local-changes/" +
        path.split("/").map(encodeURIComponent).join("/"),
    );
    assert.deepEqual([...url.searchParams], issue ? [["threadId", issue]] : []);
    assert.equal(url.hash, "");
    assert.equal(parseFileLink(url), undefined);
    const opened = await resolveFileLink(url, signal);
    assert.deepEqual(JSON.parse(opened.location.id), {
      projectId,
      ...(issue && { threadId: issue }),
      path,
    });
    assert.equal(opened.location.kind, location.kind);
  }
  for (const suffix of [
    "?threadId=",
    "?threadId=bad",
    "?threadId=" + threadId + "&threadId=" + threadId,
    "?paths=secret",
    "#L2",
  ]) {
    await assert.rejects(
      resolveFileLink(
        new URL("/projects/WS/local-changes/docs/a" + suffix, origin),
        signal,
      ),
    );
  }
  const agent = {
    kind: "project-change-diff",
    id: JSON.stringify({
      threadId,
      runId: crypto.randomUUID(),
      answerId: crypto.randomUUID(),
    }),
  };
  assert.equal(fileUrl(agent, "WS", origin), undefined);
});

test("a compare link keeps both versions, the original path and the pull", async (t) => {
  const { fileCompareLocation, parseFileLink } = await import(
    "../src/file-route.ts"
  );
  const head = "bd".repeat(20);
  const path = "거래처/한빛 #1.company";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ projects: [project] }),
  );
  for (const address of [
    {
      projectId: project.id,
      path,
      base: sha,
      head,
      basePath: "거래처/old.company",
      pullId: "pull-7",
    },
    { projectId: project.id, path, base: sha, head: "working" },
  ]) {
    const location = fileCompareLocation(address);
    assert.equal(location.title, "한빛 #1.company");
    const url = fileUrl(location, "WS", origin);
    assert.equal(
      url.pathname,
      "/projects/WS/compare/" +
        path.split("/").map(encodeURIComponent).join("/"),
    );
    assert.equal(url.searchParams.get("head"), address.head);
    assert.equal(parseFileLink(url), undefined);
    const opened = await resolveFileLink(url, signal);
    assert.equal(opened.location.kind, "fileCompare");
    assert.deepEqual(JSON.parse(opened.location.id), address);
    // The File chosen with Open with stays with the frame and is left out of the link.
    const chosen = fileCompareLocation({
      ...address,
      view: { pluginId: "finder-tags", source: "installed" },
    });
    assert.equal(fileUrl(chosen, "WS", origin).href, url.href);
  }
  for (const suffix of [
    `?base=${sha}`,
    `?base=${sha}&head=main`,
    `?base=${sha}&head=working&pullId=pull-7`,
    `?base=${sha}&head=${head}&head=${head}`,
    `?base=${sha}&head=${head}&ref=${sha}`,
    `?base=${sha}&head=${head}#L2`,
  ]) {
    await assert.rejects(
      resolveFileLink(
        new URL("/projects/WS/compare/docs/a.png" + suffix, origin),
        signal,
      ),
    );
  }
});

test("Schema and Table addresses encode each name separately and survive reload", async (t) => {
  const { browserLocation, locationUrl } = await import(
    "../src/location-url.ts"
  );
  const {
    databaseSettingsLocation,
    schemaLocation,
    tableLocation,
    tableHistoryLocation,
  } = await import("../src/features/structured-data/location.ts");
  const prior = globalThis.window;
  t.after(() => {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  });
  globalThis.window = { location: new URL("https://workspace.example/") };
  const settings = databaseSettingsLocation("workspace");
  globalThis.window.location = locationUrl(settings);
  assert.equal(globalThis.window.location.pathname, "/data/workspace/settings");
  assert.deepEqual(browserLocation(), settings);
  const location = schemaLocation("workspace", "QA 목록/%#");
  globalThis.window.location = locationUrl(location);
  assert.equal(
    globalThis.window.location.pathname,
    "/data/workspace/schemas/QA%20%EB%AA%A9%EB%A1%9D%2F%25%23",
  );
  assert.deepEqual(browserLocation(), location);
  const table = tableLocation("workspace", "QA 목록/%#", "items/100% #1");
  globalThis.window.location = locationUrl(table);
  assert.equal(
    globalThis.window.location.pathname,
    "/data/workspace/schemas/QA%20%EB%AA%A9%EB%A1%9D%2F%25%23/tables/items%2F100%25%20%231",
  );
  assert.deepEqual(browserLocation(), table);
  const spellings = [
    ["public", "public"],
    [".", ":."],
    ["..", ":.."],
    [":.", "%3A."],
    [":..", "%3A.."],
    ["%2E", "%252E"],
    ["%3A..", "%253A.."],
    ["quarter.1", "quarter.1"],
  ];
  for (const [schema, schemaSegment] of spellings) {
    const schemaPath = `/data/workspace/schemas/${schemaSegment}`;
    const place = schemaLocation("workspace", schema);
    assert.equal(locationUrl(place).pathname, schemaPath);
    globalThis.window.location = new URL(
      schemaPath,
      "https://workspace.example",
    );
    assert.deepEqual(browserLocation(), place);
    for (const [name, segment] of spellings) {
      const place = tableLocation("workspace", schema, name);
      const path = `${schemaPath}/tables/${segment}`;
      assert.equal(locationUrl(place).pathname, path);
      globalThis.window.location = new URL(path, "https://workspace.example");
      assert.deepEqual(browserLocation(), place);
      const history = tableHistoryLocation("workspace", schema, name);
      assert.equal(locationUrl(history).pathname, path + "/history");
      globalThis.window.location = locationUrl(history);
      assert.deepEqual(browserLocation(), history);
    }
  }
  globalThis.window.location = locationUrl(table);
  globalThis.window.location.search = "branch=PRA-003";
  assert.deepEqual(
    browserLocation(),
    tableLocation("workspace", "QA 목록/%#", "items/100% #1", {
      branch: "PRA-003",
    }),
  );
  globalThis.window.location.search = "row=1";
  assert.deepEqual(
    browserLocation(),
    tableLocation("workspace", "QA 목록/%#", "items/100% #1", { row: ["1"] }),
  );
  for (const query of ["row=1&row=2", "branch=", "unknown=1"]) {
    globalThis.window.location.search = query;
    assert.equal(browserLocation(), undefined);
  }
  globalThis.window.location = new URL(
    "https://workspace.example/data/workspace/schemas/%ZZ",
  );
  assert.equal(browserLocation(), undefined);
});
