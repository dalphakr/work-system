import { conversationCommands } from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { z } from "zod";
import { denialGeneration } from "./data-read-access.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore } from "./private-store.ts";

const request = z.object({
  expectedMemberId: z.uuid(),
  expectedWorkspaceId: z.uuid(),
  threadId: z.uuid(),
  runId: z.uuid(),
  answerId: z.uuid(),
});
const row = z.object({
  id: z.uuid(),
  rdb: z.uuid(),
  branch: z.union([z.literal("original"), z.uuid()]),
  schema: z.string(),
  table: z.string(),
  count: z.int().positive(),
});
type Destination = { issueKey?: string; retained?: true };

export async function getRunRowLog(
  store: PrivateStore,
  memberId: string,
  workspaceId: string | undefined,
  input: unknown,
  send: (name: string, body: unknown) => Promise<unknown>,
  stillBound: () => boolean,
) {
  const ref = request.parse(input);
  if (
    ref.expectedMemberId !== memberId ||
    ref.expectedWorkspaceId !== workspaceId
  )
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  const { db } = store;
  const generation = denialGeneration(db);
  const original = () =>
    db
      .prepare(`SELECT d.bound FROM runs r JOIN run_delivery d ON d.run_id=r.id
    WHERE r.thread_id=? AND r.id=? AND d.answer_id=? AND d.retired=0 AND d.rejection IS NULL`)
      .get(ref.threadId, ref.runId, ref.answerId);
  const check = () => {
    if (!stillBound() || generation !== denialGeneration(db))
      throw new LocalError(
        "wrong_account",
        "The desktop registration or access changed.",
        403,
      );
    if (!original() || store.syncState(ref.threadId).state === "rejected")
      throw new LocalError(
        "not_found",
        "This run is unavailable on this device.",
        404,
      );
  };
  check();
  const rows = row.array().parse(
    db
      .prepare(`SELECT request_id AS id,rdb_id AS rdb,branch,schema_name AS schema,table_name AS "table",row_count AS count
    FROM run_row_log WHERE run_id=? ORDER BY rowid`)
      .all(ref.runId),
  );
  if (!rows.length) return { entries: [] };
  const post = async (name: string, args: unknown) => {
    const value = await send(name, args);
    check();
    return value;
  };
  const me = z
    .object({
      member: z.object({ id: z.uuid() }),
      workspace: z.object({ id: z.uuid() }),
    })
    .parse(await post("me.get", {}));
  if (me.member.id !== memberId || me.workspace.id !== workspaceId)
    throw new LocalError(
      "wrong_account",
      "The desktop registration changed.",
      403,
    );
  const { rdbs } = rdbCommands.list.output.parse(
    await post(
      rdbCommands.list.name,
      rows.some((r) => r.rdb !== workspaceId) ? { includeExternal: true } : {},
    ),
  );
  const thread = store.thread(ref.threadId);
  if (store.rootSynced(thread)) {
    const { thread: root } = conversationCommands.getThread.output.parse(
      await post(conversationCommands.getThread.name, { threadId: thread.id }),
    );
    if (root.id !== thread.id || root.deletedAt) return { entries: [] };
  } else {
    await post(conversationCommands.getChannel.name, {
      channelId: thread.channelId,
    });
  }
  if (original()?.bound === 1) {
    const { thread: answer } = conversationCommands.getThread.output.parse(
      await post(conversationCommands.getThread.name, {
        threadId: ref.answerId,
      }),
    );
    if (answer.id !== ref.answerId || answer.deletedAt) return { entries: [] };
  }
  async function destination(
    rdb: string,
    branch: string,
  ): Promise<Destination | undefined> {
    if (branch === "original") return {};
    try {
      const issue = issueCommands.get.output.parse(
        await post(issueCommands.get.name, { threadId: branch }),
      );
      if (issue.threadId === branch) return { issueKey: issue.identifier };
    } catch (err) {
      if (!(err instanceof LocalError && err.code === "not_found")) throw err;
      const { thread: root } = conversationCommands.getThread.output.parse(
        await post(conversationCommands.getThread.name, { threadId: branch }),
      );
      if (
        root.id === branch &&
        !root.deletedAt &&
        !root.isIssue &&
        db
          .prepare(
            "SELECT 1 FROM working_data_changes WHERE rdb_id=? AND branch=? AND json_extract(data,'$.recordedBy')=? LIMIT 1",
          )
          .get(rdb, branch, memberId)
      )
        return { retained: true };
    }
  }
  const destinations = new Map<string, Destination | undefined>();
  const tables = new Map<string, boolean>();
  const entries = [];
  for (const { rdb, ...item } of rows) {
    const database = rdbs.find((d) => d.id === rdb && d.my_role);
    if (!database) continue;
    const address = JSON.stringify([rdb, item.branch]);
    try {
      if (!destinations.has(address)) {
        destinations.set(address, undefined);
        destinations.set(address, await destination(rdb, item.branch));
      }
      const dest = destinations.get(address);
      if (!dest) continue;
      const key = JSON.stringify([rdb, item.schema, item.table]);
      if (!tables.has(key)) {
        tables.set(key, false);
        const detail = tableCommands.describe.output.parse(
          await post(tableCommands.describe.name, {
            rdb,
            schema: item.schema,
            table: item.table,
          }),
        );
        tables.set(
          key,
          detail.schema === item.schema && detail.name === item.table,
        );
      }
      if (tables.get(key))
        entries.push({ ...item, ...dest, database: database.name });
    } catch (err) {
      if (
        !(
          err instanceof LocalError &&
          ["not_found", "forbidden"].includes(err.code)
        )
      )
        throw err;
    }
  }
  check();
  return { entries };
}
