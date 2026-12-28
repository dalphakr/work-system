import assert from "node:assert/strict";
import { createHash, randomUUID as uuid } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reconcileAuthenticated } from "../src/ai-thread-mirror.ts";
import { DeviceContext } from "../src/device-context.ts";
import { PrivateStore } from "../src/private-store.ts";

// SQLite and the real delivery boundary, with a synthetic authenticated
// transport. The recorded inputs live on the transport side only.
async function fixture(t, child, revert, variant = "") {
  const dir = mkdtempSync(join(tmpdir(), "ws-earlier-"));
  let store = new PrivateStore(dir);
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const id = uuid(),
    channelId = uuid(),
    anchor = uuid(),
    parent = uuid(),
    owner = uuid(),
    workspace = uuid();
  const at = new Date().toISOString();
  const localRoot = variant === "local-root";
  const base = Array.from({ length: child ? 17 : localRoot ? 0 : 15 }, () =>
    uuid(),
  );
  const frozen = base.map((postId, i) => {
    const text = `Inherited ${i}`;
    return {
      kind: "post",
      postId,
      sourceThreadId: parent,
      role: "assistant",
      text,
      postRevision: 1,
      postRunId: uuid(),
      authorId: owner,
      createdAt: at,
      editedAt: null,
      bodyHash: createHash("sha256").update(text).digest("hex"),
    };
  });
  const side = {
    parentAiThreadId: parent,
    runId: uuid(),
    history: frozen,
    external: { channelId, threadId: anchor, excludeThreadIds: [parent, id] },
    parentHarness: null,
    parentSessionId: null,
    completedTurnId: null,
    activeRunId: null,
    eventCursor: 0,
    activeHistory: [],
  };
  let thread = {
    id,
    channelId,
    parentThreadId: child ? parent : anchor,
    projectId: null,
    cwd: dir,
    connectionId: "fixture",
    harness: "codex",
    sessionId: null,
    model: "fixture",
    createdAt: at,
    body: "Opening",
    imported: !child && !localRoot,
    ...(child && { side }),
  };
  store.saveThread(thread, true);
  store.db
    .prepare("INSERT OR IGNORE INTO acknowledged_roots VALUES(?)")
    .run(id);
  const line = (key, role, text, root = false) => ({
    type: "message",
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }],
    metadata: {
      thread_id: key,
      parent_id: root ? thread.parentThreadId : id,
      author: owner,
      agent: role === "user" ? null : "Fixture",
      posted_at: at,
      edited_at: null,
      visibility: "private",
      kind: root ? "thread" : role === "user" ? "prompt" : "answer",
    },
  });
  const opening = line(uuid(), "user", "Earlier topic");
  const remote = [
    opening,
    ...base.map((key, i) => line(key, "assistant", `Remote ${i}`)),
  ];
  const all = [],
    checks = [],
    prepared = [],
    assemblies = [];
  const state = { down: false, fault: "" };
  const n =
    variant === "limit" ? 6 : variant === "over-limit" ? 7 : child ? 4 : 3;
  // Keep revisions outside the visible rows. A private edit followed by
  // a revert still invalidates each input that included that output.
  const versions = new Map();
  const current = (entry) =>
    entry.inputs.every(
      ([post, version]) => (versions.get(post) ?? 1) === version,
    );
  const edit = (entry, text) => {
    const post = entry.run.answerId;
    versions.set(post, (versions.get(post) ?? 1) + 1);
    entry.body = text;
  };
  const rows = () => [
    ...(child || localRoot ? [] : state.down ? [opening] : remote),
    ...all.flatMap((entry) => {
      const { run } = entry;
      return [
        line(run.promptId, "user", run.prompt, run.promptId === id),
        ...(!state.down && !entry.omit && (entry.forceVisible || current(entry))
          ? [line(run.answerId, "assistant", entry.body)]
          : []),
      ];
    }),
  ];
  let cursor, inputs;
  const cache = {
    owner,
    workspace,
    authenticated: async () => {},
    serial: async (fn) =>
      fn({
        cacheThread: async (_, order) => {
          for (const { run } of all)
            order.record({
              post: {
                id: run.promptId,
                ai_thread_id: id,
                visibility: "private",
              },
              agentPostKind: run.promptId === id ? "thread" : "prompt",
              replayPromptKey: createHash("sha256")
                .update(run.promptId)
                .digest("hex"),
            });
          return {
            id,
            channelId,
            authorId: owner,
            agentPostKind: "thread",
            parentThreadId: thread.parentThreadId,
          };
        },
        history: async () => structuredClone(rows()),
      }),
    call: async (name, input) => {
      if (name === "aiThread.getSideHistory")
        return {
          side: child
            ? {
                ...side,
                baseRunId: side.runId,
                history: state.down ? [] : frozen,
              }
            : null,
        };
      if (name === "context.assemble") {
        assemblies.push(input);
        inputs = (input.replayAnswerIds ?? []).map((key) => [
          key,
          versions.get(key) ?? 1,
        ]);
        cursor = {
          sequence: assemblies.length,
          asOf: at,
          accessId: uuid(),
          receipt: `prepared_${assemblies.length}`,
        };
        if (state.fault === "missing-access") delete cursor.accessId;
        return {
          context: "",
          asOf: at,
          cursor,
          composition: {
            characters: 0,
            eventCount: 0,
            coveredUntil: null,
            threadIds: [],
            omitted: [],
            mode: state.down
              ? "rebuild"
              : input.cursor && !input.requireFull
                ? "delta"
                : "full",
          },
          unavailableAnswerIds:
            state.fault === "malformed" ||
            (state.fault === "admission" &&
              input.replayAnswerIds?.includes(all[0].run.answerId))
              ? [all[0].run.answerId]
              : [],
        };
      }
      if (name === "agentRun.checkPreparedContext") {
        assert.deepEqual(input, { channelId, threadId: anchor, cursor });
        prepared.push(cursor.accessId);
        return { allowed: state.fault !== "prepared" && current({ inputs }) };
      }
      assert.equal(name, "agentRun.get");
      const q = input.checkContextAccess;
      const prior = all.find((x) => x.run.id === q.runId);
      assert.equal(input.answerId, prior.run.answerId);
      assert.equal(q.accessId, prior.cursor.accessId);
      assert.equal(q.channelId, channelId);
      assert.equal(q.threadId, anchor);
      checks.push(q);
      if (state.fault === "source-revert" && q.sourceThreadIds) {
        const first = all[0];
        edit(first, "Replaced");
        edit(first, first.run.answer);
      }
      const allowed =
        !state.down &&
        !prior.omit &&
        current(prior) &&
        !prior.invalid &&
        !(state.fault === "denied" && q.sourceThreadIds) &&
        !(state.fault === "parent" && prior === all[0]) &&
        !(state.fault === "producer" && prior === all[1]);
      const selected = q.sourceThreadIds?.filter((v) =>
        prior.replay.includes(v),
      );
      if (state.fault === "partial") selected?.pop();
      if (state.fault === "reordered") selected?.reverse();
      return {
        run: null,
        items: [],
        nextCursor: 0,
        hasMore: false,
        contextAccessAllowed: allowed,
        ...(allowed &&
          selected && {
            contextSources: selected.map((threadId) => ({
              threadId,
              author: "Fixture",
              preview: "Never import this",
              private: state.fault !== "public",
            })),
          }),
      };
    },
  };
  const context = async () => {
    const run = store.newRun(
      thread,
      `Request ${all.length}`,
      (child || localRoot) && !all.length,
    );
    const d = new DeviceContext(
      store,
      thread,
      run,
      () => true,
      workspace,
      cache,
    );
    await d.prepare();
    return { d, run };
  };
  const finish = async ({ d, run }) => {
    await d.beforeSend();
    thread.sessionId ??= uuid();
    store.saveThread(thread, false);
    d.dispatch();
    Object.assign(run, {
      state: "completed",
      answer: `Answer ${all.length}`,
      endedAt: at,
    });
    store.saveRun(run);
    d.finish(true);
    store.db
      .prepare(
        "UPDATE run_delivery SET done=1,bound=1,last_state='completed' WHERE run_id=?",
      )
      .run(run.id);
    store.db.exec("UPDATE outbox SET synced=1");
    all.push({
      run,
      body: run.answer,
      cursor,
      inputs,
      replay: assemblies.at(-1).replayAnswerIds ?? [],
    });
  };
  const cp = () => store.retries.checkpoints.read(id);
  for (let i = 0; i < n; i++) {
    const turn = await context();
    if (i === n - 1 && variant === "prior-order") {
      const ids = cp().saved.replay.slice().reverse();
      store.db
        .prepare(
          "UPDATE device_context SET checkpoint=json_set(checkpoint,'$.replay',json(?)) WHERE thread_id=?",
        )
        .run(JSON.stringify(ids), id);
    }
    await finish(turn);
  }
  const witness = all[n - 2],
    tail = all[n - 1],
    earlier = all.slice(0, n - 2);
  const ids = earlier.map((e) => e.run.answerId);
  assert.deepEqual(witness.replay, [...base, ...ids]);
  assert.deepEqual(tail.replay, [...witness.replay, witness.run.answerId]);
  if (variant === "legacy")
    store.db
      .prepare(
        "UPDATE device_context SET checkpoint=json_remove(checkpoint,'$.preceding') WHERE thread_id=?",
      )
      .run(id);
  const reopen = () => {
    store.db.close();
    store = new PrivateStore(dir);
    thread = store.thread(id);
  };

  // Interrupt before or after a reduced turn. A synchronized prompt can
  // remain visible to its owner even when this run was never completed.
  if (localRoot || variant === "rejoin" || variant === "during-loss") {
    state.down = true;
    if (localRoot || variant === "rejoin") {
      await finish(await context());
      assert.deepEqual(cp().saved.replay, []);
      assert.ok(cp().saved.regrant);
      state.down = false;
    }
    const reduced = all.at(-1);
    const { d, run } = await context();
    const sent = localRoot || variant === "rejoin";
    await d.beforeSend();
    if (sent) d.dispatch();
    Object.assign(run, {
      state: sent ? "failed" : "interrupted",
      answer: sent ? "Incomplete output" : "",
      endedAt: at,
    });
    store.saveRun(run);
    d.finish(false);
    store.db
      .prepare(
        "UPDATE run_delivery SET done=1,bound=1,last_state=? WHERE run_id=?",
      )
      .run(run.state, run.id);
    store.db.exec("UPDATE outbox SET synced=1");
    all.push({
      run,
      body: run.answer,
      omit: true,
      cursor,
      inputs,
      replay: assemblies.at(-1).replayAnswerIds ?? [],
    });
    state.down = false;
    reopen();
    return {
      base,
      context,
      finish,
      cp,
      reopen,
      run,
      reduced,
      state,
      assemblies,
      all,
      originals: all.slice(0, n).map((x) => x.run.answerId),
    };
  }
  // A remote owner correction belongs only in the live thread.
  if (variant !== "unchanged-topic") opening.content[0].text = "Revised topic";
  state.down = true;
  const reduced = await context();
  assert.ok(reduced.d.priorRuns.every((r) => !r.answer));
  await finish(reduced);
  assert.deepEqual(cp().saved.replay, []);
  assert.ok(cp().saved.regrant);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM context_log").get().n,
    1,
  );
  state.down = false;
  edit(witness, "Changed answer");
  if (revert) edit(witness, witness.run.answer);
  assert.equal(witness.body === witness.run.answer, revert);
  assert.equal(current(witness), true);
  assert.equal(current(tail), false);
  reopen();
  reconcileAuthenticated(store, thread, rows(), owner);
  assert.equal(cp().uncertain, !revert);
  if (!revert) {
    const blocked = await context();
    assert.ok(blocked.d.priorRuns.slice(0, n).every((r) => !r.answer));
    await finish(blocked);
    reopen();
  }
  checks.length = prepared.length = assemblies.length = 0;
  return {
    all,
    earlier,
    witness,
    tail,
    ids,
    base,
    state,
    cache,
    checks,
    prepared,
    assemblies,
    cp,
    context,
    finish,
    store,
    thread,
    frozen,
    edit,
  };
}

