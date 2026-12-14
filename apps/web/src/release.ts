import type { accountCommands } from "@work-system/protocol/account";

export type ServerInfo = ReturnType<
  typeof accountCommands.getInfo.output.parse
>;
type ClientRelease = { version: string; build: string };

export function webUpdate(client: ClientRelease, server: ServerInfo) {
  // Older servers report 0.1 without a patch or build.
  const current = client.version.split(".").map(BigInt);
  const minimum = server.minClientVersion.split(".").map(BigInt);
  for (let part = 0; part < 3; part++) {
    const a = current[part] ?? 0n,
      b = minimum[part] ?? 0n;
    if (a < b) return "required";
    if (a > b) break;
  }
  return server.build && server.build !== client.build
    ? "available"
    : "current";
}

export function isChunkFailure(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === "ChunkLoadError" ||
      /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css for|loading chunk [\w-]+ failed/i.test(
        error.message,
      ))
  );
}

export function releaseConnection(
  check: () => void,
  onReconnect: () => void,
  clock: Pick<Window, "setInterval" | "clearInterval">,
) {
  let connectedBefore = false;
  let interval: number | undefined;
  const close = () => {
    clock.clearInterval(interval);
    interval = undefined;
  };
  return {
    open() {
      close();
      if (connectedBefore) {
        check();
        onReconnect();
      }
      connectedBefore = true;
      interval = clock.setInterval(check, 30 * 60_000);
    },
    close,
  };
}

export function nativeCompatibility(app: ClientRelease, info: ServerInfo) {
  if (webUpdate(app, info) === "required") return "client";
  const [appMajor, appMinor] = app.version.split(".").map(BigInt);
  const [serverMajor, serverMinor] = info.version.split(".").map(BigInt);
  if (
    appMajor !== undefined &&
    serverMajor !== undefined &&
    (appMajor > serverMajor ||
      (appMajor === 0n &&
        serverMajor === 0n &&
        (appMinor ?? 0n) > (serverMinor ?? 0n)))
  )
    return "server";
  return "compatible";
}
