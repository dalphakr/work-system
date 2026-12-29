import { z } from "zod";
import type { Session } from "../../feature";
import {
  change,
  LocalCommandError,
  localCommand,
  type Project,
} from "../../features/local/client";
import { saveBeforeBranchSwitch } from "../../features/projects/branch-save";
import { readLocalPatch } from "../../features/projects/local-patch";

import { account } from "./identity";

const tip = z.object({
  branch: z.string().min(1),
  headSha: z.string().nullable(),
});
const history = tip.extend({
  commits: z.array(
    z.object({
      sha: z.string(),
      message: z.string(),
      author: z.string(),
      paths: z.array(z.string()),
      local: z.boolean(),
    }),
  ),
  unpushed: z.int().nonnegative().nullable(),
});
const count = z.int().nonnegative().nullable();
const status = tip.extend({
  changes: z.array(change),
  conflicted: z.boolean(),
  unpushed: count,
  behind: count,
  aheadOfBase: count,
  aheadCommitMessages: z.array(z.string()).nullable(),
  comparisonError: z.string().optional(),
});
const branches = tip.extend({
  local: z.array(z.string()),
  remote: z.array(z.string()),
});
const merge = z
  .object({
    mergeId: z.uuid(),
    baseBranch: z.string(),
    remaining: z.array(z.string()),
    files: z.array(z.string()),
    pushed: z.boolean(),
    committed: z.boolean(),
    target: z.object({
      projectId: z.string(),
      branch: z.string(),
      expectedMemberId: z.string(),
      pullId: z.string(),
    }),
  })
  .nullable();
const conflict = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("manual"),
    revision: z.string(),
    path: z.string(),
  }),
  z.object({
    state: z.literal("unmerged"),
    revision: z.string(),
    path: z.string(),
    issue: z.string().nullable(),
    base: z.string().nullable(),
    current: z.string(),
  }),
]);
const switched = z.object({
  branch: z.string(),
  warning: z.string().optional(),
  diverged: z.boolean().optional(),
});
const published = z.object({ branch: z.string(), sha: z.string().min(1) });
const updated = z.union([
  z.object({ state: z.literal("merging"), mergeId: z.uuid() }),
  published.extend({ alreadyMerged: z.boolean().optional() }),
]);
export type Tip = z.infer<typeof tip>;
export type Change = z.infer<typeof change>;
export type Conflict = z.infer<typeof conflict>;
export type Snapshot = Awaited<ReturnType<Repository["read"]>>;
export type Merge = NonNullable<z.infer<typeof merge>>;
export type Repository = ReturnType<typeof repository>;
export type Selection = {
  path: string;
  revision?: string;
  status: Change["status"];
};

function stale(): never {
  throw new LocalCommandError(
    "changes_changed",
    "The working copy changed. Refresh and try again.",
  );
}

export function publication(
  s: z.infer<typeof status>,
  remote: readonly string[],
) {
  const unpublished = !!s.headSha && !remote.includes(s.branch);
  const pending = !s.headSha
    ? 0
    : (s.unpushed ?? (unpublished ? s.aheadOfBase : null));
  return {
    pending,
    unpublished,
    canPush: !!s.headSha && (unpublished || pending !== 0),
  };
}

