import { once } from "node:events";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { expect, type Page, type Request } from "@playwright/test";
import { managementCommands } from "@work-system/protocol/projects";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";
import { coldMonaco } from "./monaco";

test.skip(
  !process.env.PAD_TEST_HOST || !process.env.WORK_SYSTEM_REFERENCE_PACKAGES,
  "Use the Swift test host with bundled editors.",
);

// Disconnect only the fixture's workspace socket. The renderer can still
// call the real on-device Swift host, cache and working copy.
async function connection(origin: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected a disposable workspace.");
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    const peer = createConnection(Number(new URL(origin).port), "127.0.0.1");
    sockets.add(socket);
    const stop = () => {
      sockets.delete(socket);
      socket.destroy();
      peer.destroy();
    };
    socket.on("close", stop).on("error", stop);
    peer.on("close", stop).on("error", stop);
    socket.pipe(peer).pipe(socket);
  });
  async function listen(port: number) {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
  }
  await listen(0);
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test address.");
  const offline = async () => {
    if (!server.listening) return;
    const closed = once(server, "close");
    server.close();
    for (const socket of sockets) socket.destroy();
    await closed;
  };
  return {
    origin: `http://127.0.0.1:${address.port}`,
    offline,
    online: () => listen(address.port),
  };
}

async function linkProject(page: Page, projectId: string, peerId: string) {
  const asset = (
    await readdir(new URL("../dist/assets/", import.meta.url))
  ).find((v) => /^dispatch-.*\.js$/.test(v));
  if (!asset) throw Error("Missing iPad command bundle.");
  await page.evaluate(
    async ({ asset, projectId, peerId }) => {
      const api = await import(`/assets/${asset}`);
      await api.tabletCommand("local.connectFolder", {
        projectId,
        expectedMemberId: peerId,
        method: "clone",
        grantId: "picker",
      });
    },
    { asset, projectId, peerId },
  );
}

