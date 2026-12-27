import assert from "node:assert/strict";
import test from "node:test";
import {
  controlJob,
  jobBinding,
  jobScope,
  snapshots,
  verifiedSnapshots,
} from "../src/features/plugins/job-access.ts";

const target = {
  entrypoint: "file",
  pluginId: "editor",
  projectId: "p",
  fileSource: "local",
  source: "installed",
};
const view = {
  pluginId: "editor",
  releaseId: "r",
  hostContext: {
    workspace: { id: "w" },
    member: { id: "m" },
    file: {
      projectId: "p",
      resourceUri: "ws-file://p/a",
      writable: true,
      kind: "file",
    },
  },
};
const checkout = "a".repeat(64);
const scope = jobScope(view, target, checkout);
const fixture = () => {
  const calls = [];
  const controller = new AbortController();
  const ticket = {
    scope,
    name: "output",
    status: "running",
    progress: 0.25,
    task: "operation",
    id: "1",
    lifetime: controller.signal,
    verify: async () => {
      calls.push("grant");
    },
    save: async () => {
      calls.push("save");
    },
    close: () => calls.push("cancel"),
    payload: new Blob(["secret"]),
    label: "Private status",
  };
  const jobs = new Set([ticket]);
  const caller = new AbortController();
  const act = (action, opts = {}) =>
    controlJob(
      jobs,
      opts.scope ?? scope,
      { action, id: opts.id ?? "1" },
      caller.signal,
      async () => opts.trusted ?? true,
      opts.verify ?? (async () => {}),
      opts.live ?? (() => {}),
      () => calls.push("open"),
    );
  return { jobs, act, controller, caller, ticket, calls };
};
test("only a live installed file can address its exact ticket", async () => {
  const { jobs, act, calls } = fixture();
  for (const update of [
    { entrypoint: "preview" },
    { source: "dev" },
    { ref: "old" },
    { attachmentId: "att" },
    { projectId: "other" },
    { pluginId: "other" },
  ])
    assert.throws(() => jobScope(view, { ...target, ...update }, checkout));
  for (const update of [
    { writable: false },
    { ref: "old" },
    { resourceUri: "attachment://a" },
    { projectId: undefined },
  ])
    assert.throws(() =>
      jobScope(
        {
          ...view,
          hostContext: {
            ...view.hostContext,
            file: { ...view.hostContext.file, ...update },
          },
        },
        target,
        checkout,
      ),
    );
  assert.throws(() =>
    jobScope({ ...view, hostViewId: "parent" }, target, checkout),
  );
  for (const key of [
    "pluginId",
    "releaseId",
    "workspace",
    "member",
    "projectId",
    "resourceUri",
    "kind",
    "fileSource",
  ]) {
    const changed = structuredClone(view),
      location = { ...target };
    if (key === "fileSource") location.fileSource = "remote";
    else if (key === "workspace" || key === "member")
      changed.hostContext[key].id = "other";
    else if (key === "pluginId") changed.pluginId = location.pluginId = "other";
    else if (key === "projectId")
      changed.hostContext.file.projectId = location.projectId = "other";
    else if (key === "releaseId") changed.releaseId = "other";
    else
      changed.hostContext.file[key] =
        key === "kind" ? "folder" : "ws-file://p/b";
    const other = jobScope(
      changed,
      location,
      location.fileSource === "local" ? checkout : undefined,
    );
    assert.deepEqual(snapshots(jobs, other), []);
    await assert.rejects(act("cancel", { scope: other }));
  }
  assert.deepEqual(calls, []);
});
test("snapshot excludes data, labels, invalid percentages and expired rows", () => {
  const { jobs, ticket, controller } = fixture();
  assert.deepEqual(snapshots(jobs, scope), [
    {
      name: "output",
      status: "running",
      task: "operation",
      progress: 0.25,
      id: "1",
    },
  ]);
  for (const value of [NaN, undefined, -1, 1.1]) {
    ticket.progress = value;
    assert.equal("progress" in snapshots(jobs, scope)[0], false);
  }
  controller.abort();
  assert.deepEqual(snapshots(jobs, scope), []);
});
test("fresh input, caller, ticket and state are required at dispatch", async () => {
  for (const action of ["cancel", "open", "save"]) {
    for (const reason of [
      "untrusted",
      "id",
      "abort",
      "revoke",
      "released",
      "denied",
      "disabled",
      "changed",
    ]) {
      const { act, ticket, jobs, controller, caller, calls } = fixture();
      if (action === "save") ticket.status = "ready";
      await assert.rejects(
        act(action, {
          trusted: reason !== "untrusted",
          id: reason === "id" ? "2" : "1",
          verify: async () => {
            if (reason === "abort") caller.abort();
            if (reason === "revoke") controller.abort();
            if (reason === "released") jobs.delete(ticket);
            if (reason === "denied") throw Error("denied");
            if (reason === "changed") ticket.scope = "other";
          },
          live: () => {
            if (reason === "disabled") throw Error("disabled");
          },
        }),
      );
      assert.ok(!calls.includes(action));
    }
    const { act, calls, ticket } = fixture();
    if (action === "save") ticket.status = "ready";
    await act(action);
    assert.deepEqual(calls, ["grant", action]);
  }
  const { act, ticket } = fixture();
  await assert.rejects(act("save"));
  ticket.status = "ready";
  await assert.rejects(act("cancel"));
});

