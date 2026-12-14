import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { modelListKey, modelRecoveryQuery } from "../src/model-recovery.ts";

const workspace = { id: "workspace" };
const personal = { scope: "personal", status: "needs_attention" };
const healthy = { scope: "workspace", status: "ready" };
const unhealthy = { scope: "workspace", status: "needs_attention" };
const session = (role, active = true) => ({
  workspace,
  member: { id: "viewer", role, active },
});

test("only active owners and admins in a ready workspace see a shared model failure", () => {
  for (const role of ["owner", "admin", "member"]) {
    for (const setup of [
      undefined,
      "owner_required",
      "model_required",
      "ready",
    ]) {
      for (const active of [false, true]) {
        const query = modelRecoveryQuery(session(role, active), setup);
        const allowed = setup === "ready" && role !== "member" && active;
        assert.equal(query.enabled, allowed);
        assert.equal(query.select({ models: [healthy, personal] }), false);
        assert.equal(query.select({ models: [unhealthy, personal] }), allowed);
      }
    }
  }
});

test("a full refresh retains an ongoing failure, clears it after recovery, and hides cached admin data on demotion", async (t) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  let list = [unhealthy];
  const query = modelRecoveryQuery(session("owner"), "ready");
  const observer = new QueryObserver(client, {
    ...query,
    queryFn: async () => ({ models: list }),
  });
  const key = modelListKey(workspace.id, "viewer");
  assert.deepEqual(key, query.queryKey);
  const unsubscribe = observer.subscribe(() => {});
  t.after(() => {
    unsubscribe();
    client.clear();
  });
  await observer.refetch();
  assert.equal(observer.getCurrentResult().data, true);
  await client.invalidateQueries({ queryKey: key, exact: true });
  assert.equal(observer.getCurrentResult().data, true);
  list = [healthy, personal];
  await client.invalidateQueries({ queryKey: key, exact: true });
  assert.equal(observer.getCurrentResult().data, false);
  client.setQueryData(key, { models: [unhealthy] });
  observer.setOptions(modelRecoveryQuery(session("member"), "ready"));
  assert.equal(observer.getCurrentResult().data, false);
  assert.equal(
    client.getQueryData(modelListKey(workspace.id, "other")),
    undefined,
  );
});
