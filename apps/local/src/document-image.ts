import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { checkSession, lifetime } from "./lifetime.ts";

const imageFormats = new Map(
  Object.entries({
    png: "png",
    jpg: "jpeg",
    jpeg: "jpeg",
    gif: "gif",
    webp: "webp",
    bmp: "bmp",
    svg: "svg",
    avif: "avif",
    ico: "ico",
  }),
);
const mimeFormats = new Map(
  Object.entries({
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
    "image/avif": "avif",
    "image/x-icon": "ico",
    "image/vnd.microsoft.icon": "ico",
  }),
);
export const imageInput = z.object({
  data: z.base64().min(1),
  mimeType: z.string(),
  originalName: z.string().min(1).optional(),
});
const invalid = () =>
  new LocalError("invalid_image", "Choose a valid image file.");
const run = promisify(execFile);
function pastedName(now: Date, extension: string) {
  const fields = [
    now.getFullYear(),
    now.getMonth() + 1,
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
  ];
  return `Pasted image ${fields.map((n) => String(n).padStart(2, "0")).join("")}.${extension}`;
}
async function decodeImage(
  dir: string,
  format: string,
  data: string,
  purpose: "preserve" | "convert" | "inspect",
) {
  const input = join(dir, `input.${format}`);
  await writeFile(input, Buffer.from(data, "base64"), {
    flag: "wx",
    mode: 0o600,
  });
  const options = {
    signal: lifetime.getStore(),
    timeout: 30000,
    maxBuffer: 65536,
  };
  try {
    const { stdout } = await run(
      "/usr/bin/sips",
      ["-g", "format", "-g", "pixelWidth", "-g", "pixelHeight", input],
      options,
    );
    if (
      !stdout.includes(`format: ${format}\n`) ||
      !/pixelWidth: [1-9]\d*/.test(stdout) ||
      !/pixelHeight: [1-9]\d*/.test(stdout)
    )
      throw invalid();
    if (purpose === "inspect") {
      const thumbnail = join(dir, "probe.png");
      await run(
        "/usr/bin/sips",
        ["-z", "1", "1", "-s", "format", "png", input, "--out", thumbnail],
        options,
      );
      const probe = await readFile(thumbnail);
      if (
        probe.length < 33 ||
        !probe.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
        probe.readUInt32BE(16) !== 1 ||
        probe.readUInt32BE(20) !== 1
      )
        throw invalid();
      return input;
    }
    if (purpose === "preserve" || format === "png") return input;
    const output = join(dir, "converted.png");
    await run(
      "/usr/bin/sips",
      ["-s", "format", "png", input, "--out", output],
      options,
    );
    return output;
  } catch {
    checkSession();
    throw invalid();
  }
}
async function checkedFolder(path: string) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
    throw new LocalError(
      "invalid_path",
      "Use a folder in the connected project.",
    );
}
function imageName(
  args: z.output<typeof imageInput>,
  preserveFormat: boolean,
  now: Date,
) {
  const format = mimeFormats.get(args.mimeType);
  if (!format) throw invalid();
  const pastedExtension = format === "jpeg" ? "jpg" : format;
  const name =
    args.originalName ??
    pastedName(now, preserveFormat ? pastedExtension : "png");
  const extension = extname(name);
  if (
    name.startsWith(".") ||
    /[\\/:]/.test(name) ||
    Array.from(name).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
    ) ||
    Buffer.byteLength(name) > 255 ||
    (args.originalName &&
      imageFormats.get(extension.slice(1).toLowerCase()) !== format)
  )
    throw invalid();
  return { name, extension, format };
}

// Decode a thumbnail for validation. PB-17 stores the original input bytes.
export async function inspectAssetImage(
  args: z.output<typeof imageInput>,
  now: Date,
  inspectionDir: string,
) {
  await mkdir(inspectionDir, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(inspectionDir, "image-"));
  try {
    const { name, format } = imageName(args, true, now);
    await decodeImage(dir, format, args.data, "inspect");
    return name;
  } catch (error) {
    if (error instanceof LocalError && error.code === "invalid_image")
      throw new LocalError("invalid_input", "Unsupported image format.");
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function saveDocumentImage(
  input: unknown,
  projectsDir: string,
  document: () => Promise<{ path: string; root: string }>,
) {
  const args = imageInput.parse(input);
  const { name, extension, format } = imageName(args, false, new Date());
  const { path, root } = await document();
  const folder = join(dirname(path), "assets");
  const unchanged = async () => {
    const current = await document();
    if (current.path !== path || current.root !== root)
      throw new LocalError("conflict", "The document source changed.", 409);
  };
  const dir = await mkdtemp(join(tmpdir(), "work-system-image-"));
  const temp = join(folder, `.ws-image-${randomUUID()}`);
  let staged = false,
    created = false,
    stored = false;
  let lock: { close(): void } | undefined;
  try {
    const ready = await decodeImage(
      dir,
      format,
      args.data,
      args.originalName ? "preserve" : "convert",
    );
    // Other working-copy writers take the same lock, so the checks below stay
    // valid until the image is linked into place.
    // Loaded here because the plugin modules import this file at startup.
    const { workingCopyLock } = await import("./plugins/file-transaction.ts");
    lock = await workingCopyLock(projectsDir, root);
    await unchanged();
    await checkedFolder(dirname(path));
    try {
      await mkdir(folder);
      created = true;
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
    }
    await checkedFolder(folder);
    await copyFile(ready, temp, constants.COPYFILE_EXCL);
    staged = true;
    const stem = name.slice(0, -extension.length);
    for (let suffix = 0; ; suffix++) {
      const leaf = suffix ? `${stem} ${suffix}${extension}` : name;
      if (Buffer.byteLength(leaf) > 255) throw invalid();
      await unchanged();
      await checkedFolder(folder);
      checkSession();
      try {
        await link(temp, join(folder, leaf));
        stored = true;
        return { relativePath: `assets/${leaf}` };
      } catch (e) {
        if (!(e instanceof Error && "code" in e && e.code === "EEXIST"))
          throw e;
      }
    }
  } finally {
    try {
      if (
        (staged || created) &&
        (await realpath(folder).catch(() => null)) === folder
      ) {
        if (staged) await rm(temp, { force: true });
        if (created && !stored) await rmdir(folder).catch(() => {});
      }
    } finally {
      lock?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}
