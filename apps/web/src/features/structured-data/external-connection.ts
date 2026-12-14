import {
  type PgConnection,
  pgConnection,
  rdbCommands,
} from "@work-system/protocol/rdb";
import type {
  ConnectionTest,
  ConnectionValues,
} from "@work-system/ui/screens/structured-data/database-dialogs";
import { useEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";

export const sslModes = ["disable", "require", "verify-full"] as const;
export const initialConnectionValues: ConnectionValues = {
  connectionString: "",
  host: "",
  port: "5432",
  database: "",
  user: "",
  password: "",
  sslMode: "require",
};
export const addressDenied = "The server can't connect to this address.";

function connectionFields(value: string): ConnectionValues | undefined {
  try {
    const url = new URL(value);
    const mode = url.searchParams.get("sslmode") ?? "require";
    const sslMode = sslModes.find((option) => option === mode);
    if (
      !["postgresql:", "postgres:"].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      url.pathname.length < 2 ||
      !sslMode
    )
      return;
    return {
      connectionString: "",
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || "5432",
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      sslMode,
    };
  } catch {
    return;
  }
}

function validatedEndpoint(values: ConnectionValues) {
  if (values.connectionString) return;
  const connection = pgConnection.safeParse({
    host: values.host.trim(),
    port: values.port.trim() === "" ? 5432 : Number(values.port),
    database: values.database,
    user: values.user,
    password: values.password,
    sslMode: values.sslMode,
  });
  return connection.success ? connection.data : undefined;
}

function sameEndpoint(
  a: PgConnection | undefined,
  b: PgConnection | undefined,
) {
  return (
    a?.host === b?.host &&
    a?.port === b?.port &&
    a?.database === b?.database &&
    a?.user === b?.user &&
    a?.password === b?.password &&
    a?.sslMode === b?.sslMode
  );
}

export function safeConnectionError(
  error: unknown,
  operation: "test" | "connect",
) {
  if (error instanceof CommandError) {
    if (error.code === "name_taken")
      return "This database name is already in use.";
    if (error.code === "rdb_unavailable") {
      return error.message === "PostgreSQL authentication failed." ||
        error.message === "PostgreSQL database does not exist."
        ? error.message
        : "Could not connect to PostgreSQL.";
    }
    if (
      error.code === "invalid_input" &&
      [
        addressDenied,
        "PostgreSQL 13 or later is required.",
        "Select an accessible schema.",
      ].includes(error.message)
    )
      return error.message;
  }
  return operation === "test"
    ? "Couldn't test the connection."
    : "Couldn't add the database.";
}

export function useExternalConnection(command: ScreenProps["command"]) {
  const [values, setValues] = useState(initialConnectionValues);
  const [test, setTest] = useState<ConnectionTest>({ state: "idle" });
  const [hostError, setHostError] = useState<string>();
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const connection = validatedEndpoint(values);
  function update(next: ConnectionValues) {
    const parsed =
      next.connectionString !== values.connectionString
        ? connectionFields(next.connectionString.trim())
        : undefined;
    const draft = parsed ?? next;
    setValues(draft);
    if (!sameEndpoint(connection, validatedEndpoint(draft))) {
      request.current?.abort();
      request.current = undefined;
      setTest({ state: "idle" });
      setHostError(undefined);
    }
  }
  function fail(message: string) {
    if (message === addressDenied) {
      setHostError(message);
      setTest({ state: "idle" });
    } else {
      setTest({ state: "failed", message });
    }
  }
  async function probe(includedSchemas?: readonly string[]) {
    if (!connection || request.current) return;
    const pending = new AbortController();
    request.current = pending;
    setTest({ state: "testing" });
    setHostError(undefined);
    try {
      const result = await command(
        rdbCommands.testConnection,
        { connection },
        pending.signal,
      );
      if (pending.signal.aborted) return;
      setTest({
        state: "connected",
        version: result.server_version,
        canWrite: result.can_write,
        schemas: result.schemas.map((name) => ({
          name,
          selected: includedSchemas?.includes(name) ?? true,
        })),
      });
    } catch (error) {
      if (!pending.signal.aborted) fail(safeConnectionError(error, "test"));
    } finally {
      if (request.current === pending) request.current = undefined;
    }
  }
  function toggleSchema(name: string, selected: boolean) {
    setTest((current) =>
      current.state === "connected"
        ? {
            ...current,
            schemas: current.schemas.map((schema) =>
              schema.name === name ? { ...schema, selected } : schema,
            ),
          }
        : current,
    );
  }
  function reset() {
    request.current?.abort();
    request.current = undefined;
    setValues(initialConnectionValues);
    setTest({ state: "idle" });
    setHostError(undefined);
  }
  return {
    values,
    test,
    connection,
    update,
    probe,
    hostError,
    fail,
    toggleSchema,
    reset,
  };
}