for (const side of [false, true])
  for (const revert of [false, true]) {
    test(`earlier ${side ? "child" : "parent"} input survives a later answer ${revert ? "edit and revert" : "edit"}`, async (t) => {
      const f = await fixture(t, side, revert);
      const turn = await f.context();
      const { d } = turn;
      assert.deepEqual(
        d.priorRuns.slice(0, f.earlier.length + 2).map((r) => r.answer),
        [...f.earlier.map((x) => x.body), "", ""],
      );
      assert.equal(f.thread.sessionId, null);
      assert.deepEqual(
        f.assemblies.at(-1).replayAnswerIds.filter((id) => f.ids.includes(id)),
        f.ids,
      );
      if (side)
        assert.deepEqual(
          d.side.history.map((x) => x.postId),
          f.base,
        );
      await d.beforeSend();
      await f.finish(turn);
      assert.equal(f.prepared.length, 2);
      assert.equal(f.prepared[0], f.prepared[1]);
      const projections = f.checks.filter((c) => c.sourceThreadIds);
      assert.equal(projections.length, 3);
      for (const q of projections) {
        assert.equal(q.runId, f.witness.run.id);
        assert.deepEqual(q.sourceThreadIds, f.witness.replay);
      }
      for (const e of f.earlier)
        assert.ok(
          f.checks.filter((c) => !c.sourceThreadIds && c.runId === e.run.id)
            .length >= 3,
        );
      assert.ok(!f.checks.some((c) => c.runId === f.tail.run.id));
      assert.ok(!f.cp().saved.replay.includes(f.witness.run.answerId));
      assert.ok(!f.cp().saved.replay.includes(f.tail.run.answerId));
      assert.ok(f.ids.every((key) => f.cp().saved.replay.includes(key)));
      for (const { run } of [...f.earlier, f.witness, f.tail]) {
        assert.ok(
          f.store.retries.checkpoints.redacted(f.thread.id).has(run.answerId),
        );
        assert.equal(
          f.store.db
            .prepare("SELECT 1 FROM context_log WHERE run_id=?")
            .get(run.id),
          undefined,
        );
      }
    });
  }

