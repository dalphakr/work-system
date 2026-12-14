type ErrorCode = "invalid_plugin" | "plugin_unavailable" | "plugin_timeout";
export class PluginRuntimeError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "PluginRuntimeError";
    this.code = code;
  }
}
