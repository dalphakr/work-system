import assert from "node:assert/strict";

export async function exerciseGlobalStatus({
  call,
  owner,
  member,
  source,
  projectId,
  use,
}) {
  const input = { projectId, path: "plugins/crm" };
  const menu = [{ title: "Browse", path: "/browse", icon: null }];
  const install = () =>
    call(owner, "plugin.add", {
      ...input,
      runOn: "server",
      env: { CRM_TOKEN: "fixture-only" },
    });
  const inspect = () => call(owner, "plugin.inspect", input);
  const menuError = {
    code: "invalid_plugin",
    message: "menu: A Global entrypoint is required.",
  };
  function useServer(version, withMenu, withHome) {
    const candidate = source(projectId, version);
    const manifest = candidate.files.find((f) => f.path === "plugin.json");
    const pkg = JSON.parse(manifest.bytes);
    pkg.name = "crm-global-check";
    if (withMenu) pkg.extensions["work-system"].menu = menu;
    manifest.bytes = Buffer.from(JSON.stringify(pkg));
    if (!withHome) {
      const mcp = candidate.files.find((f) => f.path === "server.mjs");
      mcp.bytes = Buffer.from(
        mcp.bytes.toString().replace('{type:"global"},{type:"thread"},', ""),
      );
    }
    use(candidate);
  }
  useServer("1", true, false);
  assert.equal((await inspect()).globalStatus, "unverified");
  await assert.rejects(install(), menuError);
  assert.equal((await call(member, "plugin.list", {})).plugins.length, 0);

  useServer("2", false, false);
  assert.equal((await inspect()).globalStatus, "unverified");
  const row = await install();
  const details = () => call(member, "plugin.get", { pluginId: row.id });
  assert.equal(row.globalStatus, "absent");
  assert.deepEqual(
    row.entrypoints.map((e) => e.type),
    ["file"],
  );
  assert.equal((await details()).globalStatus, "absent");

  useServer("3", true, false);
  const stage = () =>
    call(owner, "plugin.checkForUpdates", { pluginId: row.id });
  await assert.rejects(stage(), menuError);
  const prior = await details();
  assert.equal(prior.latestReleaseId, row.activeReleaseId);
  assert.equal(prior.releases.length, 1);
  useServer("4", true, true);
  const candidate = await stage();
  assert.equal((await details()).globalStatus, "absent");
  await call(owner, "plugin.setActiveRelease", {
    pluginId: row.id,
    releaseId: candidate.releaseId,
  });
  assert.equal((await details()).globalStatus, "present");
  await call(owner, "plugin.remove", { pluginId: row.id });

  const screen = source(projectId, "5");
  const ext = {
    fileTypes: [{ kind: "file", name: "Notes", extension: "notes" }],
    screens: [{ type: "file", extensions: ["notes"], resource: "notes.html" }],
  };
  screen.files = [
    {
      path: "plugin.json",
      bytes: Buffer.from(
        JSON.stringify({
          name: "notes-only",
          version: "1",
          extensions: { "work-system": ext },
        }),
      ),
    },
    { path: "notes.html", bytes: Buffer.from("<p>Notes</p>") },
  ];
  use(screen);
  assert.equal((await inspect()).globalStatus, "absent");
  const notes = await call(owner, "plugin.add", input);
  assert.equal(notes.globalStatus, "absent");
  assert.equal(
    (await call(member, "plugin.get", { pluginId: notes.id })).globalStatus,
    "absent",
  );
  await call(owner, "plugin.remove", { pluginId: notes.id });
}
