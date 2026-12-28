import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  linkSync,
  lstatSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import {
  approvedOutputs,
  checkExportView,
  unsupported,
} from "./export-policy.ts";
import {
  assertPathNamesWithinLimit,
  fileSystemFailure,
  withFileParents,
} from "./file-operations.ts";
import { LocalError, maxExportBytes } from "./http.ts";
import { checkSession, git } from "./lifetime.ts";
import {
  fileStamp,
  jobCheckout,
  openRegular,
  type PluginFileScope,
  resourceRequest,
} from "./plugins/file-scope.ts";
import { branch, id, type Mapping, safePath } from "./projects.ts";

// Only document and media outputs. In particular, don't let a guest create
// scripts, application bundles, project configuration or active web content.
const outputTypes = new Set(
  [
    "xlsx xltx csv tsv ods docx dotx odt ott fodt rtf txt md pptx potx ppsx pdf",
    "xmp dxf",
    "png apng jpg jpeg jpe webp gif bmp tif tiff ico avif heif heic jxl psd psb ora tga exr hdr qoi dpx",
    "mp3 aac wav flac aif aiff ogg opus m4a mp4 m4v mov webm mkv avi mxf srt vtt",
    "lottie otio fcpxml edl aaf omf stl glb obj",
  ].flatMap((line) => line.split(" ")),
);

// Some text and Markdown filenames are interpreted as build or agent instructions.
const reservedOutput =
  /^(?:(?:agents|claude|gemini|skill)\.md|(?:cmakelists|requirements[^/]*)\.txt)$/i;

const projectPath = relativeFilePath.refine(
  (path) =>
    !/[:\p{Cf}\p{Cc}\p{Cs}]/u.test(path) &&
    path.split("/").every((part) => {
      const name = part.normalize("NFKC").toLowerCase();
      return (
        name.trim() === name &&
        !name.startsWith(".") &&
        !name.endsWith(".") &&
        !name.includes("/") &&
        !name.includes("\\") &&
        !/\.(?:app|bundle|plugin|kext|framework|xpc|workflow|action|appex)$/.test(
          name,
        ) &&
        name !== "node_modules"
      );
    }),
);
const changed = () =>
  new LocalError(
    "file_changed",
    "The file or project folder changed. Try again.",
    409,
  );
const exists = () =>
  new LocalError(
    "already_exists",
    "A file with this name already exists.",
    409,
  );
const tooLarge = () =>
  new LocalError("too_large", "Exports cannot exceed 100 MiB.", 413);
const invalidBlob = () =>
  new LocalError("invalid_input", "Expected standard base64 file data.");

async function writeBlob(handle: FileHandle, blob: string) {
  // Validate canonical padding and alphabet in bounded chunks. Node's base64
  // decoder alone also accepts whitespace, URL-safe forms and truncated data.
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < blob.length; offset += chunkSize) {
    checkSession();
    const chunk = blob.slice(offset, offset + chunkSize);
    const bytes = Buffer.from(chunk, "base64");
    if (
      (offset + chunk.length < blob.length && chunk.endsWith("=")) ||
      bytes.toString("base64") !== chunk
    )
      throw invalidBlob();
    await handle.writeFile(bytes);
  }
}

function directory(path: string) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() || realpathSync(path) !== path)
    throw new LocalError(
      "invalid_path",
      "Choose a project folder without links.",
    );
  return [info.dev, info.ino, info.birthtimeNs].join(":");
}

function verifyFile(path: string, stamp: string) {
  const info = lstatSync(path, { bigint: true });
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    realpathSync(path) !== path ||
    fileStamp(info) !== stamp
  )
    throw changed();
  accessSync(path, constants.R_OK | constants.W_OK);
}

// A nested checkout or mount is not covered by the project's grant. Check
// before preparing any directories and again just before publishing.
function verifyParents(root: string, paths: string[]) {
  const device = lstatSync(root).dev;
  for (const path of paths) {
    let parent = root;
    for (const part of path.split("/").slice(0, -1)) {
      parent = join(parent, part);
      const info = lstatSync(parent, { throwIfNoEntry: false });
      if (!info) break;
      if (
        !info.isDirectory() ||
        info.dev !== device ||
        lstatSync(join(parent, ".git"), { throwIfNoEntry: false })
      )
        throw new LocalError(
          "invalid_path",
          "Choose a folder in this project.",
        );
    }
  }
}

// check-ignore exits 1 without diagnostics for a non-match. Do not accept
// malformed pathspecs, broken repositories or aborted checks as permission.
async function checkPaths(root: string, paths: string[]) {
  try {
    await git(root, "check-ignore", "--no-index", "--", ...paths);
  } catch (error) {
    if (
      error instanceof LocalError &&
      error.code === "git_failed" &&
      error.message === "Git could not complete the operation."
    )
      return;
    throw error;
  }
  throw new LocalError("ignored_file", "Choose files that are not ignored.");
}

