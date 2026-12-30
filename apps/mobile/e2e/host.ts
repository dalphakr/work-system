import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext, Page } from "@playwright/test";
import { WebSocket } from "ws";

const root =
  process.env.MOBILE_CAPTURE_DIST ??
  fileURLToPath(new URL("../dist/", import.meta.url));
const site = "https://device.example.test";
const types: Record<string, string> = {
  ".png": "image/png",
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".wasm": "application/wasm",
};

type Request = {
  id: string;
  op: string;
  origin?: string;
  name?: string;
  path?: string;
  body?: Record<string, unknown>;
  memberId?: string;
  workspaceId?: string;
  noticeId?: string;
  view?: string;
  ids?: string[];
  previews?: boolean;
  sound?: boolean;
  requestPermission?: boolean;
  retry?: boolean;
  stream?: string;
  transfer?: string;
  after: number;
  text?: string;
  data?: string;
  offset?: number;
};
type Reply = { id: string; value?: unknown; error?: string };
type Host = typeof window & {
  workSystemReceive: (msg: string) => void;
  sendMessage: (payload: Request) => Promise<Reply>;
  WorkSystemMobile: { postMessage: (msg: string) => void };
};

/** Transport for browser regression tests only. All auth, reads, writes and events go to the disposable server. */
export async function browserHost(
  page: Page,
  client: APIRequestContext,
  url: string,
  push?: (request: Request) => unknown,
) {
  const commands: string[] = [],
    errors: string[] = [],
    exports: Buffer[] = [];
  let socket: WebSocket | undefined, registered: string | undefined;
  const transfers = new Map<string, Buffer>();
  const opening = new Map<string, string>();
  let holdReply = false;
  const mediaResponses: number[] = [];
  const events: string[] = [];
  const starts: number[] = [];
  const delays = new Set<ReturnType<typeof delayNext>>();
  // Freeze the first matching result after the server read. This keeps the
  // event stream live while we simulate a slow response arriving out of order.
  function delayNext(
    command: string,
    stage: "request" | "response" = "response",
  ) {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gate = {
      command,
      stage,
      wait,
      release,
      received: false,
      reject: false,
    };
    delays.add(gate);
    return gate;
  }
  async function crossGate(
    name: string | undefined,
    stage: "request" | "response",
  ) {
    const gate = [...delays].find(
      (d) => !d.received && d.command === name && d.stage === stage,
    );
    if (!gate) return;
    gate.received = true;
    await gate.wait;
    delays.delete(gate);
    if (gate.reject) throw Error("Connection interrupted.");
  }
  async function lifecycle(event: "pause" | "resume" | "pushChanged") {
    await page.evaluate(
      (name) =>
        (window as Host).workSystemReceive(JSON.stringify({ event: name })),
      event,
    );
  }
  let parts: Buffer[] = [];
  function cancel() {
    const old = socket;
    socket = undefined;
    old?.close();
  }
  async function request(p: Request): Promise<unknown> {
    if (p.op.startsWith("push")) {
      if (push) return push(p);
      if (p.op === "pushSync") return { state: "unavailable" };
      return p.op === "pushDelivered" ? [] : null;
    }
    if (p.op === "cancel") {
      opening.delete(p.id);
      return true;
    }
    if (p.op === "bind") {
      if (p.origin !== url) throw Error("Unexpected workspace");
      registered = url;
      return true;
    }
    if (p.op === "restore")
      return { platform: "android", origin: registered ?? null };
    if (p.op === "clear") {
      cancel();
      registered = undefined;
      opening.clear();
      transfers.clear();
      return true;
    }
    if (p.op === "stop") {
      cancel();
      return true;
    }
    if (p.op === "exportPart") {
      if (!p.offset) parts = [];
      parts.push(Buffer.from(p.data ?? "", "base64"));
      return true;
    }
    if (p.op === "export") {
      exports.push(Buffer.concat(parts));
      return true;
    }
    if (
      ![
        "command",
        "stream",
        "avatar",
        "mediaOpen",
        "mediaRead",
        "mediaClose",
      ].includes(p.op)
    )
      return true;
    if (p.origin !== registered || p.origin !== url)
      throw Error("Unregistered workspace");
    if (p.op === "mediaOpen" && p.transfer) {
      // Playwright buffers an entire response, even after the reader leaves.
      // Match the hosts' cancellation check before publishing the handle.
      opening.set(p.id, p.transfer);
      try {
        const response = await client.post(`${url}/api/project-media`, {
          data: p.body,
          headers: { Origin: url },
          maxRedirects: 0,
        });
        try {
          mediaResponses.push(response.status());
          if (response.status() === 204)
            return {
              status: 204,
              revision: response.headers()["x-work-system-revision"],
            };
          if (!response.ok())
            return {
              status: response.status(),
              body: await response.json().catch(() => null),
            };
          const data = await response.body();
          await crossGate(p.op, "response");
          if (opening.get(p.id) !== p.transfer)
            throw Error("Transfer cancelled");
          transfers.set(p.transfer, data);
          const meta = response.headers();
          return {
            status: response.status(),
            size: Number(meta["content-length"]),
            mime: meta["content-type"]?.split(";")[0],
            revision: meta["x-work-system-revision"],
          };
        } finally {
          await response.dispose();
        }
      } finally {
        opening.delete(p.id);
      }
    }
    if (p.op === "mediaRead" && p.transfer && p.offset !== undefined) {
      const data = transfers.get(p.transfer);
      if (!data) throw Error("Transfer cancelled");
      return {
        offset: p.offset,
        data: data.subarray(p.offset, p.offset + 192 * 1024).toString("base64"),
      };
    }
    if (p.op === "mediaClose" && p.transfer) {
      for (const [id, token] of opening) {
        if (token === p.transfer) opening.delete(id);
      }
      transfers.delete(p.transfer);
      return true;
    }
    if (p.op === "avatar") {
      const avatar = await client.get(url + p.path);
      if (!avatar.ok()) throw Error("Avatar unavailable");
      return `data:image/webp;base64,${(await avatar.body()).toString("base64")}`;
    }
    if (p.op === "stream") {
      cancel();
      starts.push(p.after);
      const { cookies } = await client.storageState();
      const token = cookies.map((v) => `${v.name}=${v.value}`).join("; ");
      const ws = new WebSocket(
        url.replace("http", "ws") +
          "/api/events?after=" +
          p.after +
          (p.after ? "" : "&from=latest"),
        { headers: { Origin: url, Cookie: token } },
      );
      socket = ws;
      const emit = (event: string, data?: unknown) => {
        if (ws === socket && !page.isClosed())
          void page
            .evaluate(
              (packet) =>
                (window as Host).workSystemReceive(JSON.stringify(packet)),
              { event, data, stream: p.stream },
            )
            .catch(() => {});
      };
      ws.on("message", (message) => {
        const data = JSON.parse(message.toString());
        if (socket === ws && typeof data?.type === "string")
          events.push(data.type);
        emit("push", data);
      });
      ws.on("open", () => emit("online"));
      ws.on("close", () => emit("offline"));
      ws.on("error", () => {});
      return true;
    }
    commands.push(p.name ?? "");
    await crossGate(p.name, "request");
    const response = await client.post(`${url}/api/commands/${p.name}`, {
      data: p.body,
      headers: { Origin: url },
    });
    try {
      if (p.name === "thread.create" && holdReply && response.ok()) {
        holdReply = false;
        throw Error("The reply was lost. Try again.");
      }
      const result = { status: response.status(), body: await response.json() };
      await crossGate(p.name, "response");
      return result;
    } finally {
      await response.dispose();
    }
  }
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (
      msg.type() === "error" &&
      !msg.text().startsWith("Failed to load resource")
    )
      errors.push(msg.text().slice(0, 300));
  });
  await page.exposeFunction("sendMessage", async (p: Request) => {
    try {
      return { id: p.id, value: await request(p) };
    } catch (e) {
      return {
        id: p.id,
        error: e instanceof Error ? e.message : "Bridge failure",
      };
    }
  });
  await page.addInitScript(() => {
    const host = window as Host;
    host.WorkSystemMobile = {
      postMessage: (payload) => {
        void host
          .sendMessage(JSON.parse(payload))
          .then((value) => host.workSystemReceive(JSON.stringify(value)));
      },
    };
  });
  await page.route("**/*", async (route) => {
    const target = new URL(route.request().url());
    if (target.origin !== site) return route.abort();
    if (target.protocol === "blob:") return route.continue();
    const path = resolve(root, `.${target.pathname}`);
    if (!path.startsWith(resolve(root) + sep)) return route.abort();
    const data = await readFile(path);
    return route.fulfill({
      body: data,
      contentType: types[extname(path)] ?? "application/octet-stream",
    });
  });
  await page.goto(`${site}/index.html`);
  return {
    close: () => {
      for (const gate of delays) gate.release();
      cancel();
      opening.clear();
      transfers.clear();
    },
    lifecycle,
    fontScale: (size: number) =>
      page.evaluate(
        (fontScale) =>
          (window as Host).workSystemReceive(
            JSON.stringify({ event: "insets", keyboard: 0, fontScale }),
          ),
        size,
      ),
    captionScale: (size: number) =>
      page.evaluate(
        (scale) =>
          (window as Host).workSystemReceive(
            JSON.stringify({
              event: "insets",
              keyboard: 0,
              captionScale: scale,
            }),
          ),
        size,
      ),
    events,
    starts,
    delayNext,
    online: () => socket?.readyState === WebSocket.OPEN,
    activeTransfers: () => transfers.size + opening.size,
    mediaResponses,
    commands,
    errors,
    exports,
    loseResponse: () => {
      holdReply = true;
    },
  };
}
