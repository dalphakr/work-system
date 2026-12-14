import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";

const version = "0.1.0";
const mimeType = "text/html;profile=mcp-app";
const stages = ["Lead", "Active", "Paused", "Churned"];
const resources = {
  "ui://crm/workspace": { name: "CRM workspace", surface: "workspace" },
  "ui://crm/company": { name: "Company details", surface: "file" },
  "ui://crm/company-preview": { name: "Company summary", surface: "preview" },
  "ui://crm/company-card": { name: "Company search results", surface: "card" },
};
const readOnly = { readOnlyHint: true };
const empty = { type: "object", properties: {}, additionalProperties: false };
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
const companySearch = {
  type: "object",
  properties: {
    query: { type: "string", maxLength: 200 },
    companies: {
      type: "array",
      maxItems: 100,
      description:
        "Company summaries the caller has read through its own access to project files.",
      items: {
        type: "object",
        required: ["name", "resourceUri"],
        properties: {
          name: { type: "string" },
          resourceUri: { type: "string" },
          status: { type: "string", enum: stages },
          owner: { type: "string" },
        },
      },
    },
  },
  additionalProperties: false,
};

function ui(resourceUri, visibility = ["app"]) {
  return { resourceUri, visibility };
}

const tools = [
  {
    name: "open_workspace",
    title: "CRM",
    description: "Open the company list or pipeline.",
    inputSchema: empty,
    annotations: readOnly,
    _meta: {
      ui: ui("ui://crm/workspace"),
      "openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }] },
    },
  },
  {
    name: "open_company",
    title: "Company details",
    description: "Open the selected Company file.",
    inputSchema: fileInput,
    annotations: readOnly,
    _meta: {
      ui: ui("ui://crm/company"),
      "openai/ui": {
        entrypoints: [{ type: "file", extensions: [".company"] }],
      },
    },
  },
  {
    name: "preview_company",
    title: "Company summary",
    description: "Preview the selected Company file.",
    inputSchema: fileInput,
    annotations: readOnly,
    _meta: {
      ui: ui("ui://crm/company-preview"),
      "work-system/ui": {
        entrypoints: [{ type: "preview", extensions: [".company"] }],
      },
    },
  },
  {
    name: "search_companies",
    title: "Search companies",
    description:
      "Search Company summaries supplied by the caller after reading authorized project files.",
    inputSchema: companySearch,
    annotations: readOnly,
    _meta: { ui: ui("ui://crm/company-card", ["app", "model"]) },
  },
  {
    name: "log_activity",
    title: "Log activity",
    description:
      "Record a customer contact in the Company file's activity.jsonl in the run's project folder.",
    inputSchema: {
      type: "object",
      required: ["resourceUri", "note"],
      properties: {
        resourceUri: {
          type: "string",
          description: "The live Company file's root URI.",
        },
        note: { type: "string", minLength: 1, maxLength: 2000 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["model"] } },
  },
  {
    name: "set_stage",
    title: "Set stage from CRM",
    description:
      "Record a stage in the caller's CRM activity. To save a project file, use its File screen.",
    inputSchema: {
      type: "object",
      required: ["resourceUri", "status"],
      properties: {
        resourceUri: { type: "string" },
        status: { type: "string", enum: stages },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["model"] } },
  },
  {
    name: "mention_search",
    title: "Find CRM links",
    description:
      "Find CRM views and links to Company files supplied by the caller.",
    inputSchema: companySearch,
    annotations: readOnly,
  },
];

function textResult(text, structuredContent) {
  return { content: [{ type: "text", text }], structuredContent };
}

function companyUri(value) {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol === "ws-file:" &&
      url.hostname &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      url.pathname.toLowerCase().endsWith(".company")
    ) {
      return url.href;
    }
  } catch {
    // An invalid caller-supplied resource is not a Company link.
  }
}

function summaries(values) {
  if (!Array.isArray(values)) return [];
  return values.slice(0, 100).flatMap((entry) => {
    const resourceUri = companyUri(entry?.resourceUri);
    if (!resourceUri || typeof entry.name !== "string" || !entry.name.trim())
      return [];
    return [
      {
        name: entry.name.slice(0, 160),
        resourceUri,
        status: stages.includes(entry.status) ? entry.status : "Lead",
        owner: typeof entry.owner === "string" ? entry.owner.slice(0, 160) : "",
      },
    ];
  });
}

function matching(companies, term) {
  return companies.filter((company) =>
    [company.name, company.owner, company.status].some((value) =>
      value.toLowerCase().includes(term),
    ),
  );
}

function mentionCompanies(input, meta, term) {
  if (!Object.hasOwn(meta ?? {}, "work-system/mentionFiles"))
    return matching(summaries(input.companies), term);
  const files = meta["work-system/mentionFiles"];
  if (!Array.isArray(files)) return [];
  return files.flatMap((file) => {
    const resourceUri = companyUri(file?.resourceUri);
    if (
      !resourceUri ||
      typeof file.name !== "string" ||
      !/\.company$/i.test(file.name)
    )
      return [];
    const name = file.name.slice(0, -".company".length);
    return name && name.toLowerCase().includes(term)
      ? [{ name, resourceUri }]
      : [];
  });
}