for (const fault of [
  "denied",
  "partial",
  "reordered",
  "public",
  "producer",
  "admission",
]) {
  test(`a child check cannot choose a shorter list on ${fault}`, async (t) => {
    const f = await fixture(t, true, true);
    f.state.fault = fault;
    const { d } = await f.context();
    assert.ok(d.priorRuns.slice(0, 4).every((r) => !r.answer));
    assert.deepEqual(
      d.side.history.map((x) => x.postId),
      f.base,
    );
    const projections = f.checks.filter((q) => q.sourceThreadIds);
    assert.equal(projections.length, 1);
    assert.equal(projections[0].runId, f.witness.run.id);
    assert.deepEqual(projections[0].sourceThreadIds, f.witness.replay);
    assert.ok(
      !f.assemblies.at(-1).replayAnswerIds.some((id) => f.ids.includes(id)),
    );
  });
}

for (const fault of ["parent", "malformed"]) {
  test(`no child or frozen parent material after a ${fault} refusal`, async (t) => {
    const f = await fixture(t, true, true);
    f.state.fault = fault;
    const { d } = await f.context();
    assert.ok(d.priorRuns.slice(0, 4).every((r) => !r.answer));
    assert.deepEqual(d.side.history, []);
    assert.equal(f.checks.filter((q) => q.sourceThreadIds).length, 1);
  });
}

