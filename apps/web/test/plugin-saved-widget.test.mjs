import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  openSavedWidget,
  savedWidgetReference,
} from "../src/features/plugins/saved-widget.ts";

const ref = {
  plugin: "crm",
  resource: "ui://crm/company-card",
  result: randomUUID(),
};
const body = `{% ws_widget resource="${ref.resource}" result='${ref.result}' plugin="crm" /%}`;

test("posted widget lookup uses the whole widget block and its saved result", () => {
  assert.deepEqual(savedWidgetReference(body), ref);
  for (const invalid of [
    "prefix " + body,
    body + body,
    body.replace('plugin="crm"', 'plugin="old" plugin="crm"'),
    body.replace('plugin="crm"', 'plugin="crm" run="another"'),
    body.replace(ref.result, "missing-id"),
    body.replace("ui://", "https://"),
  ])
    assert.equal(savedWidgetReference(invalid), undefined);
});

test("widget open binds the recorded UI and discards responses from a retired frame", async () => {
  const controller = new AbortController();
  const payload = {
    id: ref.result,
    resource: { uri: ref.resource },
    result: { _meta: { child: "only" } },
  };
  const open = (result) =>
    openSavedWidget(ref, controller.signal, async (command, input, signal) => {
      assert.equal(command.name, "plugin.openWidget");
      assert.deepEqual(input, ref);
      assert.equal(signal, controller.signal);
      return result;
    });
  assert.equal(await open(payload), payload);
  for (const mismatch of [
    { id: randomUUID() },
    { resource: { uri: "ui://crm/other" } },
  ])
    await assert.rejects(open({ ...payload, ...mismatch }), /does not match/);
  const retired = open(payload);
  controller.abort();
  await assert.rejects(retired, { name: "AbortError" });
});

test("only a saved paragraph from the current parent can declare its widget", async () => {
  const { parentDocument } = await import(
    "../src/features/plugins/document-reference.ts"
  );
  const doc = parentDocument("ws-file://project/docs/widget.md", "parent-a");
  for (const text of [
    "a " + body,
    body + " trailing text",
    "`" + body + "`",
    "~~~\n" + body + "\n~~~",
    "---\nkey: value\n\n" + body + "\n\n---",
    "$$\n\n" + body + "\n\n$$",
    "    " + body,
  ]) {
    doc.record(text, {});
    assert.equal(doc.hasEmbed(body), false, text);
  }
  const changes = [];
  const unsubscribe = doc.watchEmbed(body, () =>
    changes.push(doc.hasEmbed(body)),
  );
  doc.record("Introduction\n\n" + body + "\n\nFooter", {});
  assert.equal(doc.hasEmbed(body), true);
  assert.equal(doc.hasEmbed(body.replace("crm", "other")), false);
  doc.record(body, {});
  doc.record("Removed", {});
  unsubscribe();
  doc.record(body, {});
  assert.deepEqual(changes, [true, false]);
});

for (const outcome of [
  "allowed",
  "deleted",
  "replaced",
  "unbound",
  "just-bound",
  "closed-before-expiry",
]) {
  test(`saved document widget checks the same parent before delivering a ${outcome} result`, {
    timeout: 3000,
  }, async (t) => {
    const { App } = await import("@modelcontextprotocol/ext-apps");
    const { embedTransport } = await import(
      "../src/features/plugins/embed-lease.ts"
    );
    const { connectResultGuest } = await import(
      "../src/features/plugins/result-guest.ts"
    );
    const expiring = ["unbound", "just-bound", "closed-before-expiry"].includes(
      outcome,
    );
    const deadline = "2026-12-05T10:02:39.288Z";
    if (expiring)
      t.mock.timers.enable({
        apis: ["Date", "setTimeout"],
        now: Date.parse(deadline) - 1,
      });
    const input = { query: "한빛" };
    const result = { content: [], _meta: { childOnly: "한빛" } };
    const record = {
      id: ref.result,
      pluginId: randomUUID(),
      releaseId: randomUUID(),
      resource: { uri: ref.resource, text: "<main>CRM</main>" },
      csp: {},
      input,
      result,
    };
    const channel = new MessageChannel();
    const controller = new AbortController();
    const done = Promise.withResolvers(),
      loaded = Promise.withResolvers();
    const app = new App(
      { name: "CRM", version: "1" },
      {},
      { autoResize: false },
    );
    const received = [];
    app.ontoolinput = (payload) => received.push(payload.arguments);
    app.ontoolresult = (payload) => received.push(payload);
    channel.port2.onmessage = ({ data }) => {
      if (data.method === "ui/notifications/sandbox-resource-ready")
        loaded.resolve(data.params.html);
    };
    let expires = 0;
    let opens = 0;
    const disconnect = connectResultGuest(
      embedTransport(channel.port1),
      (signal) =>
        openSavedWidget(
          { ...ref, parentViewId: "merged-file" },
          signal,
          async (command, args) => {
            assert.equal(command.name, "plugin.openWidget");
            assert.deepEqual(args, { ...ref, parentViewId: "merged-file" });
            opens++;
            if (opens === 2 && outcome === "deleted") throw Error("not_found");
            if (opens === 2 && outcome === "replaced")
              return { ...record, releaseId: randomUUID() };
            if (expiring && (outcome !== "just-bound" || opens === 1))
              return { ...record, unboundExpiresAt: deadline };
            return record;
          },
        ),
      controller.signal,
      {
        startProxy() {
          channel.port2.postMessage({
            jsonrpc: "2.0",
            method: "ui/notifications/sandbox-proxy-ready",
            params: {},
          });
        },
        ready: () => done.resolve("ready"),
        resize() {},
        failed: () => done.resolve("unavailable"),
        expired: () => {
          expires++;
        },
      },
    );
    t.after(async () => {
      controller.abort();
      disconnect();
      await app.close();
      channel.port1.close();
      channel.port2.close();
    });
    assert.match(await loaded.promise, /Content-Security-Policy/);
    assert.deepEqual(received, []);
    await app.connect(embedTransport(channel.port2));
    const allowed = outcome === "allowed" || expiring;
    assert.equal(await done.promise, allowed ? "ready" : "unavailable");
    assert.equal(opens, 2);
    if (allowed) {
      // The SDK returns once it posts. Drain the guest MessagePort in order.
      const delivered = Promise.withResolvers();
      channel.port2.addEventListener("message", ({ data }) => {
        if (data.drained) delivered.resolve();
      });
      channel.port1.postMessage({ drained: true });
      await delivered.promise;
    }
    assert.deepEqual(received, allowed ? [input, result] : []);
    if (expiring) {
      assert.equal(expires, 0);
      if (outcome === "closed-before-expiry") disconnect();
      t.mock.timers.tick(1);
      assert.equal(expires, outcome === "unbound" ? 1 : 0);
    }
  });
}