function toolFailure(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

async function saveRecord(directory, filename, record) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.crm-${randomUUID()}`);
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, join(directory, filename));
  } finally {
    await rm(temporary, { force: true });
  }
}

// The Company's activity file as a path inside the project, from the live root URI.
function activityPath(resourceUri) {
  try {
    const segments = new URL(resourceUri).pathname
      .split("/")
      .slice(1)
      .map(decodeURIComponent);
    return segments.some(
      (part) =>
        !part || part === "." || part === ".." || /[\\/\0]/.test(part),
    )
      ? undefined
      : [...segments, "activity.jsonl"].join("/");
  } catch {
    // A malformed escape is not a Company address.
    return undefined;
  }
}

async function logActivity(input, meta) {
  const caller = meta?.["work-system/caller"];
  const uri = companyUri(input.resourceUri);
  if (typeof caller?.id !== "string" || !caller.id)
    return toolFailure("The Work System caller is required.");
  if (!uri || new URL(uri).search) return toolFailure("Choose a live Company file.");
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note || note.length > 2000)
    return toolFailure("Enter a contact note of up to 2000 characters.");
  // The host names this tool call. The plugin cannot reach project files itself.
  const callId = meta?.["work-system/run"]?.callId;
  const path = activityPath(uri);
  if (typeof callId !== "string" || !path)
    return toolFailure("Log activity from an Agent run in the project.");
  const entry = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    note,
    caller: {
      id: caller.id,
      name: caller.name ?? caller.id,
      ...(caller.agent && { agent: caller.agent }),
    },
  };
  // One JSON line per contact. The host checks the path is in the run's working folder.
  const answer = await askHost("work-system/files/append", {
    callId,
    path,
    text: `${JSON.stringify(entry)}\n`,
  });
  if (answer.error)
    return toolFailure("Open this Company file in the project's working folder.");
  return textResult("CRM activity recorded.", {
    resourceUri: uri,
    activity: entry,
  });
}

async function setStage(input, meta) {
  const caller = meta?.["work-system/caller"];
  const uri = companyUri(input.resourceUri);
  const directory = process.env.WORK_SYSTEM_PLUGIN_DATA_DIR;
  if (typeof caller?.id !== "string" || !caller.id)
    return toolFailure("The Work System caller is required.");
  if (!uri || new URL(uri).search || !stages.includes(input.status))
    return toolFailure("Choose a live Company file and stage.");
  if (!directory || !isAbsolute(directory))
    return toolFailure("CRM data storage is unavailable.");

  const key = createHash("sha256")
    .update(JSON.stringify([caller.id, uri]))
    .digest("hex");
  const record = {
    resourceUri: uri,
    status: input.status,
    callerId: caller.id,
    updatedAt: new Date().toISOString(),
  };
  await saveRecord(directory, `stage-${key}.json`, record);

  return textResult("CRM stage recorded.", {
    resourceUri: uri,
    status: input.status,
  });
}

async function callTool(params) {
  const input = params?.arguments ?? {};
  const term =
    typeof input.query === "string"
      ? input.query.trim().toLowerCase().slice(0, 200)
      : "";
  switch (params?.name) {
    case "open_workspace":
      return textResult("CRM workspace", {});
    case "open_company":
    case "preview_company": {
      const uri = companyUri(input.file?.resourceUri);
      if (!uri || typeof input.file?.name !== "string")
        return toolFailure("A Company file is required.");
      return textResult(input.file.name, {
        file: { name: input.file.name, resourceUri: uri },
      });
    }
    case "search_companies": {
      const companies = matching(summaries(input.companies), term);
      return textResult(
        companies.length
          ? `Matching companies: ${companies.length}`
          : "No matching Company summaries supplied.",
        { companies },
      );
    }
    case "mention_search": {
      const views = [
        { type: "resource_link", uri: "plugin://crm/", name: "All companies" },
        {
          type: "resource_link",
          uri: "plugin://crm/pipeline",
          name: "Pipeline",
        },
      ].filter((view) => view.name.toLowerCase().includes(term));
      const companies = mentionCompanies(input, params._meta, term).map(
        (company) => ({
          type: "resource_link",
          name: company.name,
          uri: `plugin://crm/company/${encodeURIComponent(company.resourceUri)}`,
        }),
      );
      return {
        content: [],
        structuredContent: { items: [...companies, ...views].slice(0, 20) },
      };
    }
    case "log_activity":
      return logActivity(input, params._meta);
    case "set_stage":
      return setStage(input, params._meta);
    default:
      return toolFailure("Unknown CRM tool.");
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
          .replace("CRM_SURFACE", resource.surface)
          .replace("/* CRM_CSS */", () => css)
          .replace("/* CRM_SCRIPT */", () => `${bridge}\n${script}`),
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
  const id = `crm-host-${++hostRequests}`;
  return new Promise((resolve) => {
    answers.set(id, resolve);
    write({ id, method, params });
  });
}

async function handle({ id, method, params }) {
  try {
    let result;
    switch (method) {
      case "initialize": {
        const protocolVersion = supported.includes(params?.protocolVersion)
          ? params.protocolVersion
          : supported[0];
        result = {
          protocolVersion,
          serverInfo: { name: "crm", version },
          capabilities: {
            tools: {},
            resources: {},
            extensions: { "openai/mentions": { searchTool: "mention_search" } },
          },
        };
        break;
      }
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
    fail(id, -32603, "CRM could not complete the request");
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
  // A tool call waits for the host's answer, so requests are handled without blocking this loop.
  if (message?.jsonrpc === "2.0" && answers.has(message.id) && !message.method) {
    answers.get(message.id)(message);
    answers.delete(message.id);
  } else if (message?.jsonrpc !== "2.0" || typeof message.method !== "string")
    fail(message?.id ?? null, -32600, "Invalid request");
  else if (Object.hasOwn(message, "id")) void handle(message);
}
