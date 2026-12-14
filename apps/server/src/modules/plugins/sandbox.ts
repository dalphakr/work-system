import { homedir } from "node:os";
import { join, resolve } from "node:path";
export const dataRoot = () =>
  resolve(process.env.WORK_SYSTEM_DATA_DIR ?? join(homedir(), ".work-system"));
export const runtimeRoot = () => join(dataRoot(), "plugin-runtime");
