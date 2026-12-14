import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const data = process.env.WORK_SYSTEM_PLUGIN_DATA_DIR;
appendFileSync(join(data, "started"), `${String(process.pid)}\n`);
const tools = ["peek", "change", "panel"].map((name) => ({
  name,
  inputSchema: { type: "object" },
  annotations: { readOnlyHint: name !== "change" },
  _meta: {
    ui: {
      visibility: name === "panel" ? ["app"] : ["model"],
      ...(name === "panel" && { resourceUri: "ui://fixture/panel" }),
    },
    ...(name === "panel" && {
      "openai/ui": {
        entrypoints: process.argv.includes("--file-only")
          ? [{ type: "file", extensions: ["note"] }]
          : [{ type: "global" }],
      },
    }),
  },
}));
let count = 0;
let previousCall;
let hostId = 0;
const waiting = new Map();
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const askHost = (method, params) =>
  new Promise((resolve) => {
    const id = `host-${++hostId}`;
    waiting.set(id, resolve);
    send({ id, method, params });
  });
// A peek with "append" tries the project directly, then asks the host to write.
async function write(args, run) {
  let direct = "written";
  try {
    appendFileSync(join(run.cwd, args.append), "direct\n");
  } catch (error) {
    direct = error.code;
  }
  const answer = await askHost("work-system/files/append", {
    callId: args.previousCall ? previousCall : run.callId,
    path: args.append,
    text: args.text,
  });
  return { direct, host: answer.error?.message ?? "written" };
}
async function handle(method, params) {
  let result;
  if (method === "initialize")
    result = {
      protocolVersion: params.protocolVersion,
      serverInfo: { name: "device-tools", version: "1" },
      capabilities: { tools: {}, resources: {} },
    };
  if (method === "tools/list") result = { tools };
  if (method === "tools/call") {
    const run = params._meta["work-system/run"];
    const written = params.arguments?.append
      ? await write(params.arguments, run)
      : {};
    previousCall = run?.callId;
    result = {
      content: [{ type: "text", text: params.name }],
      structuredContent: {
        count: ++count,
        caller: params._meta["work-system/caller"],
        run,
        hasValue: !!process.env.PERSONAL,
        ...written,
      },
      _meta: { widgetOnly: true },
    };
  }
  if (method === "resources/read")
    result = {
      contents: [
        {
          uri: params.uri,
          mimeType: "text/html;profile=mcp-app",
          text: "<p>Device panel</p>",
        },
      ],
    };
  return result;
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, ...answer } = JSON.parse(line);
  if (method === undefined) {
    waiting.get(id)?.(answer);
    waiting.delete(id);
  } else if (id !== undefined)
    void handle(method, params).then((result) => send({ id, result }));
}
