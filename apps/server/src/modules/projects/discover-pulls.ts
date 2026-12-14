import type { Database, Transaction } from "@work-system/db";
import {
  deferredGithubPulls,
  projectIssues,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor, CommandContext } from "../../registry.ts";
import { readLinkedRepository } from "./default-files.ts";
import { githubApp, installationToken, request } from "./github.ts";
import { importGithubPull } from "./import-github-pull.ts";

const ref = z.object({
  ref: z.string(),
  repo: z.object({ id: z.number().int() }).nullish(),
});
const listing = z.object({
  number: z.number().int().positive(),
  updated_at: z.iso.datetime({ offset: true }),
  head: ref,
  base: ref,
});

export async function discoverGithubPulls(
  db: Database,
  makeContext: (tx: Transaction, actor: Actor) => CommandContext,
  actor: Actor,
  project: typeof projects.$inferSelect,
  stopped: () => boolean,
) {
  const fresh = new Set<number>();
  const branches = await db
    .select({ branch: projectIssues.branch })
    .from(projectIssues)
    .where(
      and(
        eq(projectIssues.projectId, project.id),
        isNotNull(projectIssues.branch),
      ),
    );
  if (!branches.length || stopped()) return fresh;
  const assigned = new Set(branches.map((row) => row.branch));
  const token = await db.transaction(async (tx) =>
    installationToken(
      await githubApp(makeContext(tx, actor), project.repository),
    ),
  );
  const path = `/repos/${project.repository}`;
  const actual = await readLinkedRepository(project, token);
  const cursor = project.pullsUpdatedThrough
    ? Date.parse(project.pullsUpdatedThrough)
    : 0;
  let newest = cursor;
  const candidates = new Map<number, number>();
  for (let page = 1; !stopped(); page++) {
    const rows = z
      .array(listing)
      .parse(
        await request(
          `${path}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`,
          token,
        ),
      );
    let crossed = false;
    for (const row of rows) {
      const time = Date.parse(row.updated_at);
      if (time < cursor) {
        crossed = true;
        break;
      }
      newest = Math.max(newest, time);
      if (
        row.head.repo?.id === actual.id &&
        row.base.repo?.id === actual.id &&
        row.base.ref === actual.default_branch &&
        assigned.has(row.head.ref)
      )
        candidates.set(row.number, time);
    }
    if (crossed || rows.length < 100) break;
  }
  if (stopped()) return fresh;
  const deferred = await db
    .select()
    .from(deferredGithubPulls)
    .where(eq(deferredGithubPulls.projectId, project.id));
  for (const row of deferred)
    if (!candidates.has(row.number)) candidates.set(row.number, 0);
  const numbers = [...candidates.keys()];
  const imported = new Set<number>();
  for (let offset = 0; offset < numbers.length; offset += 500) {
    const known = await db
      .select({ number: projectPulls.number })
      .from(projectPulls)
      .where(
        and(
          eq(projectPulls.projectId, project.id),
          inArray(projectPulls.number, numbers.slice(offset, offset + 500)),
        ),
      );
    // Merged PRs can still receive comments. Persist the work before moving
    // the repository cursor so a failed discussion read is retried.
    if (known.length)
      await db
        .update(projectPulls)
        .set({ discussionPending: true })
        .where(
          and(
            eq(projectPulls.projectId, project.id),
            eq(projectPulls.state, "merged"),
            inArray(
              projectPulls.number,
              known.map((row) => row.number),
            ),
          ),
        );
    for (const row of known) imported.add(row.number);
  }
  const pending = new Set(deferred.map((row) => row.number));
  // Apply older transitions first. Keep completed imports if a later page's PR fails.
  for (const [number] of [...candidates].sort(
    ([a, ta], [b, tb]) => ta - tb || a - b,
  )) {
    if (stopped()) return fresh;
    if (imported.has(number) && !pending.has(number)) continue;
    try {
      const outcome = await db.transaction(async (tx) => {
        const result = imported.has(number)
          ? undefined
          : await importGithubPull(
              makeContext(tx, actor),
              project,
              actual.default_branch,
              number,
              token,
            );
        if (result === "deferred")
          await tx
            .insert(deferredGithubPulls)
            .values({ projectId: project.id, number })
            .onConflictDoNothing();
        else if (pending.has(number))
          await tx
            .delete(deferredGithubPulls)
            .where(
              and(
                eq(deferredGithubPulls.projectId, project.id),
                eq(deferredGithubPulls.number, number),
              ),
            );
        return result;
      });
      if (outcome === "imported") fresh.add(number);
    } catch {
      // A single failed detail or post must not starve unrelated PRs. Store
      // its number before advancing the listing cursor; the next poll retries.
      await db
        .insert(deferredGithubPulls)
        .values({ projectId: project.id, number })
        .onConflictDoNothing();
    }
  }
  // GitHub timestamps have second precision. Keep the boundary inclusive, even
  // across a restart or a second worker observing another PR in the same second.
  if (newest > cursor && !stopped())
    await db
      .update(projects)
      .set({
        pullsUpdatedThrough: sql`greatest(${projects.pullsUpdatedThrough}, ${new Date(newest).toISOString()}::timestamptz)`,
      })
      .where(eq(projects.id, project.id));
  return fresh;
}
