import assert from "node:assert/strict";
import test from "node:test";
import { fileTransition } from "./file-transition.ts";

test("rapid file switches cancel stale transitions after awaiting flush", async () => {
  const transition = fileTransition();
  const flushes = [];
  const loaded = [];
  const disposed = [];
  let active = {
    uri: "ws-file://a.md",
    disposed: false,
    flush() {
      const deferred = Promise.withResolvers();
      flushes.push(deferred);
      return deferred.promise;
    },
    dispose() {
      this.disposed = true;
      disposed.push(this.uri);
    },
  };

  function open(uri) {
    return transition.switchFile(
      () => active.flush(),
      async () => {
        active.dispose();
        const sync = {
          uri,
          disposed: false,
          flush: () => Promise.resolve(true),
          dispose() {
            this.disposed = true;
            disposed.push(uri);
          },
          load() {
            assert.equal(
              this.disposed,
              false,
              `load ran on disposed sync for ${uri}`,
            );
            loaded.push(uri);
          },
        };
        active = sync;
        sync.load();
      },
    );
  }

  const first = open("ws-file://b.md");
  const second = open("ws-file://c.md");
  assert.equal(flushes.length, 2);

  // Resolve the second flush first so the stale first call resumes after C is active.
  flushes[1].resolve(true);
  assert.equal(await second, true);
  flushes[0].resolve(true);
  assert.equal(await first, false);

  assert.equal(active.uri, "ws-file://c.md");
  assert.equal(active.disposed, false);
  assert.deepEqual(loaded, ["ws-file://c.md"]);
  assert.deepEqual(disposed, ["ws-file://a.md"]);
});

test("in-order flush resolution skips intermediate file B when C is already latest", async () => {
  const transition = fileTransition();
  const flush = Promise.withResolvers();
  const activated = [];

  const first = transition.switchFile(
    () => flush.promise,
    () => {
      activated.push("ws-file://b.md");
    },
  );
  const second = transition.switchFile(
    () => flush.promise,
    () => {
      activated.push("ws-file://c.md");
    },
  );

  flush.resolve(true);
  assert.equal(await first, false);
  assert.equal(await second, true);
  assert.deepEqual(activated, ["ws-file://c.md"]);
});

test("staying on the current file supersedes an in-flight switch", async () => {
  const transition = fileTransition();
  const flush = Promise.withResolvers();
  const activated = [];

  const pending = transition.switchFile(
    () => flush.promise,
    () => {
      activated.push("ws-file://b.md");
    },
  );
  assert.equal(transition.stayCurrent(), true);
  flush.resolve(true);
  assert.equal(await pending, false);
  assert.deepEqual(activated, []);
});

test("closing or a failed flush stops the pending transition", async () => {
  const failed = fileTransition();
  let activated = 0;
  assert.equal(
    await failed.switchFile(
      () => Promise.resolve(false),
      () => {
        activated++;
      },
    ),
    false,
  );
  assert.equal(activated, 0);

  const closed = fileTransition();
  const flush = Promise.withResolvers();
  const pending = closed.switchFile(
    () => flush.promise,
    () => {
      activated++;
    },
  );
  closed.close();
  assert.equal(closed.stayCurrent(), false);
  flush.resolve(true);
  assert.equal(await pending, false);
  assert.equal(activated, 0);
});
