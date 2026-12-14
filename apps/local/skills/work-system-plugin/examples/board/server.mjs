import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const version = "0.1.0";
const mimeType = "text/html;profile=mcp-app";
const resources = {
  "ui://board/board": { name: "Board", surface: "file" },
  "ui://board/preview": { name: "Board summary", surface: "preview" },
};
const fileInput = {
  type: "object",
  required: ["file"],
  properties: {
    file: {
      type: "object",
      required: ["name", "resourceUri"],
      properties: { name: { type: "string" }, resourceUri: { type: "string" } },
    },
  },
};

const tools = [
  {
    name: "open_board",
    title: "Board",
    description: "Open the selected Board file.",
    inputSchema: fileInput,
    annotations: { readOnlyHint: true },
    _meta: {
      ui: { resourceUri: "ui://board/board", visibility: ["app"] },
      "openai/ui": { entrypoints: [{ type: "file", extensions: [".board"] }] },
    },
  },
  {
    name: "preview_board",
    title: "Board summary",
    description: "Preview the card count of each column.",
    inputSchema: fileInput,
    annotations: { readOnlyHint: true },
    _meta: {
      ui: { resourceUri: "ui://board/preview", visibility: ["app"] },
      "work-system/ui": {
        entrypoints: [{ type: "preview", extensions: [".board"] }],
      },
    },
  },
  {
    name: "archive_done",
    title: "Archive done",
    description: "Delete the cards in the Done column of the open Board file.",
    inputSchema: fileInput,
    annotations: { readOnlyHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
];

function textResult(text, structuredContent) {
  return { content: [{ type: "text", text }], structuredContent };
}

function toolFailure(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

// 07 CF-24: the host names the open Board in openai/resource. A screen on a
// pinned commit gets no working copy path, so it can't archive. This server
// runs in a sandbox, so it asks the host to run the SQL on the Board's file
// during this call, and the host commits it to the working folder (CF-25).
async function archiveDone(meta) {
  const resource = meta?.["openai/resource"];
  if (typeof resource?.path !== "string" || typeof resource.callId !== "string")
    return toolFailure(
      "Open this board from your working folder to archive cards.",
    );
  const answer = await askHost("work-system/sqlite.exec", {
    callId: resource.callId,
    uri: `${resource.uri}/board.db`,
    sql: "DELETE FROM cards WHERE \"column\" = 'Done'",
  });
  if (answer.error) return toolFailure(answer.error.message);
  const { changes } = answer.result;
  return textResult(
    changes === 1 ? "Archived 1 card." : `Archived ${changes} cards.`,
    { archived: changes },
  );
}

function callTool(params) {
  const input = params?.arguments ?? {};
  switch (params?.name) {
    case "open_board":
    case "preview_board":
      if (typeof input.file?.resourceUri !== "string")
        return toolFailure("A Board file is required.");
      return textResult(input.file.name ?? "Board", { file: input.file });
    case "archive_done":
      return archiveDone(params._meta);
    default:
      return toolFailure("Unknown Board tool.");
  }
}

async function readResource(uri) {
  const resource =
    typeof uri === "string" && Object.hasOwn(resources, uri)
      ? resources[uri]
      : undefined;
  if (!resource) return null;
  const [html, css, bridge, script] = await Promise.all([
    readFile(new URL("./ui/index.html", import.meta.url), "utf8"),
    readFile(new URL("./ui/style.css", import.meta.url), "utf8"),
    readFile(new URL("./ui/bridge.js", import.meta.url), "utf8"),
    readFile(new URL("./ui/app.js", import.meta.url), "utf8"),
  ]);
  return {
    contents: [
      {
        uri,
        mimeType,
        text: html
          .replace("BOARD_SURFACE", resource.surface)
          .replace("/* BOARD_CSS */", () => css)
          .replace("/* BOARD_SCRIPT */", () => `${bridge}\n${script}`),
        _meta: {
          ui: {
            csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
          },
        },
      },
    ],
  };
}

const supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const write = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const fail = (id, code, message) => write({ id, error: { code, message } });

// Requests this server sends to the host while it handles a tool call.
let hostRequests = 0;
const answers = new Map();
function askHost(method, params) {
  const id = `board-host-${++hostRequests}`;
  return new Promise((resolve) => {
    answers.set(id, resolve);
    write({ id, method, params });
  });
}

async function handle({ id, method, params }) {
  try {
    let result;
    switch (method) {
      case "initialize":
        result = {
          protocolVersion: supported.includes(params?.protocolVersion)
            ? params.protocolVersion
            : supported[0],
          serverInfo: { name: "board", version },
          capabilities: { tools: {}, resources: {} },
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools };
        break;
      case "tools/call":
        result = await callTool(params);
        break;
      case "resources/list":
        result = {
          resources: Object.entries(resources).map(([uri, { name }]) => ({
            uri,
            name,
            mimeType,
          })),
        };
        break;
      case "resources/read":
        result = await readResource(params?.uri);
        if (!result) return fail(id, -32002, "Resource not found");
        break;
      default:
        return fail(id, -32601, "Method not found");
    }
    write({ id, result });
  } catch {
    fail(id, -32603, "Board could not complete the request");
  }
}

for await (const line of createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    fail(null, -32700, "Invalid JSON");
    continue;
  }
  // A tool call waits for the host's answer, so the loop keeps reading.
  if (
    message?.jsonrpc === "2.0" &&
    answers.has(message.id) &&
    !message.method
  ) {
    answers.get(message.id)(message);
    answers.delete(message.id);
  } else if (message?.jsonrpc !== "2.0" || typeof message.method !== "string")
    fail(message?.id ?? null, -32600, "Invalid request");
  else if (Object.hasOwn(message, "id")) void handle(message);
}
