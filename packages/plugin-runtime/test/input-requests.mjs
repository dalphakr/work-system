import assert from "node:assert/strict";
import test from "node:test";
import { MemberInputs } from "@work-system/plugin-runtime";

const plugin = { pluginId: "p", displayName: "CAD" };
const form = {
  message: "Which part?",
  requestedSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      count: { type: "integer", minimum: 1 },
      size: { type: "string", enum: ["S", "L"] },
    },
    required: ["name"],
  },
};

test("a plugin's input request waits for the member it was asked of and checks the answer (07 PB-09)", async () => {
  const inputs = new MemberInputs();
  const view = { viewId: "v" };
  const { onRequest, end } = inputs.ask("alice", view, plugin);
  assert.equal(onRequest("files/read", {}), undefined);
  const asked = onRequest("elicitation/create", form);
  const [request] = inputs.list("alice", view);
  assert.equal(request.displayName, "CAD");
  assert.equal(request.message, "Which part?");
  // Another member, or another view, sees nothing and cannot answer.
  assert.deepEqual(inputs.list("bob", view), []);
  assert.deepEqual(inputs.list("alice", { viewId: "w" }), []);
  assert.equal(
    inputs.answer("bob", request.requestId, "accept", { name: "x" }),
    "missing",
  );
  // An answer that does not fit the form is refused with the field and why,
  // and the request stays.
  assert.deepEqual(inputs.answer("alice", request.requestId, "accept", {}), {
    field: "name",
    message: "This field is required.",
  });
  assert.deepEqual(
    inputs.answer("alice", request.requestId, "accept", {
      name: "x",
      size: "M",
    }),
    { field: "size", message: "Select an available option." },
  );
  assert.deepEqual(
    inputs.answer("alice", request.requestId, "accept", {
      name: "x",
      count: 1.5,
    }),
    { field: "count", message: "Enter a whole number." },
  );
  assert.deepEqual(
    inputs.answer("alice", request.requestId, "accept", {
      name: "x",
      count: 0,
    }),
    { field: "count", message: "Enter 1 or more." },
  );
  assert.equal(
    inputs.answer("alice", request.requestId, "accept", {
      name: "Bracket",
      count: 2,
      size: "L",
    }),
    "answered",
  );
  assert.deepEqual(await asked, {
    action: "accept",
    content: { name: "Bracket", count: 2, size: "L" },
  });
  assert.deepEqual(inputs.list("alice", view), []);
  assert.equal(inputs.answer("alice", request.requestId, "decline"), "missing");

  // Decline carries no content.
  const declined = onRequest("elicitation/create", form);
  const [second] = inputs.list("alice", view);
  inputs.answer("alice", second.requestId, "decline", { name: "x" });
  assert.deepEqual(await declined, { action: "decline" });

  // A request still open when its call ends is cancelled.
  const open = onRequest("elicitation/create", form);
  end();
  assert.deepEqual(await open, { action: "cancel" });
  // A request that is not a form is cancelled at once.
  assert.deepEqual(
    await onRequest("elicitation/create", { mode: "url", url: "https://x" }),
    { action: "cancel" },
  );
});

test("a plugin's input request with no answer is cancelled after the wait, and a closed view cancels its own (07 PB-09)", async () => {
  const inputs = new MemberInputs(50);
  // The wait does not hold the process open, so the test does.
  const alive = setTimeout(() => {}, 5000);
  const waited = inputs
    .ask("alice", { callId: "c" }, plugin)
    .onRequest("elicitation/create", form);
  assert.deepEqual(await waited, { action: "cancel" });
  assert.deepEqual(inputs.list("alice", { callId: "c" }), []);
  clearTimeout(alive);

  const views = new MemberInputs();
  const closed = views
    .ask("alice", { viewId: "v" }, plugin)
    .onRequest("elicitation/create", form);
  const kept = views
    .ask("alice", { viewId: "w" }, plugin)
    .onRequest("elicitation/create", form);
  views.cancel(({ target }) => "viewId" in target && target.viewId === "v");
  assert.deepEqual(await closed, { action: "cancel" });
  assert.equal(views.list("alice", { viewId: "w" }).length, 1);
  views.cancel(() => true);
  assert.deepEqual(await kept, { action: "cancel" });
});
