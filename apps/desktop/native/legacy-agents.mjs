import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { gatewayDatabases, storedString } from "./webkit-local-storage.mjs";

function text(value, limit, minimum = 1) {
  return (
    typeof value === "string" &&
    value.length >= minimum &&
    value.length <= limit
  );
}

function registration(value) {
  if (
    !value ||
    !["codex", "claude"].includes(value.harness) ||
    !text(value.connectionId, 160) ||
    !text(value.model, 150) ||
    !text(value.alias, 150) ||
    !text(value.prefix, 160) ||
    !Array.isArray(value.efforts) ||
    !value.efforts.every((effort) => text(effort, 80, 0)) ||
    (value.defaultEffort !== undefined && !text(value.defaultEffort, 80, 0)) ||
    (value.permissionMode !== undefined &&
      !["ask", "full-access"].includes(value.permissionMode))
  )
    return null;
  const {
    harness,
    connectionId,
    model,
    alias,
    prefix,
    efforts,
    defaultEffort,
    permissionMode,
  } = value;
  return {
    harness,
    connectionId,
    model,
    alias,
    prefix,
    efforts,
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
    ...(permissionMode === undefined ? {} : { permissionMode }),
  };
}

function selected(raw, agents) {
  try {
    const value = JSON.parse(raw);
    if (
      text(value?.effort, 80, 0) &&
      agents.some(
        (a) =>
          a.connectionId === value.connectionId &&
          a.model === value.model &&
          (!value.effort || a.efforts.includes(value.effort)),
      )
    )
      return {
        connectionId: value.connectionId,
        model: value.model,
        effort: value.effort,
      };
  } catch {
    // The registration list can survive a missing or damaged choice.
  }
  return undefined;
}

// .510 keyed the list by loopback port and account, without the remote origin.
// Bind supplies the connection IDs derived from this device's registration directory.
export async function legacyAgents(root, key, connections) {
  if (!root || !connections) return null;
  let result;
  try {
    for (const { path, origin } of await gatewayDatabases(root, true)) {
      const listKey = JSON.stringify([
        "work-system",
        "local-agents",
        origin,
        key.workspaceId,
        key.memberId,
      ]);
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const raw = storedString(db, listKey);
        if (raw === undefined) continue;
        const values = JSON.parse(raw);
        // [] may be the user's last removal and has no connection ID to recheck.
        if (!Array.isArray(values) || !values.length) return null;
        const agents = values.map(registration);
        if (agents.some((a) => !a)) return null;
        const scoped = agents.filter(
          (a) => a.connectionId === connections[a.harness],
        );
        if (!scoped.length) continue;
        if (scoped.length !== agents.length) return null;
        const selection = selected(
          storedString(db, listKey + ".selection"),
          agents,
        );
        if (!result) result = { agents, selection };
        else {
          // File mtimes cover unrelated writes and cannot order conflicting registrations.
          if (!isDeepStrictEqual(result.agents, agents)) return null;
          if (!isDeepStrictEqual(result.selection, selection))
            result.selection = undefined;
        }
      } finally {
        db.close();
      }
    }
  } catch {
    // With unreadable evidence there is no reliable last registration to import.
    return null;
  }
  if (!result) return null;
  return result.selection ? result : { agents: result.agents };
}