for (const failure of [
  "legacy",
  "prior-order",
  "ordering",
  "wrong-account",
  "missing-witness",
  "prior-marker",
  "missing-binding",
  "old-edit",
  "retired",
  "tool",
  "suppression",
  "tail-denial",
  "tail-revision",
  "witness-suppression",
  "late-branch",
]) {
  test(`no earlier substitution with ${failure}`, async (t) => {
    const f = await fixture(t, true, true, failure);
    const db = f.store.db,
      first = f.earlier[0].run;
    switch (failure) {
      case "legacy":
      case "prior-order":
        assert.equal(f.cp().saved.regrant.preceding, undefined);
        break;
      case "ordering":
        f.frozen.reverse();
        break;
      case "wrong-account":
        f.cache.owner = uuid();
        break;
      case "missing-witness":
        f.witness.omit = true;
        break;
      case "prior-marker":
        db.prepare(
          "UPDATE device_context SET checkpoint=json_set(checkpoint,'$.regrant.preceding',?)",
        ).run("0".repeat(64));
        break;
      case "missing-binding":
        db.prepare("DELETE FROM run_context_access WHERE run_id=?").run(
          f.witness.run.id,
        );
        break;
      case "old-edit":
        f.state.fault = "source-revert";
        break;
      case "retired":
        db.prepare("UPDATE run_delivery SET retired=1 WHERE run_id=?").run(
          first.id,
        );
        break;
      case "tool":
        db.prepare("INSERT INTO context_tool_runs VALUES(?)").run(first.id);
        break;
      case "suppression":
        db.prepare(
          "UPDATE context_revisions SET revision=2,suppressed=1 WHERE run_id=?",
        ).run(first.id);
        break;
      case "tail-revision":
        db.prepare(
          "UPDATE context_revisions SET revision=3,suppressed=1 WHERE run_id=?",
        ).run(f.tail.run.id);
        break;
      case "witness-suppression":
        db.prepare(
          "UPDATE context_revisions SET revision=1,suppressed=1 WHERE run_id=?",
        ).run(f.witness.run.id);
        break;
      case "tail-denial":
        f.tail.forceVisible = true;
        f.tail.invalid = true;
        break;
      case "late-branch":
        f.frozen[0].postRevision++;
        break;
    }
    if (failure === "wrong-account") {
      await assert.rejects(f.context(), { code: "context_unavailable" });
      assert.equal(f.checks.length, 0);
      return;
    }
    const { d } = await f.context();
    assert.ok(d.priorRuns.slice(0, 4).every((r) => !r.answer));
    const projections = f.checks.filter((q) => q.sourceThreadIds);
    if (failure === "tail-denial")
      assert.deepEqual(
        projections.map((q) => q.runId),
        [f.tail.run.id],
      );
    else if (failure === "old-edit")
      assert.deepEqual(
        projections.map((q) => q.runId),
        [f.witness.run.id],
      );
    else assert.equal(projections.length, 0);
  });
}
for (const fault of [
  "prepared",
  "projection",
  "download",
  "version",
  "producer",
]) {
  test(`dispatch rejects a late ${fault} change and preserves the previous cursor`, async (t) => {
    const f = await fixture(t, false, true);
    const saved = f.cp().saved.cursor;
    const { d } = await f.context();
    assert.equal(d.priorRuns[0].answer, f.earlier[0].body);
    await d.beforeSend();
    if (fault === "prepared") f.state.fault = "prepared";
    if (fault === "producer") f.earlier[0].invalid = true;
    if (fault === "version") {
      const first = f.earlier[0];
      f.edit(first, "Changed");
      f.edit(first, first.run.answer);
    }
    if (fault === "projection") f.witness.invalid = true;
    if (fault === "download") f.earlier[0].body = "Replaced";
    await assert.rejects(d.beforeSend(), { code: "context_unavailable" });
    d.finish(false);
    assert.equal(f.thread.sessionId, null);
    assert.deepEqual(f.cp().saved.cursor, saved);
  });
}