export function repository(session: Session, project: Project) {
  const { id: projectId, repository, defaultBranch } = project;
  const identity = {
    ...account(session),
    projectId,
    repository,
    defaultBranch,
  };
  function call(
    name: string,
    at: Tip | undefined,
    fields: object = {},
    signal?: AbortSignal,
  ) {
    return localCommand(
      `local.${name}`,
      {
        ...fields,
        ...identity,
        ...(at && { expectedBranch: at.branch, expectedHeadSha: at.headSha }),
      },
      signal,
    );
  }
  async function save() {
    await saveBeforeBranchSwitch({
      projectId,
      workspaceId: session.workspace.id,
      memberId: session.member.id,
    });
  }
  async function readStatus(at?: Tip, signal?: AbortSignal) {
    return status.parse(await call("getStatus", at, {}, signal));
  }
  async function readMerge(at: Tip, signal?: AbortSignal, pullId?: string) {
    const result = merge.parse(
      await call(pullId ? "getBaseMerge" : "getMerge", at, { pullId }, signal),
    );
    if (!result || result.pushed) return null;
    const t = result.target;
    if (
      t.branch !== at.branch ||
      t.projectId !== projectId ||
      t.expectedMemberId !== session.member.id ||
      (pullId && pullId !== t.pullId)
    )
      stale();
    return result;
  }
  async function revisions(at: Tip, changes: Change[]): Promise<Selection[]> {
    const list: Selection[] = [];
    for (const { path, status } of changes) {
      if (status === "deleted") list.push({ path, status });
      else {
        const file = z
          .object({ path: z.string(), revision: z.string().min(1) })
          .parse(await call("files.read", at, { branch: at.branch, path }));
        if (path !== file.path) stale();
        list.push({ path, status, revision: file.revision });
      }
    }
    return list;
  }
  return {
    project,
    save,
    readMerge,
    async read(signal?: AbortSignal) {
      const s = await readStatus(undefined, signal);
      const refs = branches.parse(await call("listBranches", s, {}, signal));
      if (s.branch !== refs.branch || s.headSha !== refs.headSha) stale();
      const active = await readMerge(s, signal);
      return {
        ...s,
        active,
        branches: [...new Set([s.branch, ...refs.local, ...refs.remote])],
        ...publication(s, refs.remote),
      };
    },
    async history(at: Tip, signal?: AbortSignal) {
      const result = history.parse(await call("history", at, {}, signal));
      if (result.branch !== at.branch || result.headSha !== at.headSha) stale();
      return result;
    },
    async diff(at: Tip, path: string, signal?: AbortSignal) {
      const { diff, isBinary, byteSize } = z
        .object({
          diff: z.string(),
          isBinary: z.boolean().optional(),
          byteSize: z
            .object({
              before: z.number().optional(),
              after: z.number().optional(),
            })
            .optional(),
        })
        .parse(
          await call("getFileDiff", at, { branch: at.branch, path }, signal),
        );
      return { ...readLocalPatch({ diff, path }), isBinary, byteSize };
    },
    async reviewSwitch(at: Tip) {
      await save();
      const { changes } = await readStatus(at);
      if (!changes.length) return [];
      const result = z
        .object({
          files: z.array(z.object({ path: z.string(), diff: z.string() })),
        })
        .parse(
          await call("getDiff", at, {
            branch: at.branch,
            paths: changes.map((c) => c.path),
          }),
        );
      return result.files.map((file) => {
        const { path, additions, deletions } = readLocalPatch(file);
        return { path, additions, deletions };
      });
    },
    async switchTo(
      at: Tip,
      branch: string,
      create: boolean,
      choice?: "bring" | "leave",
      reviewed?: string[],
    ) {
      if (choice) {
        await save();
        const fresh = await readStatus(at);
        if (
          JSON.stringify(fresh.changes.map((f) => f.path)) !==
          JSON.stringify(reviewed)
        )
          stale();
      }
      const result = switched.parse(
        await call(create ? "createBranch" : "switchBranch", at, {
          branch,
          changes: choice,
        }),
      );
      if (result.branch !== branch) stale();
      return result;
    },
    async commit(at: Tip, paths: string[], message: string) {
      if (!message.trim() || !paths.length) stale();
      await save();
      const result = published.parse(
        await call("commit", at, {
          branch: at.branch,
          paths,
          message: message.trim(),
        }),
      );
      if (result.branch !== at.branch) stale();
      return result;
    },
    async push(at: Tip) {
      const result = published.parse(
        await call("push", at, { branch: at.branch }),
      );
      if (result.branch !== at.branch || result.sha !== at.headSha) stale();
    },
    fetch: (at: Tip) => call("fetch", at),
    async checkPush(at: Tip) {
      // fetchHead refers to the default branch. Check the attempted branch
      // against its own refreshed upstream, under the original checkout guard.
      await call("fetch", at);
      const current = await readStatus(at);
      const refs = branches.parse(await call("listBranches", at));
      if (
        current.branch !== at.branch ||
        current.headSha !== at.headSha ||
        refs.branch !== at.branch ||
        refs.headSha !== at.headSha
      )
        stale();
      if (!refs.remote.includes(at.branch)) return "retry";
      if (current.unpushed === null || current.behind === null) throw stale();
      if (current.unpushed === 0) return "confirmed";
      return current.behind > 0 ? "pull" : "retry";
    },
    async pull(at: Tip) {
      await save();
      return updated.parse(await call("pull", at, { branch: at.branch }));
    },
    async show(at: Tip, path?: string) {
      await call("getStatus", at, { checkoutOnly: true });
      await call(path ? "files.reveal" : "revealFolder", at, { path });
    },
    async prepareDiscard(at: Tip, changes: Change[]) {
      await save();
      return revisions(at, changes);
    },
    async discard(at: Tip, items: Selection[]) {
      await save();
      const fresh = await readStatus(at);
      for (const item of items) {
        if (
          !fresh.changes.some(
            (f) => f.path === item.path && f.status === item.status,
          )
        )
          stale();
      }
      if (JSON.stringify(items) !== JSON.stringify(await revisions(at, items)))
        stale();
      for (const item of items) {
        const { path, revision } = item;
        await call(
          item.status === "deleted" ? "files.restore" : "discard",
          at,
          { branch: at.branch, path, revision },
        );
      }
    },
    async conflict(
      at: Tip,
      mergeId: string,
      path: string,
      signal?: AbortSignal,
    ) {
      const file = conflict.parse(
        await call("readMergeFile", at, { mergeId, path }, signal),
      );
      if (file.path !== path) stale();
      return file;
    },
    resolve: (
      at: Tip,
      mergeId: string,
      { path, revision }: Conflict,
      edit: { content: string } | { side: "ours" | "theirs" | "delete" },
    ) => call("resolve", at, { mergeId, path, revision, ...edit }),
    async finish(at: Tip, mergeId: string, abort = false) {
      await save();
      return call(abort ? "abortMerge" : "completeMerge", at, { mergeId });
    },
  };
}