test("downloaded Markdown edits local files disconnected, reconnects without publishing and stops after removal", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const { projectId, peerId, owner } = scenario;
  await owner(managementCommands.update.name, {
    projectId,
    visibility: "private",
  });
  const link = await connection(scenario.origin);
  const host = await tablet(page, projectFlow.repository.bare).catch(
    async (e) => {
      await link.offline();
      throw e;
    },
  );
  const root = join(host.work, "Documents", "fixture");
  const path = "README.md";
  const notes = "reports/Release notes.md";
  const file = (name: string) => readFile(join(root, name), "utf8");
  const guest = page
    .frameLocator("iframe:visible")
    .last()
    .frameLocator('iframe[title="Plugin content"]');
  const doc = guest.locator(".ProseMirror[contenteditable=true]");
  const row = (name: string) =>
    page.locator(`[data-slot="file-tree"] [data-tree-path="${name}"]:visible`);
  const edit = async (fragment: string, value: string, name: string) => {
    const paragraph = doc.getByText(fragment, { exact: false }).first();
    await expect(paragraph).toBeVisible({ timeout: 14000 });
    await paragraph.tap();
    await expect(doc).toBeFocused();
    await page.keyboard.insertText(value);
    await expect(doc).toContainText(value);
    await page.keyboard.press("Meta+s");
    await expect.poll(() => file(name), { timeout: 12000 }).toContain(value);
  };
  const appErrors: string[] = [];
  const pluginCalls = new Map<string, number>();
  const leaked: string[] = [];
  const failures = new Set<string>();
  let publications = 0;
  let renewed = false;
  const deviceIO = new Set<Request>();
  let lastDeviceIO = 0;
  const settled = () =>
    expect
      .poll(() => deviceIO.size === 0 && Date.now() - lastDeviceIO >= 400, {
        timeout: 9000,
        intervals: [100, 150, 200],
      })
      .toBe(true);
  let phase = "opening";
  page.on("pageerror", (e) => {
    appErrors.push(`${phase}: ${e.message.slice(0, 160)}`);
    console.log("Page error during", phase, e.message.slice(0, 160));
  });
  page.on("requestfinished", (r) => {
    if (deviceIO.delete(r)) lastDeviceIO = Date.now();
  });
  page.on("requestfailed", (r) => {
    if (deviceIO.delete(r))
      console.log(
        "Interrupted",
        phase,
        new URL(r.url()).pathname,
        r.failure()?.errorText,
      );
  });
  page.on("request", (request) => {
    const route = new URL(request.url()).pathname;
    if (
      route === "/__ipad/disk" ||
      route === "/__ipad/checkout" ||
      route.startsWith("/api/commands/plugin.")
    ) {
      deviceIO.add(request);
      lastDeviceIO = Date.now();
    }
    if (
      route === "/__ipad/git" &&
      request.postDataJSON().service === "git-receive-pack"
    )
      publications++;
    if (!route.startsWith("/api/commands/plugin.")) return;
    if (request.postData()?.includes("ipad-editor:")) leaked.push(route);
  });
  page.on("response", (r) => {
    const name = new URL(r.url()).pathname.split("/").at(-1);
    if (name?.startsWith("plugin.") || name === "checkout") {
      if (name === "plugin.open" && !r.ok())
        void r
          .json()
          .then((v) => failures.add(v.error?.code))
          .catch(() => {});
      const key = `${name} ${r.status()}`;
      pluginCalls.set(key, (pluginCalls.get(key) ?? 0) + 1);
      if (
        name === "plugin.open" &&
        r.ok() &&
        pluginCalls.has("plugin.open 503")
      )
        renewed = true;
    }
  });
  try {
    page.setDefaultTimeout(9000);
    await connect(page, {
      origin: link.origin,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    await linkProject(page, projectId, peerId);
    await page
      .getByRole("button", { name: "Project Files", exact: true })
      .tap();
    await row(path).tap();
    await expect(doc).toContainText("Northwind", { timeout: 15000 });
    await link.offline();
    phase = "existing file";
    await edit("Northwind", "Offline edit A", path);
    console.log("Existing editor saved while disconnected.");
    // The conditional rename precedes the editor ACK, status refresh and
    // repository event. Wait for those requests before tearing down WebKit.
    await settled();
    phase = "offline reload";
    await page.evaluate(() => {
      sessionStorage.clear();
      localStorage.clear();
    });
    await page.goto(`${host.origin}/?cold-editor`);
    const projectFiles = page.getByRole("button", {
      name: "Project Files",
      exact: true,
    });
    await expect(projectFiles).toBeVisible({ timeout: 16000 });
    if (!(await row(path).isVisible())) await projectFiles.tap();
    if (!(await row(notes).isVisible())) await row("reports").tap();
    phase = "offline reopen";
    await row(notes).tap();
    await edit("Revised the campaign", "Offline edit B", notes);
    console.log(
      "IndexedDB editor opened and saved a different file after an offline WebKit page reload.",
    );
    expect(failures.has("offline_editor")).toBe(true);
    await settled();
    phase = "reconnect";
    await link.online();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => renewed, { timeout: 18000 }).toBe(true);
    // A successful open precedes viewStatus. The clean iframe can be
    // replaced while permission checks are pending.
    await settled();
    await expect(doc).toContainText("Offline edit B", { timeout: 12000 });
    await edit("Added regional", "Reconnected edit", notes);
    await settled();
    const retained = await file(notes);
    expect(retained).toContain("Offline edit B");
    expect(publications).toEqual(0);
    console.log(
      "Revalidated the editor with a fresh server grant. No publication.",
    );
    phase = "permission change";
    await owner(managementCommands.changeMember.name, {
      projectId,
      userId: peerId,
      role: null,
    });
    await page.evaluate(() =>
      window.dispatchEvent(new Event("work-system:plugin-access-changed")),
    );
    await expect
      .poll(
        () =>
          pluginCalls.has("checkout 404") || pluginCalls.has("checkout 403"),
        { timeout: 10000 },
      )
      .toBe(true);
    await expect(doc).toHaveCount(0, { timeout: 14000 });
    phase = "after revocation";
    await link.offline();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("work-system:plugin-access-changed")),
    );
    await expect(doc).toHaveCount(0);
    expect(await file(notes)).toEqual(retained);
    expect(leaked).toEqual([]);
    expect(appErrors).toEqual([]);
    console.log("Revocation closed the editor and retained local bytes.");
  } finally {
    console.log(
      "Routes",
      Object.fromEntries(pluginCalls),
      "open responses",
      [...failures],
      "errors",
      appErrors,
      "local IDs forwarded",
      leaked,
    );
    await page.close().catch(() => {});
    await host.close();
    await link.offline();
  }
});

