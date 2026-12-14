import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { readStorage, writeStorage } from "../../storage";

// The RDB and schema the Structured Data sidebar shows, kept on the device per
// workspace registration (P-240). The RDB is kept by id so a renamed RDB stays
// chosen, and each RDB keeps its own schema.
const choiceEvent = "work-system:data-sidebar-choice";
const storedChoice = z.object({
  rdbId: z.string().optional(),
  schemas: z.record(z.string(), z.string()).default({}),
});
export type SidebarChoice = z.infer<typeof storedChoice>;

function storageKey(session: Session) {
  return JSON.stringify([
    "data-sidebar",
    session.workspace.id,
    session.member.id,
  ]);
}

function subscribe(update: () => void) {
  window.addEventListener(choiceEvent, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(choiceEvent, update);
    window.removeEventListener("storage", update);
  };
}

function parseChoice(raw: string | null): SidebarChoice {
  if (raw === null) return { schemas: {} };
  try {
    const parsed = storedChoice.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { schemas: {} };
  } catch {
    return { schemas: {} };
  }
}

export function useSidebarChoice(session: Session) {
  const key = storageKey(session);
  // The raw string is the snapshot so React compares it by value.
  const raw = useSyncExternalStore(
    subscribe,
    () => readStorage(key),
    () => null,
  );
  const choice = parseChoice(raw);
  const save = useCallback(
    (update: (current: SidebarChoice) => SidebarChoice) => {
      writeStorage(key, JSON.stringify(update(parseChoice(readStorage(key)))));
      window.dispatchEvent(new Event(choiceEvent));
    },
    [key],
  );
  const chooseDatabase = useCallback(
    (rdbId: string) => save((current) => ({ ...current, rdbId })),
    [save],
  );
  const chooseSchema = useCallback(
    (rdbId: string, schema: string) =>
      save((current) => ({
        ...current,
        schemas: { ...current.schemas, [rdbId]: schema },
      })),
    [save],
  );
  return { choice, chooseDatabase, chooseSchema };
}

/**
 * The kept choice among what the viewer can see now. A kept RDB or schema that
 * was deleted or whose access was revoked falls back to the menu's own start.
 */
export function resolveSidebarChoice<
  Database extends { id: string; name: string },
>(
  choice: SidebarChoice,
  databases: readonly Database[],
  schemaNames: (database: Database) => readonly string[] | undefined,
) {
  const database = databases.find((entry) => entry.id === choice.rdbId);
  const keptSchema = database && choice.schemas[database.id];
  const schemas = database && schemaNames(database);
  const schema =
    keptSchema && schemas?.includes(keptSchema) ? keptSchema : undefined;
  return { database, schema };
}
