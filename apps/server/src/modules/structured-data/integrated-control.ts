// A user-owned integrated installation trusts its host operator. Accept only the
// launcher's inherited local socket, alongside its independent boot and overlay
// lifetimes. This is not a managed-service attestation.
import { fstatSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { Socket } from "node:net";
import { dirname, join } from "node:path";
import { z } from "zod";
import { prematureReadControl } from "./managed-launch.ts";
import type { inheritedOverlayLifetime } from "./overlay-lifetime.ts";

type Lifetime = NonNullable<
  Awaited<ReturnType<typeof inheritedOverlayLifetime>>
>;

export async function inheritedIntegratedControl(
  dataDir: string,
  code: string,
  lifetime: Lifetime | undefined,
) {
  const fd = process.env.WORK_SYSTEM_INTEGRATED_CONTROL_FD;
  delete process.env.WORK_SYSTEM_INTEGRATED_CONTROL_FD;
  if (fd === undefined) return;
  if (
    fd !== "5" ||
    process.platform !== "darwin" ||
    !process.getuid?.() ||
    !lifetime ||
    process.env.DATABASE_URL ||
    !fstatSync(5).isSocket()
  )
    throw Error("Invalid integrated control channel.");
  const socket = new Socket({ fd: 5, readable: true, writable: true });
  socket.once("error", () => socket.destroy());
  socket.once("data", prematureReadControl);
  lifetime.signal.addEventListener("abort", () => socket.destroy(), {
    once: true,
  });
  try {
    if (socket.remoteFamily || lifetime.signal.aborted)
      throw Error("Integrated control is not local.");
    const runtime = dirname(dirname(dirname(dirname(dirname(code)))));
    const dist = join(runtime, "server/apps/server/dist");
    const releaseFile = join(dist, "release.json");
    if (
      code !== join(runtime, "server/apps/server/src/start.mjs") ||
      (await realpath(code)) !== code ||
      process.env.WORK_SYSTEM_RELEASE_FILE !== releaseFile ||
      (await realpath(releaseFile)) !== releaseFile
    )
      throw Error("Unexpected integrated server release.");
    const profile = dirname(dirname(dataDir));
    const active = join(profile, "write-overlays/active");
    const owner = z
      .object({ generation: z.string(), launcher: z.number() })
      .parse(JSON.parse(await readFile(join(active, "owner.json"), "utf8")));
    if (
      owner.generation !== lifetime.generation ||
      owner.launcher !== process.ppid
    )
      throw Error("Integrated launcher generation does not match.");
    const catalogFile = join(dist, "included-plugins/index.json");
    if ((await realpath(catalogFile)) !== catalogFile)
      throw Error("Unexpected integrated catalog.");
    const { commit } = z
      .object({ commit: z.string().regex(/^[a-f0-9]{40}$/) })
      .parse(JSON.parse(await readFile(catalogFile, "utf8")));
    const { build } = z
      .object({ build: z.string() })
      .parse(JSON.parse(await readFile(releaseFile, "utf8")));
    if (build !== commit.slice(0, 12))
      throw Error("Integrated release and catalog differ.");
    return { socket, release: commit, generation: lifetime.generation };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
