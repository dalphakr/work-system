import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import { customFileRequest } from "../src/features/plugins/custom-file-request.ts";

test("one focused click opens one creation dialog and returns its file URI or empty cancellation", async () => {
  let time = 0;
  const requests = customFileRequest(() => time);
  const signal = new AbortController().signal;
  const input = {
    extension: "company",
    projectId: "project",
    folder: "Clients",
  };
  const finished = Promise.withResolvers();
  const calls = [];
  const show = (args, received) => {
    calls.push(args);
    assert.equal(received, signal);
    return finished.promise;
  };
  const open = () => requests.open(input, true, show, signal);
  await assert.rejects(open(), { code: "forbidden" });
  requests.observeClick();
  await assert.rejects(requests.open(input, false, show, signal), {
    code: "forbidden",
  });
  requests.observeClick();
  await assert.rejects(requests.open(input, true, undefined, signal), {
    code: "forbidden",
  });
  requests.observeClick();
  time += 2000;
  await assert.rejects(open(), { code: "forbidden" });
  requests.observeClick();
  const created = open();
  requests.observeClick();
  await assert.rejects(open(), { code: "forbidden" });
  const file = { uri: "ws-file://project/Clients/Example.company" };
  finished.resolve(file);
  assert.deepEqual(await created, file);
  assert.deepEqual(calls, [input]);
  await assert.rejects(open(), { code: "forbidden" });
  requests.observeClick();
  assert.deepEqual(
    await requests.open(input, true, async () => null, signal),
    {},
  );
});

test("the creating frame cannot override its plugin, source or project-relative folder", async () => {
  const requests = customFileRequest(() => 0);
  for (const extra of [
    { pluginId: "other" },
    { source: "dev" },
    { folder: "../elsewhere" },
  ]) {
    requests.observeClick();
    await assert.rejects(
      requests.open(
        { extension: "company", ...extra },
        true,
        () => assert.fail(),
        new AbortController().signal,
      ),
      (error) => {
        assert.ok(
          error instanceof CommandError,
          `Expected CommandError, got ${error?.name}: ${error?.message}`,
        );
        assert.equal(error.code, "invalid_input");
        assert.equal(error.status, 400);
        assert.ok(error.message.length > 0);
        assert.equal(error.message.trimStart().startsWith("["), false);
        return true;
      },
    );
  }
});
