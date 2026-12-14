import {
  entitySnapshot,
  entityYamlDefinition,
} from "@work-system/protocol/entities";
import { parse } from "yaml";

export function readEntitySnapshot(name: string, value: unknown) {
  try {
    const snapshot = entitySnapshot.parse(value);
    const definition = entityYamlDefinition.parse(
      parse(snapshot.yaml, { maxAliasCount: 0 }),
    );
    if (definition.name === name) return { ...snapshot, definition };
  } catch {
    // Keep the fallback for unsupported or unreadable recorded changes.
  }
  throw new Error("This change cannot be displayed yet.");
}
