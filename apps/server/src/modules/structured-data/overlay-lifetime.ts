// This pipe bounds the lifetime of disposable resources. It grants no SQL role
// and does not activate QueryRuntime.
import { fstatSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { Socket } from "node:net";
import { dirname, join } from "node:path";
import { generationWriteOverlay } from "@work-system/db/write-overlay";

export async function inheritedOverlayLifetime(
  dataDir: string,
  integrated: boolean,
) {
  const descriptor = process.env.WORK_SYSTEM_OVERLAY_LIFETIME_FD;
  delete process.env.WORK_SYSTEM_OVERLAY_LIFETIME_FD;
  if (!integrated || descriptor !== "4" || process.env.DATABASE_URL) return;
  if (!fstatSync(4).isSocket())
    throw Error("Expected the overlay lifetime socket.");
  const socket = new Socket({ fd: 4, readable: true, writable: true });
  const parent = new AbortController();
  const retire = () => {
    parent.abort();
    socket.destroy();
  };
  socket.once("error", retire);
  socket.once("close", retire);
  socket.once("end", retire);
  try {
    const generation = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => retire(), 10000);
      const fail = () => {
        clearTimeout(timer);
        reject(Error("Overlay launcher disconnected."));
      };
      parent.signal.addEventListener("abort", fail, { once: true });
      let input = "";
      function receive(chunk: Buffer) {
        input += chunk.toString("latin1");
        if (!/^[0-9a-f]{0,32}\n?$/.test(input) || input.length > 33)
          return retire();
        if (input.endsWith("\n")) {
          if (input.length !== 33) return retire();
          clearTimeout(timer);
          parent.signal.removeEventListener("abort", fail);
          socket.off("data", receive);
          socket.on("data", retire);
          resolve(input.trimEnd());
        }
      }
      socket.on("data", receive);
    });
    const profile = dirname(dirname(await realpath(dataDir)));
    const folder = join(profile, "write-overlays", "active", generation);
    const stat = await lstat(folder);
    if (
      !stat.isDirectory() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o700 ||
      (await realpath(folder)) !== folder ||
      (await realpath(dataDir)) !== join(profile, "db", "first") ||
      (await readFile(join(dirname(folder), "server.pid"), "utf8")) !==
        String(process.pid)
    )
      throw Error("Overlay generation mismatch.");
    const overlay = generationWriteOverlay(folder);
    const close = () => {
      retire();
      return overlay.close();
    };
    parent.signal.addEventListener(
      "abort",
      () => void overlay.close().catch(() => {}),
      { once: true },
    );
    if (parent.signal.aborted) {
      await close();
      throw Error("Overlay launcher disconnected.");
    }
    return { overlay, generation, signal: parent.signal, close };
  } catch (error) {
    retire();
    throw error;
  }
}
