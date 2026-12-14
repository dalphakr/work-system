import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { channelMembers } from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  projectMembers,
  projectPulls,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

for (const canWrite of [true, false]) {
  test(`DR-22: a concurrent conflict read sees Apply ${canWrite ? "commit" : "rollback on lost permission"} without replaying it`, async (t) => {
    await exerciseRowPreview(
      t,
      undefined,
      async ({
        a,
        b,
        db,
        rdb,
        channelId,
        projectId,
        branch,
        invoke,
        host,
        setReadsEnabled,
      }) => {
        const pg = db.$client;
        const uuid7 = async () => (await pg`select uuidv7() as id`)[0].id;
        for (const who of [a, b]) {
          await db
            .insert(projectMembers)
            .values({ projectId, userId: who.id, role: "member" });
          await db.insert(channelMembers).values({ channelId, userId: who.id });
          await db.insert(repositoryGrants).values({
            projectId,
            memberId: who.id,
            login: who.id,
            state: "granted",
          });
        }
        const [preview] = (
          await invoke(a, "row.insert", {
            rdb,
            branch,
            schema: "public",
            table: "people",
            local_changes: [],
            values: { name: "Reviewed" },
          })
        ).changes;
        const pullRequestId = await uuid7();
        const headSha = "a".repeat(40);
        await invoke(a, "thread.create", {
          id: pullRequestId,
          parentThreadId: branch,
          body: "With files",
          pull_request: {
            draft: false,
            title: "With files",
            data_changes: [
              {
                id: randomUUID(),
                targetId: await uuid7(),
                seq: 1,
                version: 1,
                recordedAt: new Date().toISOString(),
                recordedBy: a.id,
                recordedAgent: null,
                targetKind: "table",
                op: "insert",
                rdbId: rdb,
                schemaName: "public",
                tableName: "people",
                relationOid: preview.relationOid,
                primaryKey: { id: preview.after.id },
                after: preview.after,
                rowKey: preview.rowKey,
              },
            ],
          },
        });
        await invoke(b, "thread.create", {
          id: await uuid7(),
          parentThreadId: pullRequestId,
          body: "Approved",
          review: { verdict: "approve", data_version: 1 },
        });
        await db.insert(githubAccounts).values({
          workspaceId: rdb,
          memberId: b.id,
          githubId: "reviewer",
          login: "reviewer",
          token: "fixture",
        });
        const remote = {
          number: 22,
          node_id: "merged-files",
          html_url: "https://example.test/test/flow/pull/22",
          title: "With files",
          body: null,
          state: "closed",
          merged: true,
          draft: false,
          head: { sha: headSha, ref: "flow-1" },
          base: { ref: "main" },
          mergeable_state: "clean",
          changed_files: 1,
          additions: 1,
          deletions: 0,
          updated_at: new Date().toISOString(),
        };
        await db.insert(projectPulls).values({
          threadId: pullRequestId,
          issueId: branch,
          projectId,
          number: remote.number,
          authorId: a.id,
          nodeId: remote.node_id,
          title: remote.title,
          url: remote.html_url,
          state: "files_merged",
          headSha,
          dataVersion: 1,
          headBranch: remote.head.ref,
          baseBranch: "main",
          mergeability: "clean",
          additions: 1,
          deletions: 0,
          changedFiles: 1,
        });
        await pg`update work_system_internal.data_pull_review set head_sha=${headSha} where pull_id=${pullRequestId}`;
        const read = (who, includeConflicts = true) =>
          invoke(who, "pullRequest.getDataChanges", {
            pullRequestId,
            ...(includeConflicts && { includeConflicts }),
            includeReviewState: true,
          });
        assert.equal((await read(a)).databases[0].state, "pending");
        // A missing runtime and a persistent fence must not produce a clean review.
        setReadsEnabled(false);
        await assert.rejects(read(a), { code: "rdb_unavailable", status: 503 });
        setReadsEnabled(true);
        if (canWrite)
          await pg.begin(async (tx) => {
            await tx`select pg_advisory_xact_lock(128006,12)`;
            await assert.rejects(read(a), { code: "busy", status: 503 });
            assert.equal((await read(a, false)).databases[0].state, "pending");
          });
        const atCheck = Promise.withResolvers();
        const release = Promise.withResolvers();
        let permissionChecks = 0;
        const realFetch = globalThis.fetch;
        t.mock.method(globalThis, "fetch", async (url, init) => {
          const u = new URL(url instanceof Request ? url.url : url);
          if (u.hostname === "127.0.0.1") return realFetch(url, init);
          assert.equal(u.origin, "https://api.github.com");
          if (u.pathname === "/repos/test/flow/pulls/22")
            return Response.json(remote);
          assert.equal(u.pathname, "/graphql");
          permissionChecks++;
          atCheck.resolve();
          await release.promise;
          return Response.json({
            data: {
              node: {
                headRefOid: headSha,
                mergeStateStatus: "CLEAN",
                reviewDecision: "APPROVED",
                repository: { viewerPermission: canWrite ? "WRITE" : "READ" },
                statusCheckRollup: {
                  contexts: {
                    nodes: [],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              },
            },
          });
        });
        // Stop exactly where the real Apply holds the exclusive identity fence.
        // Observe the actual reader failure without synthesizing a database error.
        const writer = invoke(b, "pullRequest.applyData", {
          pullRequestId,
          requestId: await uuid7(),
          expectedDataVersion: 1,
          headSha,
        });
        const busy = Promise.withResolvers();
        const view = host.userSql.withProductViewer;
        const observe = t.mock.method(
          host.userSql,
          "withProductViewer",
          async (...args) => {
            try {
              return await view(...args);
            } catch (error) {
              busy.resolve(error);
              throw error;
            }
          },
        );
        let reader;
        try {
          await Promise.race([
            atCheck.promise,
            writer.then(() => assert.fail("missing GitHub permission check")),
          ]);
          assert.ok(
            (
              await pg`select 1 from pg_locks where locktype='advisory' and classid=128006 and objid=12 and mode='ExclusiveLock' and granted`
            ).length,
          );
          assert.equal((await read(a, false)).databases[0].state, "pending");
          reader = read(a);
          const err = await Promise.race([
            busy.promise,
            reader.then(
              () => null,
              (e) => e,
            ),
          ]);
          t.diagnostic(
            [err?.constructor.name, err?.code, err?.reason, err?.message].join(
              " ",
            ),
          );
          assert.equal(err?.reason, "busy");
        } finally {
          release.resolve();
          observe.mock.restore();
          await Promise.allSettled([writer, reader]);
        }
        if (canWrite) assert.equal((await writer).state, "merged");
        else await assert.rejects(writer, { code: "forbidden", status: 403 });
        assert.equal(permissionChecks, 1);
        const summary = await reader.catch((error) => {
          t.diagnostic(`getDataChanges HTTP ${error.status} ${error.code}`);
          throw error;
        });
        assert.equal(
          summary.databases[0].state,
          canWrite ? "applied" : "pending",
        );
        assert.deepEqual(summary, await read(a));
        assert.equal(
          (
            await pg`select id from work_system_internal.data_pull_history where pull_id=${pullRequestId}`
          ).length,
          canWrite ? 1 : 0,
        );
        assert.deepEqual(
          (await pg`select name from public.people order by id`).map(
            (r) => r.name,
          ),
          canWrite ? ["Existing", "Reviewed"] : ["Existing"],
        );
      },
      true,
    );
  });
}
