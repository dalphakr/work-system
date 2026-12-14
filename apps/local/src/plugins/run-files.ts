import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import type { HostRequestHandler } from "@work-system/plugin-runtime";
import {
  pluginSqliteExecResult,
  pluginSqliteQueryResult,
  pluginSqliteRequest,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { relativePath, safePath, verifyParent } from "../projects.ts";
import { runCustomFileSqlite } from "./custom-file-sqlite.ts";
import type { PluginFileScope } from "./file-scope.ts";

/** Sent as _meta["work-system/run"] so a device tool can find the run's project files. */
export type RunContext = { projectId: string | null; cwd: string };

const appendInput = z.object({
  callId: z.uuid(),
  path: relativePath,
  text: z.string().max(256 * 1024),
});
const sqliteInput = pluginSqliteRequest.extend({ callId: z.uuid() });

type ViewCall = { pluginId: string; viewId: string; scope: PluginFileScope };
// Screen tool calls in flight, shared by the installed and development
// plugin processes. The callId reaches the plugin in _meta["openai/resource"].
const viewCalls = new Map<string, ViewCall>();

/**
 * 07 CF-24: a device plugin server runs in a sandbox that cannot open the
 * working copy. While a screen's tool call is in flight, the server runs SQL
 * on the screen's custom file through the host, which applies the same checks
 * as the screen's own sqlite.query and sqlite.exec (CF-23).
 */
export async function duringViewCall<T>(
  call: ViewCall,
  run: (callId: string) => Promise<T>,
) {
  const callId = randomUUID();
  viewCalls.set(callId, call);
  try {
    return await run(callId);
  } finally {
    viewCalls.delete(callId);
  }
}

/**
 * Device plugins run in a sandbox that cannot reach project files. While a tool call
 * from an Agent run is in flight, the plugin asks the host to write inside that run's
 * working folder, and the host checks the folder it recorded for the call.
 */
export class RunFiles {
  private readonly calls = new Map<string, { pluginId: string; cwd: string }>();
  async during<T>(
    pluginId: string,
    run: RunContext,
    call: (run: RunContext & { callId: string }) => Promise<T>,
  ) {
    const callId = randomUUID();
    this.calls.set(callId, { pluginId, cwd: run.cwd });
    try {
      return await call({ ...run, callId });
    } finally {
      this.calls.delete(callId);
    }
  }
  handler(pluginId: string): HostRequestHandler {
    return (method, params) => {
      if (method === "work-system/files/append")
        return this.append(pluginId, params);
      if (method === "work-system/sqlite.query")
        return this.sqlite(pluginId, "local.customFile.sqliteQuery", params);
      if (method === "work-system/sqlite.exec")
        return this.sqlite(pluginId, "local.customFile.sqliteExec", params);
      return undefined;
    };
  }
  private async sqlite(
    pluginId: string,
    name: "local.customFile.sqliteQuery" | "local.customFile.sqliteExec",
    params: unknown,
  ) {
    const input = sqliteInput.safeParse(params);
    if (!input.success)
      throw new LocalError("invalid_input", "Enter a SQLite request.");
    const { callId, ...request } = input.data;
    const call = viewCalls.get(callId);
    if (call?.pluginId !== pluginId)
      throw new LocalError(
        "forbidden",
        "The file can be used only during the screen's tool call.",
        403,
      );
    const result = await runCustomFileSqlite(call.scope, name, {
      ...request,
      viewId: call.viewId,
    });
    return name === "local.customFile.sqliteExec"
      ? pluginSqliteExecResult.parse(result)
      : pluginSqliteQueryResult.parse(result);
  }
  private async append(pluginId: string, params: unknown) {
    const input = appendInput.safeParse(params);
    if (!input.success)
      throw new LocalError("invalid_request", "Enter a project file path.");
    const call = this.calls.get(input.data.callId);
    if (call?.pluginId !== pluginId)
      throw new LocalError(
        "forbidden",
        "Project files can be written only during the tool call.",
        403,
      );
    const root = await realpath(call.cwd).catch(() => {
      throw new LocalError("not_found", "The run's working folder is missing.");
    });
    const file = safePath(root, input.data.path);
    // The parent must already exist inside the folder without crossing a link.
    await verifyParent(root, file).catch(() => {
      throw new LocalError(
        "invalid_path",
        "This folder is not in the project.",
      );
    });
    const handle = await open(
      file,
      constants.O_WRONLY |
        constants.O_APPEND |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o644,
    ).catch(() => {
      throw new LocalError("invalid_path", "This file cannot be written.");
    });
    try {
      if (!(await handle.stat()).isFile())
        throw new LocalError("invalid_path", "This file cannot be written.");
      // One write call keeps a short line whole when calls overlap.
      await handle.write(input.data.text);
    } finally {
      await handle.close();
    }
    return {};
  }
}
