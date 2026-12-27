import { companionSources } from "@work-system/protocol/plugin-companions";
import {
  observedGlobalStatus,
  type pluginCsp,
  pluginEntry,
  pluginEntrypoint,
  pluginFileType,
  pluginMetadata,
  pluginName,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { PluginRuntimeError } from "./error.ts";
import { validFileTemplate } from "./file-template.ts";
export function invalid(reason: string): never {
  throw new PluginRuntimeError("invalid_plugin", reason);
}
const mcpServer = z.object({
  type: z.literal("stdio").optional(),
  command: z.string().min(1).max(150),
  args: z.array(z.string().max(8192)).max(128).default([]),
  cwd: z.string().default("."),
  env: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(65536))
    .default({}),
});
const mcp = z.object({ mcpServers: z.record(z.string(), mcpServer) });
const menu = pluginMetadata.shape.menu;
const work = z.object({
  screens: z
    .array(
      z.object({
        type: pluginEntry,
        extensions: z.array(pluginFileType.shape.extension).default([]),
        resource: relativeFilePath,
        header: z.boolean().optional(),
        csp: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .min(1)
    .optional(),
  fileTypes: z.array(pluginFileType).default([]),
  displayOptions: pluginMetadata.shape.displayOptions,
  menu: menu.default([]),
  runOn: z.enum(["server", "device"]).default("device"),
});
const ui = z.object({
  displayName: z.string().optional(),
  composerIcon: z.string().optional(),
});
const manifest = z.object({
  mcpServers: z.union([z.string(), mcp.shape.mcpServers]).optional(),
  name: pluginName,
  version: z.string().min(1).max(100),
  description: z.string().default(""),
  interface: ui.optional(),
  extensions: z
    .object({
      "work-system": work.optional(),
      "com.openai": z.object({ interface: ui.optional() }).optional(),
    })
    .optional(),
});
export const tool = z
  .object({
    name: z.string().min(1).max(180),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export const catalog = z.object({
  metadata: pluginMetadata,
  tools: z.array(tool),
  skills: z.array(z.string()),
});
export type Catalog = z.infer<typeof catalog>;
export type Tool = z.infer<typeof tool>;
export const emptyCsp = (): z.output<typeof pluginCsp> => ({
  connectDomains: [],
  resourceDomains: [],
  frameDomains: [],
});
export function resourceCsp(meta: unknown) {
  const domain = z
    .string()
    .max(512)
    .refine((s) => {
      try {
        const u = new URL(s);
        return (
          ["https:", "http:", "wss:", "ws:"].includes(u.protocol) &&
          !u.username &&
          !u.password &&
          u.pathname === "/" &&
          !u.search &&
          !u.hash &&
          !/[;\s]/.test(s)
        );
      } catch {
        return false;
      }
    }, "Invalid CSP origin.");
  const domains = z.array(domain).max(100).default([]);
  const csp = z.object({
    connectDomains: domains,
    resourceDomains: domains,
    frameDomains: domains,
  });
  const fields = z
    .object({
      ui: z.object({ csp: csp.optional() }).optional(),
      "openai/widgetCSP": z.unknown().optional(),
    })
    .parse(meta ?? {});
  if (fields.ui?.csp) return fields.ui.csp;
  const legacy = z
    .object({ connect_domains: domains, resource_domains: domains })
    .parse(fields["openai/widgetCSP"] ?? {});
  return {
    connectDomains: legacy.connect_domains,
    resourceDomains: legacy.resource_domains,
    frameDomains: [],
  };
}
export function appVisible(t: Tool) {
  const meta = z
    .object({
      ui: z.object({ visibility: z.array(z.string()).optional() }).optional(),
      "openai/widgetAccessible": z.unknown().optional(),
    })
    .safeParse(t._meta ?? {});
  if (!meta.success) return false;
  if (meta.data.ui?.visibility) return meta.data.ui.visibility.includes("app");
  return (
    meta.data["openai/widgetAccessible"] === undefined ||
    meta.data["openai/widgetAccessible"] === true
  );
}
/** The UI templates the package's tools declare, which requestModal may open (07 PB-08). */
export function uiTemplates(tools: Tool[]) {
  const declared = z.object({
    ui: z
      .object({ resourceUri: z.string().optional().catch(undefined) })
      .optional()
      .catch(undefined),
    "openai/outputTemplate": z.string().optional().catch(undefined),
  });
  const templates = new Set<string>();
  for (const t of tools) {
    const m = declared.parse(t._meta ?? {});
    const uri = m.ui?.resourceUri ?? m["openai/outputTemplate"];
    if (uri) templates.add(uri);
  }
  return templates;
}
export function entrypoints(tools: Tool[]) {
  const out: z.infer<typeof pluginEntrypoint>[] = [];
  for (const t of tools) {
    const ext = z
      .object({
        entrypoints: z
          .array(
            z.object({
              type: z.string(),
              header: z.boolean().optional(),
              extensions: z.array(z.string()).default([]),
            }),
          )
          .optional(),
      })
      .optional();
    const m = z
      .object({
        ui: z.object({ resourceUri: z.string().optional() }).optional(),
        "openai/ui": ext,
        "openai/outputTemplate": z.unknown().optional(),
        "work-system/ui": ext,
      })
      .parse(t._meta ?? {});
    for (const [ns, items] of [
      ["openai", m["openai/ui"]?.entrypoints],
      ["work-system", m["work-system/ui"]?.entrypoints],
    ] as const) {
      for (const e of items ?? []) {
        if (
          !(
            ns === "openai" ? ["file", "global", "thread"] : ["preview"]
          ).includes(e.type)
        )
          continue;
        const resourceUri = m.ui?.resourceUri ?? m["openai/outputTemplate"];
        if (!resourceUri) invalid("Entrypoint tool lacks a UI resource.");
        const row = pluginEntrypoint.parse({
          type: e.type,
          ...(e.type === "preview" && e.header !== undefined
            ? { header: e.header }
            : {}),
          extensions: e.extensions.map((x) =>
            x.replace(/^\./, "").toLowerCase(),
          ),
          toolName: t.name,
          resourceUri,
        });
        out.push(row);
      }
    }
  }
  return uniqueEntrypoints(out);
}
type Entrypoint = z.output<typeof pluginEntrypoint>;
function uniqueEntrypoints(entries: Entrypoint[]) {
  const seen = new Set<string>();
  for (const entry of entries) {
    const keys = ["global", "thread"].includes(entry.type)
      ? [entry.type]
      : entry.extensions.map((ext) => `${entry.type}:${ext}`);
    for (const key of keys) {
      if (seen.has(key)) invalid("Ambiguous plugin entrypoint.");
      seen.add(key);
    }
  }
  return entries;
}
export function checkFileEntrypoints(
  types: z.output<typeof pluginFileType>[],
  entries: Entrypoint[],
) {
  for (const type of types) {
    if (
      !entries.some(
        (e) => e.type === "file" && e.extensions.includes(type.extension),
      )
    )
      invalid(`A File entrypoint is required for .${type.extension}.`);
  }
}
export function checkEntrypoints(
  metadata: Pick<Catalog["metadata"], "fileTypes" | "menu">,
  entries: Entrypoint[],
) {
  const status = observedGlobalStatus(entries);
  if (metadata.menu.length && status === "absent")
    invalid("menu: A Global entrypoint is required.");
  checkFileEntrypoints(metadata.fileTypes, entries);
  return status;
}
export const builtinExtensions = {
  markdown: ["md", "markdown"],
  media: [
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "svg",
    "avif",
    "bmp",
    "ico",
    "mp4",
    "mov",
    "webm",
    "m4v",
    "mp3",
    "wav",
    "m4a",
    "ogg",
    "flac",
  ],
  pdf: ["pdf"],
  "text-editor": [
    "adoc",
    "astro",
    "atom",
    "awk",
    "bash",
    "bat",
    "bib",
    "c",
    "cc",
    "cfg",
    "cjs",
    "clj",
    "cljs",
    "cmake",
    "cmd",
    "coffee",
    "conf",
    "config",
    "cpp",
    "cs",
    "css",
    "csv",
    "cts",
    "cxx",
    "dart",
    "diff",
    "dockerfile",
    "dockerignore",
    "editorconfig",
    "ejs",
    "env",
    "erb",
    "erl",
    "ex",
    "exs",
    "fish",
    "fs",
    "fsx",
    "gitattributes",
    "gitignore",
    "go",
    "gql",
    "gradle",
    "graphql",
    "groovy",
    "h",
    "hbs",
    "hcl",
    "hh",
    "hpp",
    "hs",
    "htm",
    "html",
    "hxx",
    "ini",
    "java",
    "jl",
    "js",
    "json",
    "json5",
    "jsonc",
    "jsonl",
    "jsx",
    "kt",
    "kts",
    "less",
    "lock",
    "log",
    "lua",
    "m",
    "make",
    "mdx",
    "mjs",
    "mk",
    "ml",
    "mm",
    "mts",
    "ndjson",
    "nim",
    "npmrc",
    "patch",
    "php",
    "pl",
    "plist",
    "pm",
    "properties",
    "proto",
    "ps1",
    "psm1",
    "pug",
    "py",
    "pyi",
    "pyw",
    "r",
    "rb",
    "rs",
    "rss",
    "rst",
    "sass",
    "scala",
    "scss",
    "sh",
    "sol",
    "sql",
    "srt",
    "svelte",
    "swift",
    "tex",
    "text",
    "tf",
    "toml",
    "ts",
    "tsv",
    "tsx",
    "txt",
    "v",
    "vb",
    "vtt",
    "vue",
    "xhtml",
    "xml",
    "xsd",
    "xsl",
    "xslt",
    "yaml",
    "yml",
    "zig",
    "zsh",
  ],
} as const;
// Preserve the existing folder namespace when a new text viewer is bundled.
// A file and a custom directory can share a suffix and have different owners.
const builtIn = new Set<string>([
  ...builtinExtensions.markdown,
  ...builtinExtensions.media,
  ...builtinExtensions.pdf,
]);
export function prepare(files: readonly { path: string; bytes: Uint8Array }[]) {
  let size = 0;
  const content = new Map<string, Uint8Array>(),
    names = new Set<string>();
  for (const f of files) {
    if (
      !relativeFilePath.safeParse(f.path).success ||
      f.path.includes(":") ||
      f.path.includes("\u0000")
    )
      invalid("Invalid package path.");
    const normalized = f.path.normalize("NFC").toLowerCase();
    if (names.has(normalized)) invalid("Duplicate package path.");
    names.add(normalized);
    content.set(f.path, f.bytes);
    size += f.bytes.byteLength;
    if (size > 100 * 1024 * 1024) invalid("Plugin package exceeds 100 MB.");
  }
  function json(paths: string[]) {
    for (const path of paths) {
      const bytes = content.get(path);
      if (bytes) {
        try {
          return JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          );
        } catch {
          invalid(`Invalid JSON in ${path}`);
        }
      }
    }
    invalid(`Missing ${paths[0]}`);
  }
  const pkg = manifest.parse(
    json(["plugin.json", ".codex-plugin/plugin.json"]),
  );
  const settings = work.parse(pkg.extensions?.["work-system"] ?? {});
  const configPaths = ["mcp.json", ".mcp.json", ".codex-plugin/mcp.json"];
  function serverConfig() {
    if (settings.screens) {
      if (
        pkg.mcpServers !== undefined ||
        configPaths.some((path) => content.has(path))
      )
        invalid("Screen-only packages cannot declare an MCP server.");
      return null;
    }
    const configPath =
      typeof pkg.mcpServers === "string"
        ? pkg.mcpServers.replace(/^\.\//, "")
        : undefined;
    if (
      configPath !== undefined &&
      !relativeFilePath.safeParse(configPath).success
    )
      invalid("Invalid MCP configuration path.");
    const config =
      typeof pkg.mcpServers === "object"
        ? { mcpServers: pkg.mcpServers }
        : mcp.parse(json(configPath ? [configPath] : configPaths));
    const servers = Object.values(config.mcpServers);
    if (servers.length !== 1 || !servers[0])
      invalid("Declare one stdio MCP server.");
    const server = servers[0];
    const cwd = server.cwd.replace(/^\.\/?$/, "");
    if (cwd && !relativeFilePath.safeParse(cwd).success)
      invalid("Invalid MCP working directory.");
    return { ...server, cwd };
  }
  const server = serverConfig();
  const entries = uniqueEntrypoints(
    (settings.screens ?? []).map((screen) => {
      const isFile = screen.type === "file" || screen.type === "preview";
      if (
        (isFile && !screen.extensions.length) ||
        (!isFile && screen.extensions.length) ||
        screen.extensions.some(
          (ext) => !settings.fileTypes.some((t) => t.extension === ext),
        )
      )
        invalid("Screen extensions must match declared file types.");
      const bytes = content.get(screen.resource);
      if (!bytes || !/\.html?$/i.test(screen.resource))
        invalid("Screen resource must be a package HTML file.");
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        invalid("Screen HTML must be UTF-8.");
      }
      return {
        type: screen.type,
        ...(screen.type === "preview" && screen.header !== undefined
          ? { header: screen.header }
          : {}),
        extensions: screen.extensions,
        toolName: null,
        resourceUri: `ui://${pkg.name}/${screen.resource.split("/").map(encodeURIComponent).join("/")}`,
        screen: {
          path: screen.resource,
          csp: resourceCsp({ ui: { csp: screen.csp } }),
        },
      };
    }),
  );
  if (!server) checkFileEntrypoints(settings.fileTypes, entries);
  if (
    settings.fileTypes.some((type) => type.sidecarFor) &&
    !companionSources(settings.fileTypes)
  )
    invalid("A sidecar requires an XMP file type and declared image files.");
  const kinds = new Set<string>();
  for (const f of settings.fileTypes) {
    const key = `${f.kind}:${f.extension}`;
    if (kinds.has(key)) invalid("Duplicate file type.");
    kinds.add(key);
    if (
      f.kind === "folder" &&
      (builtIn.has(f.extension) ||
        !f.required.length ||
        !f.template ||
        !f.required.every((p) => content.has(`${f.template}/${p}`)))
    )
      invalid(
        "Folder file types need a non-built-in extension and a template with all required files.",
      );
    if (f.kind === "file" && f.template) {
      const bytes = content.get(f.template);
      if (
        f.required.length ||
        !bytes ||
        !validFileTemplate(f.extension, f.template, bytes)
      )
        invalid(
          "Use a single nonempty, passive document matching the file extension as a template.",
        );
    }
    if (f.icon && !content.has(f.icon.replace(/^\.\//, "")))
      invalid("File type icon is missing.");
  }
  for (const item of settings.menu)
    if (
      !item.path.startsWith("/") ||
      item.path.startsWith("//") ||
      item.path.includes("\\")
    )
      invalid("Menu path must be internal.");
  const presentation =
    pkg.extensions?.["com.openai"]?.interface ?? pkg.interface;
  const metadata = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    displayName: presentation?.displayName ?? pkg.name,
    icon: presentation?.composerIcon ?? null,
    fileTypes: settings.fileTypes,
    ...(settings.displayOptions?.length && {
      displayOptions: settings.displayOptions,
    }),
    menu: settings.menu,
    runOn: server ? settings.runOn : null,
    envKeys: Object.entries(server?.env ?? {})
      .filter(([, v]) => !v)
      .map(([k]) => k),
    skillCount: 0,
    entrypoints: entries,
    globalStatus: server ? "unverified" : observedGlobalStatus(entries),
    csp: emptyCsp(),
  } satisfies Catalog["metadata"];
  const skills = [...content.keys()].filter((p) =>
    /^skills\/[^/]+\/SKILL\.md$/.test(p),
  );
  metadata.skillCount = skills.length;
  for (const key of [
    "connectDomains",
    "resourceDomains",
    "frameDomains",
  ] as const)
    metadata.csp[key] = [
      ...new Set(entries.flatMap((e) => e.screen?.csp[key] ?? [])),
    ];
  return { server, metadata, skills, content };
}
export type Bundle = ReturnType<typeof prepare>;
