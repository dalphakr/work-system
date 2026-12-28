import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { liveRefresh } from "../src/live-refresh.ts";

function session() {
  let awake = true;
  const cache = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 20_000, gcTime: Infinity },
    },
  });
  const refresh = liveRefresh(cache, () => awake);
  const listeners = new Set<() => void>();
  function read(group: string, initial?: string) {
    const queryKey = [group, "inbox"] as const;
    const calls: Array<{
      resolve: (v: string) => void;
      reject: (e: Error) => void;
    }> = [];
    const watch = new QueryObserver(cache, {
      queryKey,
      initialData: initial,
      queryFn: () =>
        new Promise<string>((resolve, reject) =>
          calls.push({ resolve, reject }),
        ),
    });
    const leave = watch.subscribe(() => {});
    listeners.add(leave);
    return {
      calls,
      response(index: number) {
        const request = calls[index];
        assert.ok(request, `Expected a pending request at index ${index}`);
        return request;
      },
      leave,
      result: () => watch.getCurrentResult().data,
      stale: () => cache.getQueryState(queryKey)?.isInvalidated,
    };
  }
  return {
    read,
    refresh,
    pause() {
      awake = false;
    },
    clear: () => cache.clear(),
    dispose() {
      refresh.dispose();
      for (const leave of listeners) leave();
      cache.clear();
    },
  };
}

test("several updates while one history request is in progress require one trailing read", async (t) => {
  const s = session();
  t.after(() => s.dispose());
  const replies = s.read("chat", "June 12");
  const photo = s.read("avatar");
  const groups = new Set(["chat"]);
  s.refresh.invalidate(groups);
  assert.equal(replies.calls.length, 1);
  for (let event = 0; event < 8; event++) s.refresh.invalidate(groups);
  replies.response(0).resolve("June 15");
  await setImmediate();
  assert.equal(replies.calls.length, 2);
  replies.response(1).resolve("June 17");
  photo.response(0).resolve("photo");
  await setImmediate();
  assert.equal(replies.result(), "June 17");
  assert.equal(replies.stale(), false);
  assert.equal(replies.calls.length, 2);
  assert.equal(photo.calls.length, 1);
});

test("a slow second read can itself be superseded, even if the first one failed", async (t) => {
  const s = session();
  t.after(() => s.dispose());
  const thread = s.read("chat");
  s.refresh.invalidate();
  thread.response(0).reject(new Error("Offline"));
  await setImmediate();
  assert.equal(thread.calls.length, 2);
  s.refresh.invalidate();
  thread.response(1).resolve("first edit");
  await setImmediate();
  assert.equal(thread.calls.length, 3);
  thread.response(2).resolve("last edit");
  await setImmediate();
  assert.equal(thread.result(), "last edit");
  assert.equal(thread.calls.length, 3);
});

test("a pending media refresh cannot delay discussion updates", async (t) => {
  const s = session();
  t.after(() => s.dispose());
  const reader = s.read("files");
  const channel = s.read("chat");
  s.refresh.invalidate();
  channel.response(0).resolve("before");
  await setImmediate();
  assert.equal(channel.calls.length, 2);
  channel.response(1).resolve("after");
  await setImmediate();
  assert.equal(channel.result(), "after");
  assert.equal(reader.calls.length, 1);
  reader.leave();
  reader.response(0).resolve("cached file");
  await setImmediate();
  assert.equal(reader.calls.length, 1);
  assert.equal(reader.stale(), true);
});

test("pausing, dropping the workspace or replacing an entry prevents delayed requests", async () => {
  for (const stop of ["pause", "dispose", "clear"] as const) {
    const s = session();
    try {
      const page = s.read("chat");
      s.refresh.invalidate();
      s[stop]();
      const next = stop === "clear" ? s.read("chat", "Other user") : null;
      page.response(0).resolve("cached result");
      await setImmediate();
      assert.equal(page.calls.length, 1, stop);
      if (stop === "pause") assert.equal(page.stale(), true);
      if (next) {
        assert.equal(next.calls.length, 0);
        assert.equal(next.result(), "Other user");
      }
    } finally {
      s.dispose();
    }
  }
});