async function exportFile(
  root: string,
  path: string,
  blob: string,
  recheck: () => Promise<void>,
) {
  const target = safePath(root, path);
  const parent = dirname(target);
  // Stage in the connected root. Moving a destination subfolder cannot move
  // the staged bytes with it or redirect cleanup into another directory.
  const connected = directory(root);
  return withFileParents(root, path, async () => {
    const folder = directory(parent);
    if (lstatSync(target, { throwIfNoEntry: false })) throw exists();
    if (directory(root) !== connected) throw changed();
    const temp = join(root, `.work-system-${randomUUID()}`);
    const handle = await open(temp, "wx", 0o600);
    try {
      const staged = await handle.stat({ bigint: true });
      const sameTemp = () => {
        const current = lstatSync(temp, {
          bigint: true,
          throwIfNoEntry: false,
        });
        return (
          current?.isFile() &&
          current.dev === staged.dev &&
          current.ino === staged.ino
        );
      };
      try {
        if (directory(root) !== connected || !sameTemp()) throw changed();
        await writeBlob(handle, blob);
        const stamp = fileStamp(await handle.stat({ bigint: true }));
        await recheck();
        if (directory(parent) !== folder || !sameTemp()) throw changed();
        verifyFile(temp, stamp);
        checkSession();
        // link is create-only even if another writer won the race after the
        // existence check. Never use rename here: it replaces existing files.
        try {
          linkSync(temp, target);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "EEXIST"
          )
            throw exists();
          throw error;
        }
        return { path };
      } finally {
        if (directory(root) === connected && sameTemp()) unlinkSync(temp);
      }
    } finally {
      await handle.close();
    }
  });
}

export async function exportProjectFile(
  root: string,
  input: unknown,
  authorize: () => Promise<void>,
  scope: PluginFileScope,
  mapping: Mapping,
) {
  const args = z
    .strictObject({
      projectId: id,
      expectedMemberId: id.optional(),
      expectedWorkspaceId: id.optional(),
      path: projectPath,
      sourcePath: projectPath,
      ...resourceRequest.shape,
      formatPolicy: z.unknown().optional(),
      jobCheckout: z.hash("sha256").optional(),
      blob: z.string(),
    })
    .parse(input);
  const paths = [args.sourcePath, args.path];
  for (const path of paths) assertPathNamesWithinLimit(path);
  const extension = extname(args.path).slice(1);
  if (
    reservedOutput.test(basename(args.path).normalize("NFKC")) ||
    !/^[a-zA-Z0-9]{1,20}$/.test(extension)
  )
    throw unsupported();
  const type = extension.toLowerCase();
  const approvals = outputTypes.has(type)
    ? undefined
    : approvedOutputs(args.formatPolicy, type);
  const verifyView = async () => {
    await checkExportView(scope, mapping, args, approvals);
    // Close the interval between destination approval and the local write.
    if (args.jobCheckout) {
      const copy = await scope.workingCopy(
        mapping.projectId,
        await scope.workspaceFor(args.viewId),
        mapping.repository,
      );
      if (copy.root !== root || (await jobCheckout(copy)) !== args.jobCheckout)
        throw changed();
    }
  };
  if (args.sourcePath === args.path) throw exists();
  if (
    args.blob.length > Math.ceil(maxExportBytes / 3) * 4 ||
    Buffer.byteLength(args.blob, "base64") > maxExportBytes
  )
    throw tooLarge();
  if (!args.blob.length || args.blob.length % 4 !== 0) throw invalidBlob();
  await verifyView();
  const source = safePath(root, args.sourcePath);
  const checkout = async () =>
    (await branch(root)) || (await git(root, "rev-parse", "HEAD")).trimEnd();
  try {
    const folder = directory(root);
    const current = await checkout();
    await checkPaths(root, paths);
    verifyParents(root, paths);
    const { file, stamp } = await openRegular(source);
    try {
      verifyFile(source, stamp);
      const recheck = async () => {
        await authorize();
        await verifyView();
        if ((await checkout()) !== current) throw changed();
        await checkPaths(root, paths);
        // A tracked path deleted from disk is still an existing project file.
        if (await git(root, "ls-files", "-z", "--cached", "--", args.path))
          throw exists();
        if (directory(root) !== folder) throw changed();
        verifyParents(root, paths);
        verifyFile(source, stamp);
        scope.check(args.viewId);
        checkSession();
      };
      return await exportFile(root, args.path, args.blob, recheck);
    } finally {
      await file.close();
    }
  } catch (error) {
    throw fileSystemFailure(error);
  }
}

export { checkPaths, directory, projectPath, verifyParents };