test("a downloaded Text Editor reopens offline, saves a Unicode edit, and a PDF reads from the same working copy", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const link = await connection(scenario.origin);
  const host = await tablet(page, projectFlow.repository.bare).catch(
    async (e) => {
      await link.offline();
      throw e;
    },
  );
  const file = join(host.work, "Documents", "fixture", "src/stats.ts");
  const open = async (path: string) =>
    page
      .locator(`[data-slot="file-tree"] [data-tree-path="${path}"]:visible`)
      .tap();
  const guest = page
    .frameLocator("iframe:visible")
    .last()
    .frameLocator('iframe[title="Plugin content"]');
  const first = guest.locator(".monaco-editor .view-line").first();
  const paper = guest.locator(".pdf-paper").first();
  const ready = async (name: string, content: typeof first) => {
    await expect(
      page
        .locator('[data-slot="tab-header"]:visible')
        .getByRole("button", { name, exact: true }),
    ).toBeVisible({ timeout: 14000 });
    await expect(
      page.locator('[data-slot="plugin-view"]:visible'),
    ).toHaveAttribute("data-state", "ready", { timeout: 14000 });
    // Tapping another preview replaces both frames during navigation.
    await expect
      .poll(() => content.isVisible().catch(() => false), { timeout: 14000 })
      .toBe(true);
  };
  const errors: string[] = [];
  const used = new Set<string>();
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  page.on("response", (r) => {
    const name = new URL(r.url()).pathname.split("/").at(-1);
    if (name === "plugin.open" && r.status() === 503) {
      const editor = r.request().postDataJSON().cachedEditor?.uri;
      void r
        .json()
        .then((v) => {
          if (v.error?.code === "offline_editor" && editor) used.add(editor);
        })
        .catch(() => {});
    }
  });
  try {
    page.setDefaultTimeout(12000);
    await connect(page, { ...scenario, origin: link.origin });
    await linkProject(page, scenario.projectId, scenario.memberId);
    await page
      .getByRole("button", { name: "Project Files", exact: true })
      .tap();
    await open("src");
    await open("src/stats.ts");
    await coldMonaco(page);
    console.log("Opened Text Editor online.");
    await open("assets");
    await open("assets/Campaign.pdf");
    await ready("Campaign.pdf", paper);
    console.log("Opened PDF online.");
    await link.offline();
    await open("src/stats.ts");
    await ready("stats.ts", first);
    await first.tap();
    await page.keyboard.insertText("/* 서울 예산 */");
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 13000 })
      .toContain("서울 예산");
    await open("assets/Campaign.pdf");
    await ready("Campaign.pdf", paper);
    // Both the desktop package and the tablet package render PDF pages.
    // The wide desktop package puts page commands in its host menu.
    const secondPage = guest.locator('[data-pdf-page="2"]');
    await secondPage.scrollIntoViewIfNeeded();
    await expect(
      secondPage.locator('canvas[aria-label="Page 2"]'),
    ).toBeVisible();
    await expect(secondPage).toContainText("Revenue by region");
    expect(used.has("ui://text-editor/file.html")).toBe(true);
    expect(used.has("ui://pdf/file.html")).toBe(true);
    expect(errors).toEqual([]);
    console.log(
      "Offline Monaco saved Korean text and the PDF viewer rendered its local file.",
    );
  } finally {
    console.log("Offline editor proofs", [...used], "errors", errors);
    await page.close().catch(() => {});
    await host.close();
    await link.offline();
  }
});

