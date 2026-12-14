import { DatabaseSync } from "node:sqlite";
import { gatewayDatabases, storedString } from "./webkit-local-storage.mjs";

export async function legacyShell(key, root) {
  for (const { path } of await gatewayDatabases(root)) {
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const value = storedString(db, key);
      if (value === undefined) continue;
      const layout = JSON.parse(value);
      if (Array.isArray(layout.tabs) && layout.frames?.[layout.focus])
        return { key, value };
    } catch {
      /* Skip incomplete or incompatible WebKit databases. */
    } finally {
      db?.close();
    }
  }
  return null;
}
