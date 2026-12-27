import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { validFileTemplate } from "@work-system/plugin-runtime";
import {
  pluginCommands as commands,
  pluginFileType,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { fileStamp, verifyProjectFileAccess } from "../file-access.ts";
import {
  assertPathNamesWithinLimit,
  withFileParents,
} from "../file-operations.ts";
import { LocalError } from "../http.ts";
import { checkSession, git } from "../lifetime.ts";
import { type Projects, safePath, verifyRemote } from "../projects.ts";
import type { DevRegistry } from "./dev-registry.ts";
import type { ServerCommand } from "./file-scope.ts";
import { absent, conflict, workingCopyLock } from "./file-transaction.ts";

const currentBranch = async (root: string) =>
  (await git(root, "branch", "--show-current")).trimEnd() ||
  (await git(root, "rev-parse", "HEAD")).trimEnd();
export async function customFileLocations(projects: Projects, input: unknown) {
  const wanted = new Set(
    z.object({ projectIds: z.array(z.string()) }).parse(input).projectIds,
  );
  const result: { projectId: string; branch: string }[] = [];
  for (const { projectId } of await projects.listMappings()) {
    if (!wanted.has(projectId)) continue;
    try {
      const { root } = await projects.resolve(projectId);
      result.push({ projectId, branch: await currentBranch(root) });
    } catch (error) {
      if (
        !(
          error instanceof LocalError &&
          ["folder_missing", "not_connected"].includes(error.code)
        )
      )
        throw error;
    }
  }
  return { projects: result };
}
const create = z.object({
  projectId: z.string().min(1),
  folder: z.union([z.literal(""), relativeFilePath]),
  name: relativeFilePath.refine(
    (n) => n === n.trim() && !n.includes("/") && !n.includes(":"),
  ),
  kind: pluginFileType.shape.kind.default("folder"),
  extension: z.string().regex(/^[a-zA-Z0-9]{1,20}$/),
  expectedMemberId: z.string().min(1).optional(),
  expectedWorkspaceId: z.string().min(1).optional(),
  expectedHead: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .nullable()
    .optional(),
  createParents: z.boolean().optional(),
  useDefault: z.boolean().optional(),
  pluginId: z.uuid(),
  releaseId: z.uuid(),
  source: z.enum(["installed", "dev"]),
  expectedBranch: z.string().min(1),
});
const collision = () =>
  new LocalError(
    "already_exists",
    "A file with this name already exists.",
    409,
  );
const stat = (path: string) =>
  lstat(path, { bigint: true }).catch((e) => {
    if (absent(e)) return null;
    throw e;
  });

export async function createCustomFile(
  projects: Projects,
  post: ServerCommand,
  input: unknown,
  dev?: DevRegistry,
) {
  const args = create.parse(input);
  const extension = args.extension.toLowerCase();
  const leaf = `${args.name}.${args.extension}`;
  const { root, m } = await projects.resolve(args.projectId);
  const parent = args.folder ? safePath(root, args.folder) : root;
  const path = args.folder ? `${args.folder}/${leaf}` : leaf,
    target = safePath(root, path);
  assertPathNamesWithinLimit(path);
  const check = async () => {
    const current = await projects.resolve(args.projectId);
    if (current.root !== root || current.m.repository !== m.repository)
      throw conflict();
    await verifyRemote(m);
    if (
      (await currentBranch(root)) !== args.expectedBranch ||
      (args.expectedHead !== undefined &&
        (await git(root, "rev-parse", "--verify", "HEAD").then(
          (s) => s.trim(),
          () => null,
        )) !== args.expectedHead)
    )
      throw conflict();
    checkSession();
  };
  const folderIdentity = async (folder: string) => {
    const info = await stat(folder);
    if (
      !info?.isDirectory() ||
      (await realpath(folder).catch(() => null)) !== folder
    )
      throw new LocalError(
        "folder_missing",
        "Choose an existing folder in this project.",
        404,
      );
    return [info.dev, info.ino].join(":");
  };
  const read = async () => {
    if (args.source === "dev") {
      if (!dev)
        throw new LocalError("not_found", "Dev plugin is unavailable.", 404);
      return dev.template(
        args.projectId,
        args.pluginId,
        args.releaseId,
        extension,
        args.kind,
      );
    }
    if (args.kind === "file" || args.expectedWorkspaceId) {
      const member = args.expectedMemberId ?? dev?.scope.member;
      if (!member)
        throw new LocalError("forbidden", "The desktop account changed.", 403);
      await verifyProjectFileAccess(
        post,
        member,
        args.expectedWorkspaceId ?? dev?.workspace,
        m,
        true,
      );
    }
    const cmd = commands.getTemplate;
    const value = cmd.output.parse(
      await post(cmd.name, {
        projectId: args.projectId,
        kind: args.kind,
        extension,
        pluginId: args.useDefault ? undefined : args.pluginId,
        releaseId: args.releaseId,
      }),
    );
    if (
      value.pluginId !== args.pluginId ||
      value.releaseId !== args.releaseId ||
      !value.files.length
    )
      throw conflict();
    return value.files;
  };
  const files = await read();
  const single = args.kind === "file";
  const invalid = () =>
    new LocalError("invalid_template", "Invalid template file.");
  if (!files.length || (single && files.length !== 1)) throw invalid();
  const publish = async () => {
    const parentId = await folderIdentity(parent);
    if (await stat(target)) throw collision();
    const stage = await mkdtemp(join(parent, ".ws-template-"));
    const stageId = await folderIdentity(stage);
    const staged = join(stage, "document");
    let claim: Awaited<ReturnType<typeof stat>> = null;
    let installed = false;
    try {
      for (const f of files) {
        const file = single ? staged : safePath(stage, f.path);
        const bytes = Buffer.from(f.data, "base64");
        if (
          bytes.toString("base64") !== f.data ||
          (single && !validFileTemplate(extension, f.path, bytes))
        )
          throw invalid();
        if (!single) await mkdir(dirname(file), { recursive: true });
        checkSession();
        await writeFile(file, bytes, { flag: "wx", mode: 0o644 });
      }
      const stamp = single
        ? fileStamp(await lstat(staged, { bigint: true }))
        : undefined;
      // Recheck access, release, working copy and staged identity after the
      // server round trip. No destination is opened for writing.
      const active = await read();
      if (
        files.length !== active.length ||
        files.some(
          (f, i) => f.path !== active[i]?.path || f.data !== active[i]?.data,
        )
      )
        throw conflict();
      await check();
      if (
        (await folderIdentity(parent)) !== parentId ||
        (await folderIdentity(stage)) !== stageId
      )
        throw conflict();
      if (single && fileStamp(await lstat(staged, { bigint: true })) !== stamp)
        throw conflict();
      checkSession();
      if (args.source === "dev")
        dev?.checkTemplate(args.pluginId, args.releaseId);
      try {
        if (single) {
          // A hard link publishes the complete bytes with no replacement,
          // even when a different process wins the final name.
          await link(staged, target);
        } else {
          await mkdir(target);
          claim = await stat(target);
          if (!claim?.isDirectory()) throw conflict();
          checkSession();
          await rename(stage, target);
        }
      } catch (e) {
        if (
          e instanceof Error &&
          "code" in e &&
          (e.code === "EEXIST" || e.code === "ENOTEMPTY")
        )
          throw collision();
        throw e;
      }
      installed = true;
      return { path };
    } finally {
      if (
        (single || !installed) &&
        (await folderIdentity(parent).catch(() => null)) === parentId
      ) {
        if ((await folderIdentity(stage).catch(() => null)) === stageId)
          await rm(stage, { recursive: true, force: true });
        if (claim) {
          const current = await stat(target);
          if (current?.ino === claim.ino && current.dev === claim.dev)
            await rmdir(target).catch(() => {});
        }
      }
    }
  };
  const lock = await workingCopyLock(projects.dir, root);
  try {
    await check();
    return await (args.createParents
      ? withFileParents(root, path, publish)
      : publish());
  } finally {
    lock.close();
  }
}
