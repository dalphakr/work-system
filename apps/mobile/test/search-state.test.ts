import assert from "node:assert/strict";
import test from "node:test";
import {
  directoryMatcher,
  groupContext,
  hasSearchFilters,
  searchInput,
} from "../src/search-state.ts";

test("Cancel returns to Recent even before the previous query settles", () => {
  assert.deepEqual(searchInput("", "previous", false), {
    query: "",
    searching: false,
    tooLong: false,
  });
  assert.equal(searchInput("post", "previous", false).query, "");
  assert.equal(searchInput("  한 ", "한", true).query, "");
  assert.equal(searchInput("  한 ", "한", false).query, "한");
});

test("an overlong paste replaces the previous results without sending a truncated request", () => {
  const limit = "a".repeat(500);
  assert.equal(searchInput(limit, limit, false).query, limit);
  assert.deepEqual(searchInput(`${limit}b`, limit, false), {
    query: "",
    searching: false,
    tooLong: true,
  });
});

test("directory marks keep actual spelling, literal symbols and quoted phrases", () => {
  const match = directoryMatcher('an "park [qa]"');
  assert.deepEqual(match("Anna Park [QA]"), [
    { start: 0, end: 2 },
    { start: 5, end: 14 },
  ]);
  assert.deepEqual(match("Launch team"), []);
  assert.deepEqual(match("brand-and-campaign"), [{ start: 2, end: 4 }]);
  assert.deepEqual(directoryMatcher("plan ann")("planning"), [
    { start: 0, end: 5 },
  ]);
  assert.deepEqual(directoryMatcher("한")("🌎한글"), [{ start: 2, end: 3 }]);
});

test("group context uses the joined conversation only and avoids repeating its title", () => {
  const hit = { id: "room", name: "Launch team" };
  const room = {
    id: hit.id,
    type: "group_dm" as const,
    groupName: hit.name,
    joined: true,
    participants: ["Self", "Anna", "Mina"].map((name) => ({
      name,
      id: name,
      active: true,
      avatar: null,
    })),
  };
  assert.equal(groupContext(hit, room, "Self"), "Anna, Mina");
  assert.equal(groupContext(hit, { ...room, id: "other" }, "Self"), "");
  assert.equal(groupContext(hit, { ...room, joined: false }, "Self"), "");
  assert.equal(groupContext(hit, { ...room, type: "dm" }, "Self"), "");
  assert.equal(groupContext(hit, undefined, "Self"), "");
  assert.equal(groupContext({ ...hit, name: "Anna, Mina" }, room, "Self"), "");
});

test("all non-default message filters enable Clear, including a conversation at entry", () => {
  assert.equal(hasSearchFilters({}), false);
  assert.equal(
    hasSearchFilters({ type: "all", date: "any", sort: "relevance" }),
    false,
  );
  for (const filter of [
    { channel: "room" },
    { project: "project" },
    { author: "person" },
    { type: "issue" },
    { date: "week" },
    { sort: "newest" },
  ] as const)
    assert.equal(hasSearchFilters(filter), true);
});
