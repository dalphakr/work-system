import { conversationCommands } from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { z } from "zod";
import {
  allowDataRead,
  denialGeneration,
  forgetDataRead,
  forgetProjectReads,
  rememberCheckout,
  rememberIssue,
} from "./data-read-access.ts";
import {
  deviceChangeDigest,
  deviceDataChanges,
} from "./device-data-changes.ts";
import { LocalError } from "./http.ts";
import { disconnected } from "./plugins/device-cache.ts";
import type { PrivateStore, PrivateThread } from "./private-store.ts";
import {
  assignedBranch,
  branch as currentBranch,
  type Projects,
  verifyRemote,
} from "./projects.ts";

export const runDataScope = z.strictObject({
  rdb: z.string().min(1),
  branch: z.union([z.literal("original"), z.uuid()]).optional(),
});
export const listChangesTool = {
  name: "data_list_local_changes",
  description:
    "Reads the owner's private changes on this device for a database branch. Omit branch to use the current project Issue or Original.",
  inputSchema: z.toJSONSchema(runDataScope, { io: "input" }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
};
type Post = (
  name: string,
  body: unknown,
  signal: AbortSignal,
) => Promise<unknown>;
const actor = z.object({
  member: z.object({ id: z.string() }),
  workspace: z.object({ id: z.string() }),
});

export type DataReadMode = "private" | "private-online" | "visible-online";

export async function listRunChanges(
  store: PrivateStore,
  projects: Projects,
  member: string,
  rdb: string,
  thread: Pick<PrivateThread, "channelDisplay" | "projectId">,
  raw: unknown,
  post: Post,
  signal: AbortSignal,
  mode: DataReadMode = "private",
) {
  const parsed = runDataScope.safeParse(raw);
  if (!parsed.success)
    throw new LocalError(
      "invalid_input",
      "Expected a database and an optional Issue or Original branch.",
    );
  const args = parsed.data;
  const builtin = args.rdb === "workspace" || args.rdb === rdb;
  let targetRdb = builtin
    ? rdb
    : z.uuid().safeParse(args.rdb).success
      ? args.rdb
      : undefined;
  const { db } = store;
  let checkout: string | undefined;
  const type = thread.channelDisplay?.type;
  const project =
    !type || type === "project" || type === "file" ? thread.projectId : null;
  if (!args.branch && project) {
    try {
      const { m, root } = await projects.resolve(project);
      await verifyRemote(m);
      const name = await currentBranch(root);
      if (name !== m.defaultBranch || assignedBranch.safeParse(name).success)
        checkout = name;
    } catch (error) {
      if (!(error instanceof LocalError && error.code === "not_connected"))
        throw error;
    }
  }
  let branch = args.branch ?? "original";
  const cached =
    project && checkout
      ? db
          .prepare(
            "SELECT branch FROM data_checkout_issues WHERE project=? AND checkout=?",
          )
          .get(project, checkout)?.branch
      : undefined;
  let generation = denialGeneration(db);
  const check = async (name: string, body: unknown) => {
    const value = await post(name, body, signal);
    signal.throwIfAborted();
    if (generation !== denialGeneration(db))
      throw new LocalError(
        "conflict",
        "Access changed during this lookup. Read the changes again.",
        409,
      );
    return value;
  };
  let deniedBranch: string | undefined;
  let checkingProject = false;
  try {
    const me = actor.parse(await check("me.get", {}));
    if (me.member.id !== member || me.workspace.id !== rdb)
      throw new LocalError(
        "wrong_account",
        "The desktop registration changed.",
        403,
      );
    const { rdbs } = rdbCommands.list.output.parse(
      await check(
        rdbCommands.list.name,
        builtin ? {} : { includeExternal: true },
      ),
    );
    const database = builtin
      ? rdbs.find((entry) => entry.id === rdb)
      : rdbs.find((entry) => entry.id === args.rdb || entry.name === args.rdb);
    if (!database && (mode === "visible-online" || !builtin))
      throw new LocalError("not_found", "Database not found.", 404);
    if (database) targetRdb = database.id;
    const resolvedRdb = targetRdb ?? rdb;
    const memberCanReadChanges = !!database && database.my_role !== null;
    if (!memberCanReadChanges && mode !== "visible-online")
      throw new LocalError(
        "forbidden",
        "Database membership is required.",
        403,
      );
    if (project && checkout) {
      checkingProject = true;
      deniedBranch =
        typeof cached === "string" && cached !== "original"
          ? cached
          : undefined;
      const issue = issueCommands.forBranch.output.parse(
        await check(issueCommands.forBranch.name, {
          projectId: project,
          branch: checkout,
        }),
      );
      if (issue && (issue.projectId !== project || issue.branch !== checkout))
        throw new LocalError("conflict", "The current Issue has changed.", 409);
      if (!issue && typeof cached === "string" && cached !== "original") {
        // forBranch hides an unreadable Issue as null. Do not silently select
        // Original if this checkout's last known Issue was actually revoked.
        checkingProject = false;
        forgetDataRead(db, member, resolvedRdb, cached);
        generation = denialGeneration(db);
        const previous = { threadId: cached };
        try {
          await check(issueCommands.get.name, previous);
        } catch (error) {
          if (
            !(
              error instanceof LocalError &&
              error.status === 404 &&
              error.code === "not_found"
            )
          )
            throw error;
          const { thread: retained } =
            conversationCommands.getThread.output.parse(
              await check(conversationCommands.getThread.name, previous),
            );
          if (
            retained.id !== cached ||
            retained.deletedAt !== null ||
            retained.isIssue !== false
          )
            throw error;
        }
      }
      branch = issue?.threadId ?? "original";
      if (
        issue &&
        typeof cached === "string" &&
        cached !== "original" &&
        cached !== branch
      )
        forgetDataRead(db, member, resolvedRdb, cached);
      if (issue) rememberIssue(db, issue);
      else rememberCheckout(db, project, checkout, branch);
    } else if (branch !== "original") {
      deniedBranch = branch;
      const issue = issueCommands.get.output.parse(
        await check(issueCommands.get.name, { threadId: branch }),
      );
      if (issue.threadId !== branch)
        throw new LocalError("not_found", "Issue not found.", 404);
      rememberIssue(db, issue);
    }
    if (!memberCanReadChanges) {
      forgetDataRead(db, member, resolvedRdb);
      return { branch, changes: [], hash: deviceChangeDigest([]) };
    }
    allowDataRead(db, member, resolvedRdb, branch);
  } catch (error) {
    signal.throwIfAborted();
    if (!disconnected(error)) {
      if (
        targetRdb &&
        error instanceof LocalError &&
        [401, 403, 404].includes(error.status) &&
        error.status !== 401 &&
        checkingProject &&
        project
      ) {
        forgetProjectReads(db, member, targetRdb, project);
      } else if (
        targetRdb &&
        error instanceof LocalError &&
        [401, 403, 404].includes(error.status)
      )
        forgetDataRead(
          db,
          member,
          targetRdb,
          error.status === 401 ? undefined : deniedBranch,
        );
      throw error;
    }
    if (mode !== "private") throw error;
    if (generation !== denialGeneration(db))
      throw new LocalError(
        "unavailable",
        "Access changed during this lookup.",
        503,
      );
    if (!targetRdb)
      throw new LocalError(
        "unavailable",
        "Access to this database branch has not been verified on this device.",
        503,
      );
    if (project && checkout && typeof cached !== "string")
      throw new LocalError(
        "unavailable",
        "This checkout's Issue has not been verified on this device.",
        503,
      );
    if (typeof cached === "string") branch = cached;
    if (
      !db
        .prepare(
          "SELECT 1 FROM data_read_access WHERE member=? AND rdb=? AND branch=?",
        )
        .get(member, targetRdb, branch)
    )
      throw new LocalError(
        "unavailable",
        "Access to this database branch has not been verified on this device.",
        503,
      );
  }
  signal.throwIfAborted();
  const snapshot = await deviceDataChanges(
    store,
    member,
    rdb,
    "local.data.getChanges",
    {
      expectedMemberId: member,
      expectedWorkspaceId: rdb,
      rdb: targetRdb ?? rdb,
      branch,
    },
  );
  signal.throwIfAborted();
  if (!("changes" in snapshot)) throw new Error("Missing change list.");
  return { branch, changes: snapshot.changes, hash: snapshot.hash };
}
