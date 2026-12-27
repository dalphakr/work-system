import { readStorageJson, writeStorage } from "../../storage.ts";
import type { PluginItem } from "./gateway.ts";

// The host owns these switches. Guests receive only their own declared
// boolean values, never storage keys, other plugin settings or file data.
export function displayOptions(
  workspaceId: string,
  memberId: string,
  pluginId: string,
  options: PluginItem["displayOptions"] = [],
) {
  const storageKey =
    "work-system:display-options:" +
    JSON.stringify([workspaceId, memberId, pluginId]);
  const read = (): Record<string, boolean> => {
    const raw = readStorageJson(storageKey);
    return Object.fromEntries(
      options.map((option) => {
        const current =
          raw && typeof raw === "object" && Object.hasOwn(raw, option.key)
            ? (raw as Record<string, unknown>)[option.key]
            : undefined;
        return [
          option.key,
          typeof current === "boolean" ? current : option.default,
        ];
      }),
    );
  };
  return {
    read,
    snapshot: () => JSON.stringify(read()),
    set(key: string, value: boolean) {
      if (!options.some((option) => option.key === key)) return false;
      if (
        !writeStorage(storageKey, JSON.stringify({ ...read(), [key]: value }))
      )
        return false;
      window.dispatchEvent(new Event(storageKey));
      return true;
    },
    subscribe(changed: () => void) {
      const storage = (event: StorageEvent) => {
        if (event.key === storageKey || event.key === null) changed();
      };
      window.addEventListener(storageKey, changed);
      window.addEventListener("storage", storage);
      return () => {
        window.removeEventListener(storageKey, changed);
        window.removeEventListener("storage", storage);
      };
    },
  };
}
