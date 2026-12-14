import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  bundleHost,
  bundleLocal,
} from "../../apps/desktop/scripts/bundle-host.mjs";
import { context } from "../../apps/server/src/context.ts";
import { readIncluded } from "../../apps/server/src/modules/plugins/included.ts";
import { addRelease } from "../../apps/server/src/modules/plugins/releases.ts";
export async function command(origin, name, input, headers) {
  const response = await fetch(origin + "/api/commands/" + name, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(input),
  });
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(Error(name), {
      code: value.error.code,
      status: response.status,
    });
  return {
    value,
    cookie: response.headers
      .getSetCookie()
      .find((line) => line.includes("session_token="))
      ?.split(";", 1)[0],
  };
}

export async function desktop(t, dir, upstream, slot, home = join(dir, slot)) {
  await mkdir(home, { recursive: true });
  const child = spawn(
    process.execPath,
    [join(dir, "host.mjs"), upstream, slot],
    {
      env: {
        ...process.env,
        HOME: home,
        CFFIXED_USER_HOME: home,
        WORK_SYSTEM_LOCAL_DATA_DIR: join(home, "local"),
      },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const exit = once(child, "exit");
  t.after(async () => {
    child.stdin.end();
    await exit;
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const next = async () => {
    for (;;) {
      const line = await lines.next();
      assert.equal(line.done, false);
      const message = JSON.parse(line.value);
      if (!message.event) return message;
    }
  };
  const { origin, cookiePrefix } = await next();
  assert.ok(origin);
  const ipc = async (type, input) => {
    child.stdin.write(JSON.stringify({ type, ...input }) + "\n");
    const reply = await next();
    assert.ok(!reply.error, type);
    return reply.result;
  };
  return {
    origin,
    ipc,
    cookiePrefix,
    async login(name, input) {
      const { cookie, value } = await command(origin, name, {
        ...input,
        client: "desktop",
      });
      const record = await ipc("pendingRegistration", { cookie });
      assert.ok(record?.documentDeviceBound);
      assert.equal(record.memberId, value.member.id);
      await ipc("registrationStored", { record });
      return cookie;
    },
    async session(cookie, root, projectId, repository = "test/flow") {
      const connection = await ipc("discover", { cookie });
      const local = async (name, input) =>
        (
          await command(connection.baseUrl, name, input, {
            origin,
            authorization: "Bearer " + connection.token,
          })
        ).value;
      const grant = await ipc("folder", {
        cookie,
        path: root,
        accountId: connection.accountId,
      });
      await local("local.connectFolder", {
        projectId,
        repository,
        defaultBranch: "main",
        method: "existing",
        ...grant,
      });
      return {
        local,
        post: async (name, input) =>
          (await command(origin, name, input, { cookie })).value,
        memberId: connection.accountId,
      };
    },
  };
}

export async function prepareHost(dir, webDist) {
  if (process.env.WORK_SYSTEM_QA_HOST_BUNDLE) {
    await cp(process.env.WORK_SYSTEM_QA_HOST_BUNDLE, join(dir, "host.mjs"));
  } else await bundleHost(dir);
  await bundleLocal(dir);
  if (webDist) await cp(webDist, join(dir, "web"), { recursive: true });
  else {
    await mkdir(join(dir, "web"));
    await writeFile(join(dir, "web/index.html"), "<main>Workspace</main>");
  }
}
export async function builtinMarkdown({ db, rdb, a, invoke }) {
  const manifest = await readFile(
    new URL("../../plugins/markdown/plugin.json", import.meta.url),
  );
  const catalog = process.env.WORK_SYSTEM_REFERENCE_PACKAGES;
  const packages = () => invoke(a, "plugin.list", {});
  const markdown = (items) =>
    items.plugins.find((x) => x.builtIn && x.name === "markdown");
  if (!markdown(await packages())) {
    const source = catalog
      ? await readIncluded("markdown", catalog)
      : {
          projectId: null,
          path: "markdown",
          commitSha: "a".repeat(40),
          treeSha: "b".repeat(40),
          files: [
            { path: "plugin.json", bytes: manifest },
            ...["viewer", "preview", "global"].map((name) => ({
              path: name + ".html",
              bytes: Buffer.from("<p>Markdown</p>"),
            })),
          ],
        };
    await db.transaction((tx) =>
      addRelease(
        context(tx, { workspaceId: rdb, memberId: a.id, role: "owner" }),
        source,
        {},
        "markdown",
      ),
    );
  }
  const plugin = markdown(await packages());
  assert.equal(plugin.runOn, null);
  return plugin;
}
