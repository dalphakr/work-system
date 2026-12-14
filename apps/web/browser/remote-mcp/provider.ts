import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { BrowserContext } from "@playwright/test";
import { test as base } from "../../../../tests/e2e/workspace";
import { fixtureOAuth } from "../../../server/src/modules/plugins/oauth.fixture.mjs";

export const serviceOrigin = "https://markdown.example.test";
type Actor = "member" | "owner";

async function mcp(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString());
  if (id === undefined) {
    res.writeHead(202).end();
    return;
  }
  const result =
    method === "initialize"
      ? {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: "team-notes",
            title: "Team notes",
            version: "1.0.0",
          },
        }
      : method === "tools/list"
        ? {
            tools: [
              {
                name: "list_notes",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
              },
            ],
          }
        : undefined;
  if (!result) {
    res.writeHead(400).end();
    return;
  }
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

export const test = base.extend<{ provider: string }>({
  provider: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures require a destructured dependency list.
    async ({}, use) => {
      const oauth = fixtureOAuth(serviceOrigin);
      const server = createServer(async (req, res) => {
        try {
          if (req.url === "/userinfo" && oauth.actor(req) === "member") {
            res
              .writeHead(200, { "content-type": "application/json" })
              .end("{}");
          } else if (!(await oauth.handle(req, res))) {
            if (req.url === "/private") await mcp(req, res);
            else res.writeHead(404).end();
          }
        } catch {
          res.writeHead(500).end();
        }
      });
      const previousOptions = process.env.NODE_OPTIONS;
      const previousProvider = process.env.WORK_SYSTEM_E2E_REMOTE_MCP;
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string")
          throw Error("Expected TCP address.");
        const local = `http://127.0.0.1:${address.port}`;
        process.env.WORK_SYSTEM_E2E_REMOTE_MCP = local;
        process.env.NODE_OPTIONS = [
          previousOptions,
          `--import=${new URL("./fetch.mjs", import.meta.url).href}`,
        ]
          .filter(Boolean)
          .join(" ");
        await use(local);
      } finally {
        if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
        else process.env.NODE_OPTIONS = previousOptions;
        if (previousProvider === undefined)
          delete process.env.WORK_SYSTEM_E2E_REMOTE_MCP;
        else process.env.WORK_SYSTEM_E2E_REMOTE_MCP = previousProvider;
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
    { auto: true },
  ],
});

/** Browser consent is the only substituted page. The real workspace callback consumes the code. */
export async function providerConsent(
  context: BrowserContext,
  local: string,
  workspace: string,
  actor: Actor,
) {
  await context.route(`${serviceOrigin}/**`, async (route) => {
    const request = new URL(route.request().url());
    if (request.pathname !== "/authorize") return route.abort();
    if (!request.searchParams.has("approve")) {
      request.searchParams.set("approve", "1");
      const href = request.search
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;");
      return route.fulfill({
        contentType: "text/html",
        body: `<a href="${href}">Authorize</a>`,
      });
    }
    request.searchParams.delete("approve");
    const response = await fetch(
      new URL(`/authorize${request.search}`, local),
      {
        headers: { "x-fixture-member": actor },
        redirect: "manual",
      },
    );
    const redirect = response.headers.get("location");
    if (
      response.status !== 302 ||
      !redirect ||
      new URL(redirect).origin !== new URL(workspace).origin
    )
      throw Error("The fixture did not issue a workspace callback.");
    return route.fulfill({ status: 302, headers: { location: redirect } });
  });
}
