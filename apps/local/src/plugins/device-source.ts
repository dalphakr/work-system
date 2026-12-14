import { Buffer } from "node:buffer";
import {
  type catalogDevice,
  pluginCommands,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "../http.ts";
import type { PrivateSync } from "../sync.ts";
import { deviceMember } from "./device-cache.ts";

const deviceRuntime = pluginCommands.deviceRuntime;
export type DeviceRelease = z.output<typeof deviceRuntime.output>;
export const packageFiles = z.object({
  files: z.array(z.object({ path: z.string(), data: z.base64() })),
});
export class DeviceSource {
  private readonly session: PrivateSync;
  private readonly device: z.output<typeof catalogDevice>;
  private readonly signal: AbortSignal;
  constructor(session: PrivateSync, signal: AbortSignal) {
    this.session = session;
    this.device = session.db.sessions.delivery.catalogDevice();
    this.signal = signal;
  }
  async current(pluginId: string) {
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(10000)]);
    const me = z
      .object({
        workspace: z.object({ id: z.string() }),
        member: deviceMember,
      })
      .parse(await this.session.post("me.get", {}, signal));
    if (
      me.member.id !== this.session.ownerId ||
      me.workspace.id !== this.session.workspace
    )
      throw new LocalError(
        "forbidden",
        "The desktop registration changed.",
        403,
      );
    const release = deviceRuntime.output.parse(
      await this.session.post(
        deviceRuntime.name,
        { pluginId, ...this.device },
        signal,
      ),
    );
    if (release.pluginId !== pluginId)
      throw new LocalError("forbidden", "The installation changed.", 403);
    return { release, member: me.member };
  }
  async report(
    pluginId: string,
    releaseId: string,
    tools: import("@work-system/plugin-runtime").Tool[],
  ) {
    const command = pluginCommands.deviceCatalog;
    command.output.parse(
      await this.session.post(
        command.name,
        { pluginId, releaseId, ...this.device, tools },
        AbortSignal.any([this.signal, AbortSignal.timeout(10000)]),
      ),
    );
  }
  async download(release: DeviceRelease) {
    const url = new URL(release.downloadUrl, this.session.origin);
    if (url.origin !== this.session.origin || url.username || url.password)
      throw new LocalError(
        "invalid_plugin",
        "The package must come from this workspace.",
      );
    const response = await fetch(url, {
      headers: {
        Cookie: this.session.cookie,
        "X-Work-System-Device-Id": this.device.deviceId,
        "X-Work-System-Device-Key": this.device.deviceKey,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(60000)]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new LocalError(
        response.status === 409 ? "release_changed" : "plugin_unavailable",
        "The current device package could not be downloaded.",
        response.status,
      );
    }
    // A 100 MiB package expands to base64 plus JSON paths.
    const limit = 144 * 1024 * 1024;
    const reader = response.body.getReader(),
      parts: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          await reader.cancel();
          throw new LocalError(
            "invalid_plugin",
            "The package exceeds the size limit.",
          );
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return packageFiles.parse(
      JSON.parse(Buffer.concat(parts, bytes).toString("utf8")),
    ).files;
  }
}
