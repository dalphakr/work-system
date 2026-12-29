import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { expect } from "@playwright/test";
import {
  fileCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST,
  "Build the Swift iPad test host on macOS.",
);

// WebKit still needs the device loopback. Cut only the Swift session's
// workspace traffic, including established HTTP and event connections.
async function workspaceLink(origin: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Use an isolated loopback workspace.");
  const port = Number(new URL(origin).port);
  const sockets = new Set<Socket>();
  let online = true;
  const server = createServer((client) => {
    if (!online) {
      client.destroy();
      return;
    }
    const upstream = createConnection(port, "127.0.0.1");
    const drop = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
    };
    sockets.add(client);
    client.on("error", drop).on("close", drop);
    upstream.on("error", drop).on("close", drop);
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("No workspace port.");
  function disconnect() {
    online = false;
    for (const socket of sockets) socket.destroy();
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    disconnect,
    reconnect() {
      online = true;
    },
    async close() {
      disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("a linked iPad reopens offline, commits a file and pushes it before membership is revoked", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const { owner, projectId, peerId, peerEmail, peerPassword } = scenario;
  const { repository } = projectFlow;
  const path = "README.md";
  const branch = "main";
  const asset = (
    await readdir(new URL("../dist/assets/", import.meta.url))
  ).find((name) => /^dispatch-.*\.js$/.test(name));
  if (!asset) throw Error("Missing iPad command bundle.");
  async function local<T = unknown>(
    name: string,
    data: object = {},
  ): Promise<T> {
    return page.evaluate(
      async ({ name, input, asset }) => {
        const api = await import(`/assets/${asset}`);
        try {
          return await api.tabletCommand(name, input);
        } catch (error) {
          if (error instanceof Error && "code" in error)
            throw Error(`${name} ${error.code} ${error.message}`);
          throw error;
        }
      },
      { name, input: { projectId, expectedMemberId: peerId, ...data }, asset },
    );
  }
  const peerRead = async () =>
    fileCommands.read.output.parse(
      await owner(fileCommands.read.name, { projectId, path }),
    ).content;
  const read = () =>
    local<{ content: string; revision: string; source: string }>(
      "local.files.read",
      { path, branch },
    );
  page.on("response", (response) => {
    const route = new URL(response.url()).pathname;
    if (
      route === "/api/commands/server.getInfo" ||
      (!response.ok() &&
        ["/__ipad/git", "/__ipad/checkout", "/api/commands/me.get"].includes(
          route,
        ))
    )
      console.log(route, response.status());
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("offline") !== "1") return;
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    addEventListener(
      "DOMContentLoaded",
      () => window.dispatchEvent(new Event("offline")),
      { once: true },
    );
  });
  const reopen = async () => {
    await page.evaluate(() => {
      sessionStorage.clear();
      localStorage.clear();
      sessionStorage.setItem("offline", "1");
    });
    expect((await page.reload())?.status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "Account menu" }).first(),
    ).toBeVisible({ timeout: 12000 });
  };

  await owner(projects.update.name, { projectId, visibility: "private" });
  const base = await repository.ref(branch);
  const link = await workspaceLink(scenario.origin);
  const host = await tablet(page, repository.bare).catch(async (error) => {
    await link.close();
    throw error;
  });
  try {
    await connect(page, {
      origin: link.origin,
      email: peerEmail,
      password: peerPassword,
    });
    await local("local.connectFolder", { method: "clone", grantId: "picker" });
    const file = join(host.work, "Documents", "fixture", path);
    const original = await readFile(file, "utf8");
    expect(original).toContain("# June campaign");
    expect((await read()).content).toBe(original);
    console.log("Linked the private project at", base);

    link.disconnect();
    await reopen();
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    // This route uses a new query key, so a successful read cannot come from
    // a mounted observer. The native host still has the authorized checkout.
    await page
      .locator('button[data-app-id="project-files"]:visible')
      .first()
      .click();
    await page
      .getByRole("navigation", { name: "Project actions" })
      .getByRole("button", { name: "Git", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Switch branch, main" }),
    ).toBeVisible();
    const { content, revision, source } = await read();
    expect(content).toBe(original);
    const next = content.replace("# June campaign", "# June campaign forecast");
    await local("local.files.write", {
      path,
      branch,
      content: next,
      revision,
      source,
    });
    expect(await readFile(file, "utf8")).toBe(next);
    const { diff } = await local<{ diff: string }>("local.getFileDiff", {
      path,
      branch,
    });
    expect(diff).toContain("-# June campaign\n+# June campaign forecast\n");
    const { sha } = await local<{ sha: string }>("local.commit", {
      branch,
      paths: [path],
      expectedHeadSha: base,
      message: "docs: revise the June campaign forecast",
    });
    expect(sha).not.toBe(base);
    const push = () => local("local.push", { branch, expectedHeadSha: sha });
    await expect(push()).rejects.toThrow(/push_failed/);
    expect(await repository.ref(branch)).toBe(base);
    expect(await peerRead()).toBe(original);
    console.log(
      "Offline diff and commit persisted locally. Remote unchanged.",
      sha,
    );

    await reopen();
    expect((await read()).content).toBe(next);
    const history = () => local("local.history", { expectedBranch: branch });
    expect(await history()).toMatchObject({
      headSha: sha,
      unpushed: 1,
      commits: expect.arrayContaining([
        expect.objectContaining({ sha, paths: [path], local: true }),
      ]),
    });
    link.reconnect();
    await page.evaluate(() => {
      sessionStorage.removeItem("offline");
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        value: true,
      });
      window.dispatchEvent(new Event("online"));
    });
    expect(await history()).toMatchObject({ headSha: sha, unpushed: 1 });
    expect(await repository.ref(branch)).toBe(base);
    await push();
    expect(await history()).toMatchObject({ headSha: sha, unpushed: 0 });
    expect(await repository.ref(branch)).toBe(sha);
    expect(await peerRead()).toBe(next);
    console.log("The owner read the pushed content on the same branch.", sha);

    await owner(projects.changeMember.name, {
      projectId,
      userId: peerId,
      role: null,
    });
    await expect(read()).rejects.toThrow(/not_found|forbidden/);
    link.disconnect();
    await reopen();
    await expect(read()).rejects.toThrow(
      /server_unreachable|not_found|forbidden/,
    );
    // The checkout stops at projects.get on denial. Its separate cached
    // access proof must also be gone when the workspace is unreachable.
    const proof = await page.evaluate(
      async ({ name, projectId }) => {
        const response = await fetch(`/api/commands/${name}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        });
        return response.status;
      },
      { name: fileCommands.verifyAccess.name, projectId },
    );
    expect([403, 404, 503]).toContain(proof);
    expect(await readFile(file, "utf8")).toBe(next);
    console.log(
      "Revoked project denied online and on offline reopen. Local file retained. Access proof HTTP",
      proof,
    );
  } finally {
    await link.close();
    await host.close();
  }
});
