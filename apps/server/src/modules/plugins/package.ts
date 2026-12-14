import {
  PluginRuntimeError,
  prepare as preparePackage,
} from "@work-system/plugin-runtime";
import { CommandError } from "../../registry.ts";

export {
  appVisible,
  type Bundle,
  type Catalog,
  catalog,
  entrypoints,
  resourceCsp,
  type Tool,
  uiTemplates,
} from "@work-system/plugin-runtime";

export function pluginError(error: unknown) {
  if (!(error instanceof PluginRuntimeError)) return error;
  const status = {
    invalid_plugin: 422,
    plugin_unavailable: 503,
    plugin_timeout: 504,
  }[error.code];
  return new CommandError(error.code, error.message, status);
}
export function invalid(reason: string): never {
  throw new CommandError("invalid_plugin", reason, 422);
}
export function prepare(files: Parameters<typeof preparePackage>[0]) {
  try {
    return preparePackage(files);
  } catch (error) {
    throw pluginError(error);
  }
}