test("same document and project on another checkout cannot list or act on the job", async () => {
  const { jobs, act, caller, calls } = fixture();
  const documentUri = view.hostContext.file.resourceUri;
  let current = checkout;
  const local = async (name, params) => {
    assert.equal(name, "local.plugin.jobSource");
    assert.equal(params.uri, documentUri);
    assert.equal(params.rootUri, documentUri);
    return { checkout: current };
  };
  const bind = () =>
    jobBinding(view, target, caller.signal, local, { documentUri });
  const pinned = await bind();
  assert.equal(pinned.scope, scope);
  current = "b".repeat(64);
  const next = await bind();
  assert.notEqual(pinned.scope, next.scope);
  assert.deepEqual(
    await verifiedSnapshots(jobs, next.scope, async () => {}, caller.signal),
    [],
  );
  for (const action of ["open", "save", "cancel"])
    await assert.rejects(act(action, { scope: next.scope }));
  assert.deepEqual(calls, []);
  await assert.rejects(
    jobBinding(view, target, caller.signal, local, { lease: pinned }),
  );
  current = checkout;
  assert.deepEqual(
    await jobBinding(view, target, caller.signal, local, { lease: pinned }),
    pinned,
  );
  for (const invalid of ["", undefined, "main", "/folder/path", null, 12]) {
    current = invalid;
    await assert.rejects(bind());
  }
  await assert.rejects(
    jobBinding(view, target, caller.signal, local, { documentUri: undefined }),
  );
  await assert.rejects(
    jobBinding(
      view,
      target,
      caller.signal,
      async () => {
        throw Error("private/root");
      },
      { documentUri },
    ),
    (e) => !e.message.includes("private/root"),
  );
  assert.throws(() => jobScope(view, target));
});
test("reads recheck the original lease and caller, and exclude tickets added during the check", async () => {
  const { jobs, ticket, caller } = fixture();
  const denied = async () => {
    throw Error("changed");
  };
  await assert.rejects(verifiedSnapshots(jobs, scope, denied, caller.signal));
  ticket.verify = denied;
  await assert.rejects(
    verifiedSnapshots(jobs, scope, async () => {}, caller.signal),
  );
  ticket.verify = async () => {};
  const rows = await verifiedSnapshots(
    jobs,
    scope,
    async () => {
      jobs.add({ ...ticket, id: "later", verify: denied });
    },
    caller.signal,
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    ["1"],
  );
  assert.ok(!JSON.stringify(rows).includes(checkout));
});
