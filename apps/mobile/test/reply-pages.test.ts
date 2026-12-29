import assert from "node:assert/strict";
import test from "node:test";
import type { Thread, Workspace } from "../src/api.ts";
import { replyPages, visibleReplies } from "../src/reply-pages.ts";

const row = (id: string, body = id, isPrivate = false) =>
  ({ id, body, isPrivate }) as Thread;
const empty = { threads: [], nextBefore: null };

test("following a mention keeps both sides of the same public thread, even on an overlapping refresh", async () => {
  const signal = new AbortController().signal;
  const requests: unknown[] = [];
  const page = {
    threads: [row("b"), row("c"), row("d")],
    nextBefore: "b",
    nextAfter: "d",
  };
  const api = {
    call: async (_def: unknown, params: unknown, cancel: AbortSignal) => {
      requests.push(params);
      assert.equal(cancel, signal);
      return page;
    },
  } as Pick<Workspace, "call">;
  const query = replyPages(api, "parent", "c");
  const middle = await query.queryFn({
    pageParam: query.initialPageParam,
    signal,
  });
  const before = query.getNextPageParam(
    middle,
    [middle],
    query.initialPageParam,
  );
  const after = query.getPreviousPageParam(middle);
  assert.ok(before && after);
  await query.queryFn({ pageParam: before, signal });
  await query.queryFn({ pageParam: after, signal });
  assert.deepEqual(requests, [
    { threadId: "parent", limit: 40, around: { threadId: "c" } },
    { threadId: "parent", limit: 40, before: "b" },
    { threadId: "parent", limit: 40, after: "d" },
  ]);
  assert.deepEqual(query.getNextPageParam(empty, [empty], after), {
    around: { threadId: "d" },
  });
  const rows = visibleReplies([
    { ...empty, threads: [row("d", "edited"), row("e")] },
    middle,
    { ...empty, threads: [row("a"), row("secret", "hidden", true), row("b")] },
  ]);
  assert.deepEqual(
    rows.map((reply) => reply.body),
    ["a", "hidden", "b", "c", "edited", "e"],
  );
  assert.equal(query.getPreviousPageParam(empty), undefined);
  assert.notDeepEqual(query.queryKey, replyPages(api, "parent").queryKey);
});

test("a vanished target can fall back to the parent, an access denial or aborted fetch cannot", async () => {
  for (const status of [404, 403, 503]) {
    const requests: unknown[] = [];
    const error = Object.assign(new Error("Unavailable"), { status });
    const api = {
      call: async (_def: unknown, params: unknown) => {
        requests.push(params);
        if (requests.length === 1) throw error;
        return empty;
      },
    } as Pick<Workspace, "call">;
    const query = replyPages(api, "parent", "gone");
    const { signal } = new AbortController();
    const read = query.queryFn({ pageParam: query.initialPageParam, signal });
    if (status === 404) assert.equal(await read, empty);
    else await assert.rejects(read, (e) => e === error);
    assert.equal(requests.length, status === 404 ? 2 : 1);
    if (status === 404)
      assert.deepEqual(requests[1], { threadId: "parent", limit: 40 });
    requests.length = 0;
    await assert.rejects(
      query.queryFn({
        pageParam: query.initialPageParam,
        signal: AbortSignal.abort(),
      }),
      (e) => e === error,
    );
    assert.equal(requests.length, 1);
  }
});
