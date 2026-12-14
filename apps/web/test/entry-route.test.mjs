import assert from "node:assert/strict";
import test from "node:test";
import { resolveEntry } from "../src/entry-route.ts";

test("public account links precede any remembered session", async (t) => {
  const request = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Unexpected request");
  });
  for (const kind of ["reset", "invite"]) {
    assert.deepEqual(
      await resolveEntry(
        `/${kind}/example_token`,
        new AbortController().signal,
      ),
      { kind: "account", route: { kind, token: "example_token" } },
    );
  }
  assert.equal(request.mock.callCount(), 0);
});
test("a broken account link reaches the server's invalid-link check without restoring a session", async (t) => {
  const request = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Unexpected request");
  });
  for (const kind of ["reset", "invite"]) {
    for (const [path, token] of [
      ["cut%", "cut%"],
      ["%E0%A4", "%E0%A4"],
      ["token%2Esignature/", "token.signature"],
      ["token%252Esignature", "token%2Esignature"],
    ]) {
      assert.deepEqual(
        await resolveEntry(`/${kind}/${path}`, new AbortController().signal),
        { kind: "account", route: { kind, token } },
      );
    }
  }
  assert.equal(request.mock.callCount(), 0);
});
test("restoring a cookie opens the first-model gate until registration completes", async (t) => {
  const me = {
    member: {
      id: "m",
      name: "Owner",
      email: "owner@example.test",
      active: true,
      role: "owner",
    },
    workspace: { id: "w", name: "Test" },
    preferences: { navigation: {} },
  };
  let needsModel = true,
    signedIn = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("server.getInfo"))
      return Response.json({
        workspaceModelRequired: needsModel,
        workspace: me.workspace,
        setupRequired: false,
        setupCodeRequired: false,
        setup_state: needsModel ? "model_required" : "ready",
        emailEnabled: false,
        version: "0.1",
      });
    assert.equal(url, "/api/commands/me.get");
    return signedIn
      ? Response.json(me)
      : Response.json(
          { error: { code: "unauthenticated", message: "Please sign in." } },
          { status: 401 },
        );
  });
  const load = () => resolveEntry("/", new AbortController().signal);
  assert.equal((await load()).route.kind, "workspace-model");
  signedIn = false;
  assert.equal((await load()).route.kind, "sign-in");
  signedIn = true;
  needsModel = false;
  assert.equal((await load()).kind, "ready");
});
test("a fresh entry starts its session read before server info settles, while setup wins over a missing session", async (t) => {
  const info = Promise.withResolvers();
  const started = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/api/commands/me.get");
    started.resolve();
    return Response.json(
      { error: { code: "unauthenticated", message: "Please sign in." } },
      { status: 401 },
    );
  });
  const entry = resolveEntry(
    "/",
    new AbortController().signal,
    () => info.promise,
  );
  await started.promise;
  info.resolve({ setupRequired: true });
  assert.deepEqual(await entry, { kind: "account", route: { kind: "setup" } });
});
