import assert from "node:assert/strict";
import test from "node:test";
import {
  recentWith,
  searchLocation,
  searchState,
} from "../src/features/search/state.ts";

test("a search location restores the query, selected tab, filters and sort", () => {
  const saved = {
    query: '"회의 초안"',
    target: "threads",
    project: "project-1",
    author: "person-1",
    type: "issue",
    date: "month",
    sort: "oldest",
    run: "run-1",
  };
  assert.deepEqual(searchState(searchLocation(saved)), saved);
  assert.equal(searchLocation(saved).title, 'Search: "회의 초안"');
  assert.deepEqual(searchLocation(), { kind: "search", title: "Search" });
  assert.equal(searchState({ kind: "search", id: "{broken" }).query, "");
  assert.equal(
    searchState({
      kind: "search",
      id: '{"query":"docs","channel":"a","project":"b"}',
    }).query,
    "",
  );
});

test("recent searches are case-insensitively unique and limited to ten", () => {
  const history = [
    "Review",
    ...Array.from({ length: 9 }, (_, index) => `term ${index}`),
  ];
  assert.deepEqual(recentWith(history, "review"), [
    "review",
    ...history.slice(1),
  ]);
  const limited = recentWith(history, "Release notes");
  assert.equal(limited.length, 10);
  assert.equal(limited[0], "Release notes");
});
