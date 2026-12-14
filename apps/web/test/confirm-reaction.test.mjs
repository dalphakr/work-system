import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient } from "@tanstack/react-query";
import { createServer } from "vite";

test("a reaction response updates only the changed emoji and keeps other readers and newer post state", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { key, refreshReactions } = await vite.ssrLoadModule(
    "/src/features/conversations/data.ts",
  );
  const { commitReaction } = await vite.ssrLoadModule(
    "/src/features/conversations/thread-reactions.ts",
  );
  const viewer = (id) => ({
    session: { workspace: { id: "w" }, member: { id } },
  });
  const client = new QueryClient();
  t.after(() => client.clear());
  const a = viewer("a");
  const scope = key(a);
  const detail = [...scope, "thread", "post"];
  const other = [...key(viewer("b")), "thread", "post"];
  const party = { emoji: "🎉", count: 2, mine: true };
  const thumb = { emoji: "👍", count: 1, mine: true };
  const before = {
    thread: { id: "post", body: "new edit", reactions: [party] },
    ancestors: [],
  };
  client.setQueryData(detail, before);
  client.setQueryData(other, before);
  client.setQueryData([...scope, "members"], []);
  client.setQueryData([...scope, "list"], {
    pages: [{ threads: [before.thread] }],
    pageParams: [],
  });
  client.setQueryData([...scope, "home-feed"], {
    pages: [[before.thread]],
    pageParams: [],
  });
  client.setQueryData([...scope, "shares"], [before.thread]);
  commitReaction(
    client,
    a,
    { threadId: "post", emoji: "👍", add: true },
    {
      id: "post",
      body: "old edit",
      reactions: [thumb, { ...party, count: 1, mine: false }],
    },
  );
  assert.deepEqual(client.getQueryData(detail).thread, {
    ...before.thread,
    reactions: [thumb, party],
  });
  assert.deepEqual(client.getQueryData([...scope, "shares"])[0].reactions, [
    thumb,
    party,
  ]);
  await refreshReactions(client, a);
  assert.deepEqual(client.getQueryData(other), before);
  assert.equal(client.getQueryState(other).isInvalidated, false);
  assert.equal(
    client.getQueryState([...scope, "members"]).isInvalidated,
    false,
  );
  for (const list of ["list", "home-feed", "shares"]) {
    assert.equal(client.getQueryState([...scope, list]).isInvalidated, true);
  }
});
