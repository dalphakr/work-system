import { once } from "node:events";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Use the Swift test host on macOS.");

// Drop the workspace session and trigger WebKit's connectivity events too.
// The document must retain its device loopback to use the real Swift disk.
async function relay(page: Page, origin: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Use a loopback fixture.");
  let online = true;
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    if (!online) return socket.destroy();
    const peer = createConnection(Number(new URL(origin).port), "127.0.0.1");
    open.add(socket);
    const close = () => {
      socket.destroy();
      peer.destroy();
      open.delete(socket);
    };
    peer.on("error", close).on("close", close);
    socket.on("error", close).on("close", close);
    socket.pipe(peer).pipe(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing workspace port.");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    async set(value: boolean) {
      online = value;
      if (!online) for (const socket of open) socket.destroy();
      await page.evaluate((connected) => {
        if (connected) Reflect.deleteProperty(navigator, "onLine");
        else
          Object.defineProperty(navigator, "onLine", {
            value: false,
            configurable: true,
          });
        window.dispatchEvent(new Event(connected ? "online" : "offline"));
      }, value);
    },
    async close() {
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("Files confirms the reviewed bytes only and never queues an offline rename", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  const workspace = await relay(page, scenario.origin);
  const root = join(host.work, "Documents", "fixture");
  const path = "README.md";
  const file = join(root, path);
  const read = () => readFile(file, "utf8");
  const row = (name: string) =>
    page
      .locator(`[data-slot="file-tree"] [data-tree-path="${name}"]:visible`)
      .first();
  const menu = async (action: string, target = path) => {
    await row(target)
      .getByRole("button", { name: `Actions for ${target}`, exact: true })
      .tap();
    await page.getByRole("menuitem", { name: action, exact: true }).tap();
  };
  const dialog = page.getByRole("alertdialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const warning = "The working copy changed. Refresh and try again.";
  const rename = page.getByRole("textbox", {
    name: "Rename README.md",
    exact: true,
  });
  const diskMoves: string[] = [];
  let posts = 0;
  page.setDefaultTimeout(11000);
  page.on("request", (request) => {
    const route = new URL(request.url()).pathname;
    if (route === "/__ipad/disk") {
      const op = request.postDataJSON();
      if (op.op === "rename" && op.path === "/repo/README.md")
        diskMoves.push(op.to);
    }
    if (
      route === "/__ipad/git" &&
      request.postDataJSON().service === "git-receive-pack"
    )
      posts++;
  });
  try {
    await connect(page, { ...scenario, origin: workspace.origin });
    const asset = (
      await readdir(new URL("../dist/assets/", import.meta.url))
    ).find((name) => /^dispatch-.*\.js$/.test(name));
    if (!asset) throw Error("Missing iPad dispatch bundle.");
    await page.evaluate(
      async ({ asset, input }) => {
        const api = await import(`/assets/${asset}`);
        await api.tabletCommand("local.connectFolder", input);
      },
      {
        asset,
        input: {
          projectId: scenario.projectId,
          expectedMemberId: scenario.memberId,
          method: "clone",
          grantId: "picker",
        },
      },
    );
    const initial = await read();
    await writeFile(file, "Review A\n");
    const open = page.getByRole("button", {
      name: "Project Files",
      exact: true,
    });
    await open.tap();
    await expect(row(path)).toHaveAttribute("aria-description", "modified", {
      timeout: 17000,
    });
    for (const next of ["A longer edit from Files\n", "Review B\n"]) {
      if (next === "Review B\n") await writeFile(file, "Review A\n");
      await menu("Discard changes…");
      await expect(button("Discard")).toBeEnabled();
      await writeFile(file, next);
      await button("Discard").tap();
      await expect(dialog).toContainText(warning);
      await expect(button("Discard")).toBeDisabled();
      expect(await read()).toBe(next);
      await button("Cancel").tap();
    }
    console.log(
      "Discard refused both a longer and an equal-length edit on main, preserved the new bytes and required a new confirmation.",
    );
    await menu("Discard changes…");
    await expect(button("Discard")).toBeEnabled();
    await button("Discard").tap();
    await expect.poll(read).toBe(initial);
    await expect(dialog).toHaveCount(0);
    await menu("Delete…", "reports");
    await expect(button("Delete")).toBeEnabled();
    const notes = join(root, "reports", "Release notes.md");
    await writeFile(notes, "Changed after the folder was reviewed.");
    await button("Delete").tap();
    await expect(dialog).toContainText(warning);
    expect(await readFile(notes, "utf8")).toBe(
      "Changed after the folder was reviewed.",
    );
    await button("Cancel").tap();
    console.log(
      "Reconfirmed discard restored HEAD. A changed child blocked folder deletion.",
    );
    await menu("Delete…");
    await expect(button("Delete")).toBeEnabled();
    await writeFile(file, "Updated on disk\n");
    await button("Delete").tap();
    await expect(dialog).toContainText(warning);
    expect(await read()).toBe("Updated on disk\n");
    await button("Cancel").tap();
    await row(path).dragTo(row("reports"));
    const move = page.getByRole("dialog", { name: "Move item?" });
    await expect(move).toBeVisible();
    await writeFile(file, "Another edit before move\n");
    await move.getByRole("button", { name: "Move", exact: true }).tap();
    await expect(
      page.getByText(warning, { exact: true }).first(),
    ).toBeVisible();
    expect(await read()).toBe("Another edit before move\n");
    expect((await readdir(join(root, "reports"))).includes(path)).toBe(false);
    console.log("Stale move left both the source and destination intact.");
    // Leave the project before the reload. An already restored Files sidebar
    // would have populated the project and tree queries before the offline event.
    await page.locator('button[data-app-id="home"]:visible').first().tap();
    await expect(row(path)).toHaveCount(0);
    await expect(
      page
        .locator('[data-slot="menu-list"]')
        .getByText("discussion", { exact: true })
        .first(),
    ).toBeVisible();
    await workspace.set(false);
    await page.goto(`${host.origin}/?cold-files`);
    await expect(open).toBeVisible({ timeout: 16000 });
    await workspace.set(false);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(row(path)).toHaveCount(0);
    const access = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/commands/projects.get" && r.ok(),
    );
    await open.tap();
    await access;
    await expect(row(path)).toHaveAttribute("aria-description", "modified");
    console.log(
      "A fresh offline Files query used the cached project access and read the actual changed checkout.",
    );
    await menu("Rename");
    await rename.fill("old-intent.md");
    await writeFile(file, "Updated offline\n");
    await rename.press("Enter");
    await expect(row(path)).toContainText(warning);
    await expect(rename).toHaveValue("old-intent.md");
    expect(await read()).toBe("Updated offline\n");
    expect(diskMoves).toEqual([]);
    await rename.press("Escape");
    await menu("Rename");
    await rename.fill("reviewed.md");
    await rename.press("Enter");
    await expect(row("reviewed.md")).toBeVisible();
    expect(await readFile(join(root, "reviewed.md"), "utf8")).toBe(
      "Updated offline\n",
    );
    expect(diskMoves).toEqual(["/repo/reviewed.md"]);
    console.log(
      "Offline event plus a severed relay rejected the stale rename immediately. A new rename completed offline.",
    );
    await workspace.set(true);
    await expect(row("reviewed.md")).toBeVisible();
    // The edited rename is a deletion and an addition. Restore the original
    // in its own right so both paths exist across the next online event.
    await menu("Restore file");
    await expect
      .poll(async () => (await readdir(root)).includes(path))
      .toBe(true);
    expect(await read()).toBe(initial);
    expect(await readFile(join(root, "reviewed.md"), "utf8")).toBe(
      "Updated offline\n",
    );
    await workspace.set(true);
    await menu("Delete…");
    await expect(button("Delete")).toBeEnabled();
    await button("Cancel").tap();
    expect(diskMoves).toEqual(["/repo/reviewed.md"]);
    expect(posts).toBe(0);
    expect(await read()).toBe(initial);
    expect(await readFile(join(root, "reviewed.md"), "utf8")).toBe(
      "Updated offline\n",
    );
    console.log(
      "Two online events did not replay either intent. No publication requests.",
    );
  } finally {
    await host.close();
    await workspace.close();
  }
});