test("a cold Media view uses native ranges offline and renews its ticket on reconnect", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const link = await connection(scenario.origin);
  const host = await tablet(page, projectFlow.repository.bare).catch(
    async (e) => {
      await link.offline();
      throw e;
    },
  );
  const row = (path: string) =>
    page.locator(`[data-slot="file-tree"] [data-tree-path="${path}"]:visible`);
  const guest = page
    .frameLocator("iframe:visible")
    .last()
    .frameLocator('iframe[title="Plugin content"]');
  const image = guest.locator("button.image img");
  const projectFiles = page.getByRole("button", {
    name: "Project Files",
    exact: true,
  });
  const mediaPath = "assets/서울 #1.png";
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const errors: string[] = [];
  let leaked = false;
  let renewed = false;
  let offline = false;
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  page.on("request", (r) => {
    if (
      new URL(r.url()).pathname.startsWith("/api/commands/") &&
      r.postData()?.includes("ipad-editor:")
    )
      leaked = true;
  });
  page.on("response", (r) => {
    const path = new URL(r.url()).pathname;
    if (path === "/__ipad/media/offline" || path === "/__ipad/media")
      console.log("Native media issue", path, r.status());
    if (offline && r.ok() && path.endsWith("/plugin.open")) renewed = true;
  });
  const issued = (local: boolean) =>
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname ===
        (local ? "/__ipad/media/offline" : "/__ipad/media"),
      { timeout: 21000 },
    );
  const probe = async (url: string) =>
    page.evaluate(async (url) => {
      const info = await fetch(url, { method: "HEAD", cache: "no-store" });
      const range = await fetch(url, {
        headers: { Range: "bytes=0-7" },
        cache: "no-store",
      });
      return {
        head: info.status,
        range: range.status,
        length: info.headers.get("content-length"),
        content: range.headers.get("content-range"),
        bytes: [...new Uint8Array(await range.arrayBuffer())].slice(0, 8),
      };
    }, url);
  try {
    page.setDefaultTimeout(15000);
    await connect(page, { ...scenario, origin: link.origin });
    await linkProject(page, scenario.projectId, scenario.memberId);
    await writeFile(join(host.work, "Documents", "fixture", mediaPath), png, {
      flag: "wx",
    });
    await projectFiles.tap();
    await row("assets").tap();
    await row("assets/Cover.svg").tap();
    await expect(image).toHaveJSProperty("naturalWidth", 520, {
      timeout: 15000,
    });
    await link.offline();
    const [renewal] = await Promise.all([
      issued(true),
      page.evaluate(() => window.dispatchEvent(new Event("offline"))),
    ]);
    expect(renewal.status()).toBe(200);
    expect(renewal.request().postDataJSON().viewId).toMatch(
      /^ipad-editor:[a-f0-9-]{36}$/,
    );
    await expect(image).toHaveJSProperty("naturalWidth", 520);
    console.log(
      "An online SVG view renewed under a separate offline ticket identity.",
    );
    // The outgoing shell saves its layout on pagehide. Clear storage on
    // arrival so restoring Cover.svg cannot auto-expand assets during a tap.
    await page.addInitScript(() => {
      if (window !== window.top || location.search !== "?cold-media") return;
      sessionStorage.clear();
      localStorage.clear();
    });
    await page.goto(`${host.origin}/?cold-media`);
    await expect(projectFiles).toBeVisible({ timeout: 16000 });
    await projectFiles.tap();
    await expect(row("assets")).toHaveAttribute("aria-expanded", "false", {
      timeout: 15000,
    });
    await row("assets").tap();
    await expect(row(mediaPath)).toBeVisible({ timeout: 15000 });
    const [ticket] = await Promise.all([issued(true), row(mediaPath).tap()]);
    expect(ticket.status()).toBe(200);
    const fields = ticket.request().postDataJSON();
    expect(Object.keys(fields).sort()).toEqual([
      "cachedEditor",
      "lease",
      "path",
      "pluginId",
      "uri",
      "viewId",
    ]);
    expect(fields.viewId).toMatch(/^ipad-editor:[a-f0-9-]{36}$/);
    expect(fields.path).toBe(mediaPath);
    expect(
      fields.uri.endsWith(`/assets/${encodeURIComponent("서울 #1.png")}`),
    ).toBe(true);
    const url = (await ticket.json()).value.url;
    await expect(image).toBeVisible({ timeout: 15000 });
    expect(await probe(url)).toEqual({
      head: 200,
      range: 206,
      length: String(png.length),
      content: `bytes 0-7/${png.length}`,
      bytes: [...png.subarray(0, 8)],
    });
    await expect(image).toHaveJSProperty("naturalWidth", 1, { timeout: 10000 });
    console.log(
      "The cold viewer decoded the working PNG. HEAD and byte range matched the file.",
    );
    offline = true;
    const live = issued(false);
    await link.online();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const next = await live;
    expect(next.status()).toBe(200);
    expect(renewed).toBe(true);
    expect(
      next.request().postDataJSON().viewId.startsWith("ipad-editor:"),
    ).toBe(false);
    const liveUrl = (await next.json()).value.url;
    expect((await probe(liveUrl)).range).toBe(206);
    const retired = await probe(url);
    expect([403, 404]).toContain(retired.head);
    expect([403, 404]).toContain(retired.range);
    console.log(
      "Fresh server grant restored the image and its ranges. The old ticket was refused.",
    );
    await link.offline();
    const [wave] = await Promise.all([
      issued(true),
      row("assets/Outline.wav").tap(),
    ]);
    expect(wave.status()).toBe(200);
    const audioUrl = (await wave.json()).value.url;
    const header = await probe(audioUrl);
    expect(header.range).toBe(206);
    expect(header.bytes.slice(0, 4)).toEqual([82, 73, 70, 70]);
    const audio = page.locator(
      'audio[data-slot="plugin-media-player"][aria-label="Outline.wav"]',
    );
    await expect(audio).toHaveJSProperty("duration", 2, { timeout: 10000 });
    await audio.evaluate(async (player) => {
      await (player as HTMLAudioElement).play();
    });
    await expect
      .poll(() =>
        audio.evaluate((player) => (player as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0);
    await audio.evaluate((player) => (player as HTMLAudioElement).pause());
    expect(leaked).toBe(false);
    expect(errors).toEqual([]);
    console.log(
      "After another disconnection, the Media player played the two-second WAV from the working copy.",
    );
  } finally {
    console.log("Media errors", errors, "local ID forwarded", leaked);
    await page.close().catch(() => {});
    await host.close();
    await link.offline();
  }
});
