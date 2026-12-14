import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import {
  type PluginScreenContext,
  pluginScreenContextsInput,
} from "@work-system/protocol/plugin-screen-context";

const sizeLimit = 20_000;
const attributes = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

function structuredText(value: object) {
  // JSON can escape lone UTF-16 code units that canonical I-JSON rejects.
  try {
    return canonicalJson(value);
  } catch {
    return JSON.stringify(value);
  }
}

export function formatPluginScreenContext(context: PluginScreenContext) {
  const content = context.content?.map((block) => block.text).join("\n");
  const structured =
    context.structuredContent && structuredText(context.structuredContent);
  const body = [content, structured].filter(Boolean).join("\n");
  let length = 0;
  let end = 0;
  for (const character of body) {
    length++;
    if (length <= sizeLimit) end += character.length;
  }
  const clipped = body
    .slice(0, end)
    .replace(/<(?=\/?plugin_context\b|\/?omitted\b)/gi, "&lt;");
  const omitted =
    length > sizeLimit ? `\n<omitted>${length - sizeLimit}</omitted>` : "";
  const file =
    context.entrypoint === "file" && context.file
      ? ` file="${attributes(context.file)}"`
      : "";
  return `<plugin_context plugin="${attributes(context.plugin)}" title="${attributes(context.title)}" entrypoint="${context.entrypoint}" resource="${attributes(context.resource)}"${file}>\n${clipped}${omitted}\n</plugin_context>`;
}

/** Inputs and session fingerprints belong to this device registration. Neither is synchronized. */
export class RunPluginContexts {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS run_plugin_contexts(
      run_id TEXT PRIMARY KEY, contexts TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plugin_context_sessions(
      thread_id TEXT NOT NULL, session_id TEXT NOT NULL, fingerprints TEXT NOT NULL,
      PRIMARY KEY(thread_id,session_id)
    );`);
  }
  remember(runId: string, contexts?: PluginScreenContext[]) {
    if (!contexts?.length) return;
    this.db
      .prepare("INSERT INTO run_plugin_contexts VALUES(?,?)")
      .run(runId, JSON.stringify(contexts));
  }
  forgetThread(threadId: string) {
    this.db
      .prepare(`DELETE FROM run_plugin_contexts WHERE run_id IN (
      SELECT id FROM runs WHERE thread_id=?
    )`)
      .run(threadId);
    this.db
      .prepare("DELETE FROM plugin_context_sessions WHERE thread_id=?")
      .run(threadId);
  }
  copy(runId: string, previousRunId: string) {
    this.db
      .prepare(
        "INSERT INTO run_plugin_contexts SELECT ?,contexts FROM run_plugin_contexts WHERE run_id=?",
      )
      .run(runId, previousRunId);
  }
  forRun(runId: string, threadId: string) {
    const row = this.db
      .prepare("SELECT contexts FROM run_plugin_contexts WHERE run_id=?")
      .get(runId);
    const contexts = row
      ? pluginScreenContextsInput.parse(JSON.parse(String(row.contexts)))
      : [];
    const blocks = new Map(
      contexts.map((context) => {
        const block = formatPluginScreenContext(context);
        const hash = createHash("sha256")
          .update(structuredText(context))
          .digest("hex");
        return [context.id, { block, hash }];
      }),
    );
    return {
      text: (sessionId?: string | null) => {
        const previous =
          sessionId &&
          this.db
            .prepare(
              "SELECT fingerprints FROM plugin_context_sessions WHERE thread_id=? AND session_id=?",
            )
            .get(threadId, sessionId);
        const hashes = new Map<string, string>(
          previous ? JSON.parse(String(previous.fingerprints)) : [],
        );
        return [...blocks]
          .filter(([id, data]) => hashes.get(id) !== data.hash)
          .map(([, data]) => data.block)
          .join("\n\n");
      },
      sent: (sessionId: string) => {
        if (blocks.size) {
          this.db
            .prepare(`INSERT INTO plugin_context_sessions VALUES(?,?,?)
            ON CONFLICT(thread_id,session_id) DO UPDATE SET fingerprints=excluded.fingerprints`)
            .run(
              threadId,
              sessionId,
              JSON.stringify([...blocks].map(([id, data]) => [id, data.hash])),
            );
        } else {
          this.db
            .prepare(
              "DELETE FROM plugin_context_sessions WHERE thread_id=? AND session_id=?",
            )
            .run(threadId, sessionId);
        }
      },
    };
  }
}
