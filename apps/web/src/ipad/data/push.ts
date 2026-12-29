import { z } from "zod";
import { authorize, digest, scopeOf, stale } from "../files/access.ts";
import { requireRepository, withTabletRepo } from "../git/index.ts";
import { readRecord } from "../git/ops/transaction.ts";
import type { Transaction } from "./journal.ts";

// The publish record belongs to the leased iPad checkout (git/ops/commits).
// A user-supplied SHA or a matching branch tip alone is not a push receipt.
const push = z.object({
  branch: z.string(),
  sha: z.hash("sha1"),
  pushed: z.boolean(),
  scope: z.string(),
  private: z.boolean(),
  publicationId: z.hash("sha256").optional(),
});
export async function checkPushedPull(
  tx: Transaction,
  projectId: string,
  threadId: string,
  branch: string,
  sha: string,
  privatePublication?: string,
) {
  await withTabletRepo(
    projectId,
    async (repo) => {
      authorize(repo, { projectId, ...tx.id }, undefined, true);
      await requireRepository(repo);
      const path = `.git/work-system-publish-${digest([threadId])}`;
      const saved = await readRecord(repo, path, push);
      if (
        !saved?.pushed ||
        saved.scope !== scopeOf(repo.identity) ||
        saved.branch !== branch ||
        saved.sha !== sha ||
        saved.private !== (privatePublication !== undefined) ||
        saved.publicationId !== privatePublication
      )
        throw stale();
    },
    tx.signal,
  );
}
