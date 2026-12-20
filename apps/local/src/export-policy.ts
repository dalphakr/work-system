import { createPublicKey, verify } from "node:crypto";
import { extname } from "node:path";
import {
  pluginCommands,
  pluginFileType,
  pluginName,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { checkSession, lifetime } from "./lifetime.ts";
import {
  forbidden,
  type PluginFileScope,
  type ResourceRequest,
} from "./plugins/file-scope.ts";
import type { Mapping } from "./projects.ts";

// Dedicated public trust anchor. Neither the guest nor the workspace chooses it.
const policyKey = createPublicKey(`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAApQMKQ4S3qhqdPQpc7x0o4ffaRmvPfamwKP1wtumWOg=
-----END PUBLIC KEY-----`);
const grant = z.strictObject({
  plugin: pluginName,
  version: z.string().min(1).max(64),
  extensions: z.array(pluginFileType.shape.extension).min(1).max(128),
});
const policy = z.strictObject({
  schema: z.literal(1),
  capability: z.literal("work-system.project-file.create"),
  grants: z.array(grant).min(1).max(128),
  signature: z.string().length(88).base64(),
});

export const unsupported = () =>
  new LocalError("unsupported_file", "Choose a supported export format.");

// A format review cannot grant executable, active content or configuration output.
const active = new Set(
  [
    "app bundle plugin kext framework xpc workflow action appex dmg pkg deb rpm exe com bat cmd scr msi dll sys dylib so bin jar class wasm",
    "sh bash csh zsh fish command ps1 vbs wsf hta js jsx mjs cjs ts tsx py rb pl php lua swift rs go c h cpp java",
    "html htm xhtml svg svgz xml css url webloc desktop lnk scpt applescript mobileconfig plist env conf cfg ini config json json5 toml yaml yml",
    "xls xlsm xltm xlam doc docm dotm ppt pptm potm ppsm",
  ].flatMap((row) => row.split(" ")),
);

export function approvedOutputs(raw: unknown, extension: string) {
  if (active.has(extension)) throw unsupported();
  const parsed = policy.safeParse(raw);
  if (!parsed.success) throw unsupported();
  const { schema, capability, grants, signature } = parsed.data;
  const bytes = Buffer.from(signature, "base64");
  // Reconstruct schema order even if a transport reordered object keys.
  const body = JSON.stringify({
    schema,
    capability,
    grants: grants.map(({ plugin, version, extensions }) => ({
      plugin,
      version,
      extensions,
    })),
  });
  if (
    bytes.toString("base64") !== signature ||
    !verify(null, Buffer.from(body), policyKey, bytes)
  )
    throw unsupported();
  const matches = grants.filter((row) => row.extensions.includes(extension));
  if (!matches.length) throw unsupported();
  return matches;
}

const installed = pluginCommands.get.output.pick({
  id: true,
  name: true,
  version: true,
  activeReleaseId: true,
  status: true,
});
const ticket = z.object({
  pluginId: z.uuid(),
  releaseId: z.uuid(),
  deviceSession: z.never().optional(),
});

function verifiedInstallation(viewId: string) {
  // Only called after the server has authenticated this exact installed File
  // ticket. The two IDs identify the release to look up, never a grant.
  const [body] = viewId.split(".");
  try {
    return ticket.parse(
      JSON.parse(Buffer.from(body ?? "", "base64url").toString()),
    );
  } catch {
    throw forbidden();
  }
}

export async function checkExportView(
  scope: PluginFileScope,
  mapping: Mapping,
  request: ResourceRequest & { sourcePath: string },
  approvals?: ReturnType<typeof approvedOutputs>,
) {
  const { viewId, uri, sourcePath } = request;
  const source = await scope.authorize({ viewId, uri }, "read");
  checkSession();
  if (
    !source.writable ||
    source.ref !== null ||
    source.referenceChecks?.length ||
    source.projectId !== mapping.projectId ||
    source.filePath !== sourcePath ||
    source.resourceUri !== uri ||
    source.writeRoot?.kind !== "file" ||
    source.writeRoot.uri !== uri
  )
    throw forbidden();

  // Only a current installed local File receives documentUri. The source type
  // identifies the view. Output-only types do not need a read declaration.
  const extension = extname(sourcePath).slice(1).toLowerCase();
  const signal = AbortSignal.any([
    lifetime.getStore() ?? scope.signal,
    AbortSignal.timeout(5000),
  ]);
  const command = pluginCommands.localFileScope;
  const result = command.output.parse(
    await scope.post(
      command.name,
      {
        viewId,
        extension,
        kind: "file",
        projectIds: [mapping.projectId],
      },
      signal,
    ),
  );
  const project = result.projects.find((p) => p.id === mapping.projectId);
  if (
    result.memberId !== source.memberId ||
    result.workspaceId !== source.workspaceId ||
    result.documentUri !== uri ||
    !project ||
    project.repository.toLowerCase() !== mapping.repository.toLowerCase() ||
    uri !==
      `ws-file://${project.identifier}/${sourcePath.split("/").map(encodeURIComponent).join("/")}` ||
    !result.types.some(
      (type) => type.kind === "file" && type.extension === extension,
    )
  )
    throw forbidden();

  if (approvals) {
    const { pluginId, releaseId } = verifiedInstallation(viewId);
    const item = installed.parse(
      await scope.post(pluginCommands.get.name, { pluginId }, signal),
    );
    if (
      item.id !== pluginId ||
      item.activeReleaseId !== releaseId ||
      item.status !== "enabled"
    )
      throw forbidden();
    if (
      !approvals.some(
        (row) => row.plugin === item.name && row.version === item.version,
      )
    )
      throw unsupported();
  }
  scope.check(viewId);
  checkSession();
}
