import {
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
import {
  pluginCommands as commands,
  pluginFileType,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { assertPathNamesWithinLimit } from "../file-operations.ts";
import { LocalError } from "../http.ts";
import { checkSession, git } from "../lifetime.ts";
import { type Projects, safePath } from "../projects.ts";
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
  extension: pluginFileType.shape.extension,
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
  const leaf = `${args.name}.${args.extension}`;
  assertPathNamesWithinLimit(leaf);
  const { root } = await projects.resolve(args.projectId);
  const parent = args.folder ? safePath(root, args.folder) : root;
  const path = args.folder ? `${args.folder}/${leaf}` : leaf,
    target = safePath(root, path);
  const check = async () => {
    if (
      (await projects.resolve(args.projectId)).root !== root ||
      (await currentBranch(root)) !== args.expectedBranch
    )
      throw conflict();
    if (
      (await realpath(parent).catch(() => null)) !== parent ||
      !(await lstat(parent)).isDirectory()
    )
      throw new LocalError(
        "folder_missing",
        "Choose an existing folder in this project.",
        404,
      );
    checkSession();
  };
  const read = async () => {
    if (args.source === "dev") {
      if (!dev)
        throw new LocalError("not_found", "Dev plugin is unavailable.", 404);
      return dev.template(
        args.projectId,
        args.pluginId,
        args.releaseId,
        args.extension,
      );
    }
    const cmd = commands.getTemplate;
    const value = cmd.output.parse(
      await post(cmd.name, {
        projectId: args.projectId,
        kind: "folder",
        extension: args.extension,
        pluginId: args.pluginId,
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
  const lock = await workingCopyLock(projects.dir, root);
  try {
    await check();
    if (await stat(target)) throw collision();
    const stage = await mkdtemp(join(parent, ".ws-template-"));
    let claim: Awaited<ReturnType<typeof stat>> = null;
    let installed = false;
    try {
      for (const f of files) {
        const file = safePath(stage, f.path),
          bytes = Buffer.from(f.data, "base64");
        if (bytes.toString("base64") !== f.data)
          throw new LocalError("invalid_template", "Invalid template file.");
        await mkdir(dirname(file), { recursive: true });
        checkSession();
        await writeFile(file, bytes, { flag: "wx" });
      }
      // Release IDs name immutable packages. Reconfirm activation, target access, branch and mapping.
      await read();
      await check();
      try {
        await mkdir(target);
      } catch (e) {
        if (e instanceof Error && "code" in e && e.code === "EEXIST")
          throw collision();
        throw e;
      }
      claim = await stat(target);
      checkSession();
      if (args.source === "dev")
        dev?.checkTemplate(args.pluginId, args.releaseId);
      await rename(stage, target);
      installed = true;
      return { path };
    } finally {
      if (!installed && (await realpath(parent).catch(() => null)) === parent) {
        await rm(stage, { recursive: true, force: true });
        const current = await stat(target);
        if (claim && current?.ino === claim.ino && current.dev === claim.dev)
          await rmdir(target).catch(() => {});
      }
    }
  } finally {
    lock.close();
  }
}
