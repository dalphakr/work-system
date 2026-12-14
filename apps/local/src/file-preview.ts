import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { safePath } from "./projects.ts";

export function sizeLimit(path: string) {
  if (/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(path))
    return 20 * 1024 ** 2;
  if (/\.pdf$/i.test(path)) return 50 * 1024 ** 2;
  if (/\.(mp[34]|wav|m4[av]|ogg|flac|mov|webm)$/i.test(path))
    return 100 * 1024 ** 2;
  return 2 * 1024 ** 2;
}
export async function previewCommand(
  name: string,
  root: string,
  path: string,
  input: unknown,
) {
  const full = safePath(root, path);
  if ((await realpath(dirname(full)).catch(() => null)) !== dirname(full))
    throw new LocalError("not_found", "File not found.", 404);
  const info = await lstat(full).catch(() => {
    throw new LocalError("not_found", "File not found.", 404);
  });
  const stamp = (s: typeof info) =>
    [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join("-");
  const snapshot = {
    size: info.size,
    stamp: stamp(info),
    regular: info.isFile(),
    tooLarge: info.size > sizeLimit(path),
  };
  if (name === "local.files.info") return snapshot;
  const read = z
    .object({
      offset: z.number().int().nonnegative(),
      length: z
        .number()
        .int()
        .min(1)
        .max(512 * 1024),
      stamp: z.string(),
    })
    .parse(input);
  if (!snapshot.regular || snapshot.tooLarge)
    throw new LocalError("unsupported_file", "Preview is unavailable.", 400);
  const handle = await open(
    full,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || stamp(actual) !== read.stamp)
      throw new LocalError("file_changed", "File changed while loading.", 409);
    const out = Buffer.alloc(
      Math.min(read.length, Math.max(0, actual.size - read.offset)),
    );
    const { bytesRead } = await handle.read(out, 0, out.length, read.offset);
    if (stamp(await handle.stat()) !== read.stamp)
      throw new LocalError("file_changed", "File changed while loading.", 409);
    return { data: out.subarray(0, bytesRead).toString("base64") };
  } finally {
    await handle.close();
  }
}
