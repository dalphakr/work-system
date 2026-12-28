import assert from "node:assert/strict";
import test from "node:test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { Channel } from "../src/api.ts";
import { channelNameError, channelReference } from "../src/channel-details.ts";
import {
  groupChoices,
  groupRequest,
  groupTitle,
  validGroupName,
} from "../src/group-choice.ts";

const ids = ["mina", "anna"];
function group(id: string, groupName = "Launch team"): Channel {
  return c.createGroup.output.parse({
    id,
    groupName,
    name: groupName,
    description: "",
    type: "group_dm",
    projectId: null,
    folderPath: "",
    memberCount: 3,
    participants: ["Mina", "Anna", "Me"].map((name) => ({
      id: name.toLowerCase(),
      name,
      avatar: null,
      active: true,
    })),
    joined: true,
    canPost: true,
    archived: false,
    isDefault: false,
    notificationLevel: "all",
    unread: false,
    unreadNotifications: 0,
    unreadCount: 0,
    lastReadAt: null,
  });
}
const post = {
  id: "p",
  postedAt: "2026-12-01T10:22:00Z",
  authorId: "anna",
  authorName: "Anna",
  authorAgent: null,
  mine: false,
  preview: "Ready",
};
const groups = [group("closed"), group("current")];
const current = { ...group("current"), latestPost: post };

test("An unavailable exact-members read cannot be replaced with open conversations", () => {
  const missing = groupChoices("me", ids, undefined, [current]);
  assert.equal(missing, undefined);
  assert.equal(
    groupRequest(missing, "create", ids, "", undefined, () => "fresh"),
    undefined,
  );
  assert.equal(
    groupRequest(
      missing,
      { open: "current" },
      ids,
      "",
      undefined,
      () => "fresh",
    ),
    undefined,
  );
  assert.deepEqual(groupChoices("me", ids, [], [current]), []);
});

test("Exact membership includes closed groups but a preview requires the same room and people", () => {
  const outsider = group("other");
  outsider.participants.push({
    id: "extra",
    name: "Extra",
    active: true,
    avatar: null,
  });
  const exact = groupChoices(
    "me",
    ids,
    [...groups, outsider, { ...group("gone"), joined: false }],
    [current],
  );
  assert.deepEqual(
    exact?.map((room) => [room.id, room.latestPost]),
    [
      ["current", post],
      ["closed", undefined],
    ],
  );
  assert.deepEqual(
    groupChoices("me", ids, groups, [
      { ...outsider, id: "current", latestPost: post },
    ]),
    groups,
  );
  assert.equal(groupTitle(group("unnamed", ""), "me"), "Anna, Mina");
  assert.equal(groupTitle(current, "me"), "Launch team");
});

test("Open selects a single existing ID and never uses or validates the new name", () => {
  for (const { id } of groups) {
    const request = groupRequest(
      groups,
      { open: id },
      ids,
      "#ignored",
      undefined,
      () => assert.fail(),
    );
    assert.equal(request?.kind, "open");
    assert.deepEqual(c.openDirect.input.parse(request.input), {
      channelId: id,
    });
  }
  assert.equal(
    groupRequest(groups, { open: "gone" }, ids, "", undefined, () =>
      assert.fail(),
    ),
    undefined,
  );
  assert.deepEqual(c.openDirect.input.parse({ memberId: "mina" }), {
    memberId: "mina",
  });
});

test("Explicit creation is independent of match count and retries reuse only the same request", () => {
  const first = groupRequest(
    groups,
    "create",
    ids,
    "  Launch team  ",
    undefined,
    () => "fresh",
  );
  assert.equal(first?.kind, "create");
  assert.deepEqual(c.createGroup.input.parse(first.input), {
    memberIds: ["anna", "mina"],
    channelId: "fresh",
    name: "Launch team",
    description: "",
  });
  const retry = groupRequest(
    [...groups, group("fresh")],
    "create",
    [...ids].reverse(),
    "Launch team",
    first.input,
    () => assert.fail(),
  );
  assert.deepEqual(retry, first);
  assert.equal(
    groupRequest(groups, "create", ids, "New", first.input, () => "different")
      ?.input.channelId,
    "different",
  );
  assert.equal(
    groupRequest(
      [],
      "create",
      ["mina", "sofia"],
      "Launch team",
      first.input,
      () => "changed",
    )?.input.channelId,
    "changed",
  );
  const blank = groupRequest(
    [current],
    "create",
    ids,
    "  ",
    undefined,
    () => "blank",
  );
  assert.equal(blank?.kind, "create");
  assert.equal(c.createGroup.input.parse(blank.input).name, "");
  assert.equal(
    groupRequest([], "create", ["anna"], "", undefined, () => assert.fail()),
    undefined,
  );
});

test("Group names use the command limits, including composed text", () => {
  for (const name of [
    "",
    "서울 캠페인",
    "a".repeat(80),
    "a".repeat(81),
    "#room",
    "x\ny",
    "a\rb",
  ]) {
    const valid = c.createGroup.input.safeParse({
      memberIds: ids,
      name,
    }).success;
    assert.equal(validGroupName(name), valid);
    assert.equal(
      !!groupRequest([], "create", ids, name, undefined, () => "id"),
      valid,
    );
  }
});

test("Channel references keep their marker attached without changing the stored name", () => {
  assert.equal(
    `Archive ${channelReference("general")}?`,
    "Archive #\u00a0general?",
  );
  assert.equal(channelReference("Team news"), "#\u00a0Team news");
});

test("Channel conflicts use the server sentence and stay distinct from local validation", () => {
  assert.equal(
    channelNameError("Design", true),
    "A channel with this name already exists.",
  );
  assert.equal(
    channelNameError("#Design", false),
    "Channel names can’t include #.",
  );
  assert.equal(channelNameError("Design", false), undefined);
});
