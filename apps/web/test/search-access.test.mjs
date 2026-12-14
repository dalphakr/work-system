import assert from "node:assert/strict";
import test from "node:test";
import {
  onlineManager,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import {
  checkedSearchData,
  searchReadPending,
  watchSearchAccess,
} from "../src/features/search/access.ts";

const scope = ["workspace-search", "workspace", "viewer"];
const result = [...scope, "threads"];
const historical = [...scope, "previous", "threads"];
const filters = [...scope, "filter-channels"];
const otherViewer = ["workspace-search", "workspace", "other", "threads"];
const before = {
  results: [{ snippet: "Confidential", location: "Private project" }],
  count: 1,
};
const after = { results: [], count: 0 };

test("access changes clear search history and discard an in-flight response", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const events = new EventTarget();
  for (const key of [result, historical, filters, otherViewer]) {
    client.setQueryData(key, before);
  }
  watchSearchAccess(client, scope, events);
  watchSearchAccess(client, scope, events);

  const delayed = Promise.withResolvers();
  const refreshed = Promise.withResolvers();
  const requests = [];
  const observer = new QueryObserver(client, {
    queryKey: result,
    refetchOnMount: "always",
    queryFn: ({ signal }) => {
      requests.push(signal);
      return requests.length === 1 ? delayed.promise : refreshed.promise;
    },
  });
  const updated = Promise.withResolvers();
  const unsubscribe = observer.subscribe((value) => {
    if (checkedSearchData(value) === after) updated.resolve();
  });
  t.after(unsubscribe);
  assert.equal(checkedSearchData(observer.getCurrentResult()), undefined);

  events.dispatchEvent(new Event("work-system:plugin-access-changed"));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].aborted, true);
  for (const key of [result, historical, filters]) {
    assert.equal(client.getQueryData(key), undefined);
  }
  assert.deepEqual(client.getQueryData(otherViewer), before);
  delayed.resolve(before);
  await delayed.promise;
  assert.equal(checkedSearchData(observer.getCurrentResult()), undefined);
  refreshed.resolve(after);
  await updated.promise;
  assert.deepEqual(checkedSearchData(observer.getCurrentResult()), after);
});

test("offline results stay hidden and reconnect verifies a recent history key", async (t) => {
  const client = new QueryClient();
  t.after(() => {
    onlineManager.setOnline(true);
    client.clear();
  });
  const events = new EventTarget();
  client.setQueryData(historical, before);
  watchSearchAccess(client, scope, events);
  onlineManager.setOnline(false);
  events.dispatchEvent(new Event("offline"));
  assert.equal(client.getQueryData(historical), undefined);

  const observer = new QueryObserver(client, {
    queryKey: historical,
    queryFn: async () => after,
    refetchOnMount: "always",
    refetchOnReconnect: false,
  });
  const updated = Promise.withResolvers();
  const unsubscribe = observer.subscribe((value) => {
    if (checkedSearchData(value) === after) updated.resolve();
  });
  t.after(unsubscribe);
  assert.equal(checkedSearchData(observer.getCurrentResult()), undefined);
  onlineManager.setOnline(true);
  events.dispatchEvent(new Event("work-system:reconnected"));
  await updated.promise;
  assert.deepEqual(checkedSearchData(observer.getCurrentResult()), after);
});

test("project, RDB, and channel revocation events clear cached search results (05 SR-15)", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const events = new EventTarget();
  client.setQueryData(result, before);
  client.setQueryData(historical, before);
  watchSearchAccess(client, scope, events);

  events.dispatchEvent(new Event("work-system:search-access-changed"));
  assert.equal(client.getQueryData(result), undefined);
  assert.equal(client.getQueryData(historical), undefined);
});

test("cached search candidates stay pending until this visit confirms an empty result", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const receive = Promise.withResolvers();
  client.setQueryData(filters, before);
  const query = new QueryObserver(client, {
    queryKey: filters,
    queryFn: () => receive.promise,
    refetchOnMount: "always",
  });
  t.after(query.subscribe(() => {}));

  const cached = query.getCurrentResult();
  assert.equal(cached.isPending, false);
  assert.equal(checkedSearchData(cached), undefined);
  assert.equal(searchReadPending(cached), true);

  const confirmation = query.refetch({ cancelRefetch: false });
  receive.resolve(after);
  const checked = await confirmation;
  assert.deepEqual(checkedSearchData(checked), after);
  assert.equal(searchReadPending(checked), false);
});