test("a retained session must drop a prefix denied on the next turn", async (t) => {
  const f = await fixture(t, true, true);
  const initial = await f.context();
  await f.finish(initial);
  assert.ok(f.ids.every((key) => f.cp().saved.replay.includes(key)));
  assert.ok(f.thread.sessionId);
  f.state.fault = "producer";
  const { d } = await f.context();
  assert.equal(f.thread.sessionId, null);
  assert.ok(d.priorRuns.slice(0, 4).every((r) => !r.answer));
  assert.ok(
    !f.assemblies.at(-1).replayAnswerIds.some((id) => f.ids.includes(id)),
  );
});

test("a change to the frozen parent after injection blocks dispatch", async (t) => {
  const f = await fixture(t, true, true);
  const { d } = await f.context();
  await d.beforeSend();
  f.frozen[0].postRevision++;
  await assert.rejects(d.beforeSend(), { code: "context_unavailable" });
  d.finish(false);
  assert.ok(!f.cp().saved.replay.some((id) => f.ids.includes(id)));
});

test("a rejected whole history proof cannot be retried with the earlier one", async (t) => {
  const f = await fixture(t, false, true, "unchanged-topic");
  const { d } = await f.context();
  assert.ok(d.priorRuns.slice(0, 3).every((r) => !r.answer));
  assert.ok(f.checks.at(-1).runId === f.tail.run.id);
  assert.ok(
    !f.assemblies.at(-1).replayAnswerIds.some((id) => f.ids.includes(id)),
  );
});

for (const variant of ["limit", "over-limit"]) {
  test(`preceding input needs one whole batch of producers at the ${variant} boundary`, async (t) => {
    const f = await fixture(t, false, true, variant);
    const { d } = await f.context();
    const answers = d.priorRuns
      .slice(0, f.earlier.length + 2)
      .filter((r) => r.answer)
      .map((r) => r.answerId);
    assert.deepEqual(answers, variant === "limit" ? f.ids : []);
    assert.equal(f.checks.length, variant === "limit" ? 5 : 0);
  });
}

for (const branch of ["parent", "local-root", "side"]) {
  const side = branch === "side";
  for (const fault of ["", "partial", "denied", "reduced", "producer"]) {
    test(`a failed return cannot use an ordinary ${branch} replay to bypass ${fault || "a new access check"}`, async (t) => {
      const f = await fixture(
        t,
        side,
        true,
        branch === "local-root" ? branch : "rejoin",
      );
      if (fault === "producer") f.all[side ? 1 : 0].invalid = true;
      else if (fault === "reduced") f.reduced.invalid = true;
      else f.state.fault = fault;
      const expected = fault ? [] : f.originals.slice(0, -1);
      for (let i = 0; i < 3; i++) {
        const turn = await f.context();
        const { d } = turn;
        await d.beforeSend();
        assert.ok(!d.priorRuns.some((r) => r.id === f.run.id));
        assert.deepEqual(
          d.priorRuns
            .filter((r) => r.answer && f.originals.includes(r.answerId))
            .map((r) => r.answerId),
          expected,
        );
        const imported = side
          ? d.side.history.map((x) => x.postId)
          : d.messages
              .filter((m) => m.role === "assistant")
              .map((m) => m.metadata.thread_id);
        assert.deepEqual(imported, f.base);
        await f.finish(turn);
        assert.deepEqual(
          f.cp().saved.replay.filter((id) => f.originals.includes(id)),
          expected,
        );
        f.reopen();
      }
    });
  }
}
test("an abandoned side prompt before a reduced checkpoint is never replayed", async (t) => {
  const f = await fixture(t, true, true, "during-loss");
  const turn = await f.context();
  await turn.d.beforeSend();
  assert.ok(!turn.d.priorRuns.some((r) => r.id === f.run.id));
  assert.ok(
    !turn.d.messages.some((m) => m.metadata.thread_id === f.run.promptId),
  );
  await f.finish(turn);
});
test("a restored parent requires current access evidence with empty external text", async (t) => {
  const f = await fixture(t, false, true, "rejoin");
  const saved = f.cp().saved;
  f.state.fault = "missing-access";
  await assert.rejects(f.context(), { code: "context_unavailable" });
  assert.deepEqual(f.cp().saved, saved);
});
